package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.session.JhsHttp
import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class TitleTranslationProtocolTest {
    private val google = TranslationProfile(TranslationProvider.GOOGLE)
    private val source = "今日はいい天気です。明日は公園へ行きます。"

    private fun service(reply: (Request) -> Pair<Int, String>) = TitleTranslationService(JhsHttp(
        OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val (code, text) = reply(request)
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("Fixture")
                .body(text.toResponseBody()).build()
        }.build()
    ))

    @Test fun defaultServiceUsesTheNativeKeylessRequestAndReadsTheWeatherResponse() = runBlocking {
        val fixture = checkNotNull(javaClass.getResource("/google-title.json")).readText()
        val requests = mutableListOf<Request>()
        val translator = service { requests += it; 200 to fixture }
        assertEquals("今天天气很好。明天我要去公园。", translator.translate(source, listOf(google)))
        val request = requests.single()
        assertEquals("GET", request.method)
        assertEquals("https://translate.googleapis.com/translate_a/single", request.url.toString().substringBefore('?'))
        assertEquals(mapOf("client" to "gtx", "sl" to "auto", "tl" to "zh-CN", "dt" to "t", "q" to source),
            request.url.queryParameterNames.associateWith(request.url::queryParameter))
        assertNull(request.header("Cookie"))
        assertNull(request.header("Authorization"))
        assertEquals("早上好。再见。", TitleTranslationProtocol.parse(TranslationProvider.GOOGLE,
            """[[["早上好。","おはよう。"],["再见。","さようなら。"]],null,"ja"]"""))
    }

    @Test fun onlyEnabledServicesReceiveTitlesAndErrorsContainNoUntrustedText() = runBlocking {
        val hosts = mutableListOf<String>()
        var reply = 503 to "fixture-private"
        val translator = service {
            hosts += it.url.host
            if (reply.first == 0) throw IOException("fixture-private")
            reply
        }
        val disabled = google.copy(enabled = false)
        val custom = TranslationProfile(TranslationProvider.DEEPLX, enabled = true,
            endpoint = "https://translate.example/fixture", apiKey = "fixture-secret")
        suspend fun checkFailure(expected: TranslationProblem, profiles: List<TranslationProfile>) {
            val error = runCatching { translator.translate(source, profiles) }.exceptionOrNull() as TranslationFailure
            assertEquals(expected, error.problem)
            assertFalse(error.toString().contains("fixture"))
            assertFalse(error.toString().contains(source))
        }
        checkFailure(TranslationProblem.DISABLED, listOf(disabled))
        checkFailure(TranslationProblem.SETTINGS, listOf(custom.copy(endpoint = "http://example.invalid")))
        assertTrue(hosts.isEmpty())
        checkFailure(TranslationProblem.UNAVAILABLE, listOf(disabled, custom))
        assertEquals(listOf("translate.example"), hosts)
        for ((code, expected) in listOf(0 to TranslationProblem.NETWORK, 429 to TranslationProblem.LIMITED,
            401 to TranslationProblem.ACCESS, 200 to TranslationProblem.RESPONSE)) {
            reply = code to "fixture-private"
            checkFailure(expected, listOf(google))
        }
        reply = 200 to """{"error":"fixture-private","translation":"invalid"}"""
        checkFailure(TranslationProblem.RESPONSE, listOf(google))
        reply = 200 to """[[["部分","part"],[null,"more"]]]"""
        checkFailure(TranslationProblem.RESPONSE, listOf(google))
    }

    @Test fun readsAllSupportedResponseShapes() {
        val chat = """{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"译文"}}]}"""
        val cases = mapOf(
            TranslationProvider.GOOGLE to """[[["译文","original"]]]""",
            TranslationProvider.DEEPSEEK to chat,
            TranslationProvider.OPENAI to chat,
            TranslationProvider.GEMINI to """{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"internal","thought":true},{"text":"译文"}]}}]}""",
            TranslationProvider.DEEPL to """{"translations":[{"text":"译文"}]}""",
            TranslationProvider.DEEPLX to """{"code":200,"data":"译文"}""",
        )
        for ((provider, payload) in cases) assertEquals(provider.name, "译文", TitleTranslationProtocol.parse(provider, payload))
    }

    @Test fun rejectsRefusalsIncompleteResultsAndUnsafeEndpoints() {
        val chat = """{"choices":[{"finish_reason":"length","message":{"content":"部分结果"}}]}"""
        val gemini = """{"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"部分结果"}]}}]}"""
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.OPENAI, chat) }
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.GEMINI, gemini) }
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.DEEPLX, """{"code":429,"data":"假译文"}""") }
        for (url in listOf("http://translate.example/v1", "https://user@translate.example/v1",
            "https://translate.example:444/v1", "https://translate.example/v1?key=secret")) {
            assertThrows(IllegalArgumentException::class.java) { TranslationProfile(TranslationProvider.OPENAI, endpoint = url).normalized() }
        }
    }

    @Test fun credentialsStayInProviderHeadersAndGoogleNeedsNoConfiguration() {
        val title = "测试 ABC-100"
        val google = TitleTranslationProtocol.request(TranslationProfile(TranslationProvider.GOOGLE), title)
        assertNull(google.body)
        assertTrue(google.headers.isEmpty())
        assertEquals(title, google.url.queryParameter("q"))
        val gemini = TranslationProfile(TranslationProvider.GEMINI, enabled = true, apiKey = "fixture-key").normalized()
        val request = TitleTranslationProtocol.request(gemini, title)
        assertTrue(request.url.encodedPath.endsWith("/models/" + gemini.model + ":generateContent"))
        assertFalse(request.url.toString().contains("fixture-key"))
        assertEquals("fixture-key", request.headers["x-goog-api-key"])
        val deepL = TitleTranslationProtocol.request(TranslationProfile(TranslationProvider.DEEPL, apiKey = "fixture-key"), title)
        assertEquals("DeepL-Auth-Key fixture-key", deepL.headers["Authorization"])
        assertEquals("ZH-HANS", Json.parseToJsonElement(requireNotNull(deepL.body)).objectValue().string("target_lang"))
    }
}
