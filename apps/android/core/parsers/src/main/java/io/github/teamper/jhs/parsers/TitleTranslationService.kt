package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import java.io.IOException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.*
import okhttp3.HttpUrl

enum class TranslationProvider(val label: String, val endpoint: String, val model: String = "") {
    GOOGLE("Google Translate", "https://translate.googleapis.com/translate_a/single"),
    DEEPSEEK("DeepSeek", "https://api.deepseek.com/chat/completions", "deepseek-chat"),
    OPENAI("OpenAI 兼容", "https://api.openai.com/v1/chat/completions", "gpt-4o-mini"),
    GEMINI("Gemini", "https://generativelanguage.googleapis.com/v1beta/models/", "gemini-2.5-flash"),
    DEEPL("DeepL", "https://api-free.deepl.com/v2/translate"),
    DEEPLX("DeepLX", "");

    val configurableEndpoint: Boolean get() = this == OPENAI || this == DEEPLX
    val usesKey: Boolean get() = this != GOOGLE
}

data class TranslationProfile(
    val provider: TranslationProvider,
    val enabled: Boolean = provider == TranslationProvider.GOOGLE,
    val endpoint: String = provider.endpoint,
    val model: String = provider.model,
    val apiKey: String = "",
) {
    fun normalized(): TranslationProfile {
        val next = copy(
            endpoint = if (provider.configurableEndpoint || provider == TranslationProvider.DEEPL) endpoint.trim() else provider.endpoint,
            model = model.trim(),
            apiKey = apiKey.trim(),
        )
        val name = provider.label
        if (enabled || next.endpoint.isNotEmpty()) next.url()
        if (enabled && provider.model.isNotEmpty()) {
            val pattern = if (provider == TranslationProvider.GEMINI) "[A-Za-z0-9][A-Za-z0-9._-]{0,159}"
                else "[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}"
            require(Regex(pattern).matches(next.model)) { "请填入有效的 $name 模型 ID。" }
        }
        require(next.apiKey.length <= 4096 && next.apiKey.all { it in '!'..'~' }) { "$name 的 API 密钥格式无效。" }
        if (enabled && provider.usesKey && provider != TranslationProvider.DEEPLX) {
            require(next.apiKey.isNotEmpty()) { "请填写 $name 的 API 密钥。" }
        }
        return next
    }

    internal fun url(): HttpUrl {
        if (provider == TranslationProvider.DEEPL) {
            require(endpoint in setOf(provider.endpoint, DEEPL_PRO_ENDPOINT)) { "请选择 DeepL 免费或付费接口。" }
        }
        return requireNotNull(SessionBoundary.https(endpoint)?.takeIf { it.port == 443 && it.query == null && it.fragment == null }) {
            "请填写 ${provider.label} 的完整 HTTPS 接口地址。"
        }
    }
}

const val DEEPL_PRO_ENDPOINT = "https://api.deepl.com/v2/translate"

internal data class TranslationRequest(val url: HttpUrl, val headers: Map<String, String>, val body: String? = null)

internal object TitleTranslationProtocol {
    private const val INSTRUCTION = "将作品标题译成简体中文，保留番号和人名，只输出译文。"

    fun request(profile: TranslationProfile, title: String): TranslationRequest {
        val endpoint = profile.url()
        if (profile.provider == TranslationProvider.GOOGLE) return TranslationRequest(
            endpoint.newBuilder().addQueryParameter("client", "gtx").addQueryParameter("sl", "auto")
                .addQueryParameter("tl", "zh-CN").addQueryParameter("dt", "t").addQueryParameter("q", title).build(),
            emptyMap(),
        )
        val headers = buildMap {
            put("Content-Type", "application/json")
            if (profile.apiKey.isNotEmpty()) when (profile.provider) {
                TranslationProvider.GEMINI -> put("x-goog-api-key", profile.apiKey)
                TranslationProvider.DEEPL -> put("Authorization", "DeepL-Auth-Key ${profile.apiKey}")
                else -> put("Authorization", "Bearer ${profile.apiKey}")
            }
        }
        val url = if (profile.provider == TranslationProvider.GEMINI) {
            endpoint.newBuilder().addPathSegment("${profile.model}:generateContent").build()
        } else endpoint
        val payload = buildJsonObject {
            when (profile.provider) {
                TranslationProvider.DEEPSEEK, TranslationProvider.OPENAI -> {
                    put("model", profile.model)
                    put("stream", false)
                    put("messages", buildJsonArray {
                        add(buildJsonObject { put("role", "system"); put("content", INSTRUCTION) })
                        add(buildJsonObject { put("role", "user"); put("content", title) })
                    })
                }
                TranslationProvider.GEMINI -> {
                    put("systemInstruction", parts(INSTRUCTION))
                    put("contents", JsonArray(listOf(parts(title))))
                }
                TranslationProvider.DEEPL -> {
                    put("text", JsonArray(listOf(JsonPrimitive(title))))
                    put("target_lang", "ZH-HANS")
                }
                TranslationProvider.DEEPLX -> {
                    put("text", title)
                    put("source_lang", "AUTO")
                    put("target_lang", "ZH")
                }
                TranslationProvider.GOOGLE -> error("Google Translate uses GET")
            }
        }
        return TranslationRequest(url, headers, payload.toString())
    }

    fun parse(provider: TranslationProvider, content: String): String {
        if (provider == TranslationProvider.GOOGLE) return ProviderParser.titleTranslation(content).trim()
        val data = Json.parseToJsonElement(content).objectValue()
        require(data["error"] == null || data["error"] == JsonNull) { "翻译服务返回错误。" }
        val text = when (provider) {
            TranslationProvider.DEEPSEEK, TranslationProvider.OPENAI -> {
                val choice = data["choices"].arrayValue().firstOrNull().objectValue()
                val reason = choice.string("finish_reason")
                val message = choice["message"].objectValue()
                require((reason == null || reason == "stop") && message.string("refusal").isNullOrBlank() &&
                    message.string("role") in setOf(null, "assistant")) { "翻译响应不完整。" }
                message.string("content") ?: message["content"].arrayValue().mapNotNull {
                    it.objectValue().takeIf { part -> part.string("type") == "text" }?.string("text")
                }.joinToString("")
            }
            TranslationProvider.GEMINI -> {
                val candidate = data["candidates"].arrayValue().firstOrNull().objectValue()
                require(candidate.string("finishReason") == "STOP") { "翻译响应不完整。" }
                candidate["content"].objectValue()["parts"].arrayValue().mapNotNull {
                    it.objectValue().takeUnless { part -> part.bool("thought") }?.string("text")
                }.joinToString("")
            }
            TranslationProvider.DEEPL -> data["translations"].arrayValue().firstOrNull().objectValue().string("text")
            TranslationProvider.DEEPLX -> data.takeIf { it.number("code") == 200L }?.string("data")
            TranslationProvider.GOOGLE -> error("Google Translate uses array responses")
        }
        return requireNotNull(text?.trim()?.takeIf(String::isNotEmpty)) { "翻译服务未返回译文。" }
    }

    private fun parts(text: String): JsonObject = buildJsonObject {
        put("parts", JsonArray(listOf(buildJsonObject { put("text", text) })))
    }
}

enum class TranslationProblem(val description: String, val configure: Boolean = false) {
    DISABLED("未启用翻译服务", true),
    SETTINGS("翻译服务配置无效", true),
    ACCESS("翻译请求被拒绝，请检查服务权限", true),
    LIMITED("翻译服务限流，请稍后重试"),
    NETWORK("无法连接翻译服务，请检查网络"),
    RESPONSE("翻译服务未返回有效译文"),
    UNAVAILABLE("翻译服务暂时不可用"),
}

// Only these static descriptions and built-in names may reach the UI or the failure cache.
class TranslationFailure(val problem: TranslationProblem, provider: TranslationProvider? = null) :
    IOException(listOfNotNull(provider?.label, problem.description).joinToString(" · "))

class TitleTranslationService(private val http: JhsHttp) {
    suspend fun translate(title: String, profiles: List<TranslationProfile>): String {
        var failure: TranslationFailure? = null
        for (profile in profiles) {
            if (!profile.enabled) continue
            currentCoroutineContext().ensureActive()
            val request = try { TitleTranslationProtocol.request(profile.normalized(), title) }
            catch (_: IllegalArgumentException) {
                failure = TranslationFailure(TranslationProblem.SETTINGS, profile.provider)
                continue
            }
            try {
                val response = http.request(request.url, { it == request.url }, if (request.body == null) "GET" else "POST",
                    request.headers, request.body, limit = 128 * 1024).requireSuccess()
                return TitleTranslationProtocol.parse(profile.provider, response.text)
            } catch (status: HttpStatusException) {
                val problem = when (status.code) {
                    401, 403 -> TranslationProblem.ACCESS
                    429 -> TranslationProblem.LIMITED
                    400, 404 -> TranslationProblem.SETTINGS
                    else -> TranslationProblem.UNAVAILABLE
                }
                failure = TranslationFailure(problem, profile.provider)
            } catch (_: IOException) {
                failure = TranslationFailure(TranslationProblem.NETWORK, profile.provider)
            } catch (_: IllegalArgumentException) {
                failure = TranslationFailure(TranslationProblem.RESPONSE, profile.provider)
            }
        }
        throw failure ?: TranslationFailure(TranslationProblem.DISABLED)
    }
}
