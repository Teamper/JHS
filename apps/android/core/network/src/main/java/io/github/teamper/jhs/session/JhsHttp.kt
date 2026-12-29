package io.github.teamper.jhs.session

import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import okio.Buffer
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class HttpResult(val code: Int, val url: HttpUrl, val headers: Headers, val bytes: ByteArray, val size: Int = bytes.size) {
    val text: String get() = bytes.toString(Charsets.UTF_8)
    fun requireSuccess(): HttpResult {
        if (code !in 200..299) throw HttpStatusException(code)
        return this
    }
}

class HttpStatusException(val code: Int) : IOException("来源请求失败（HTTP $code）。")

class ResponseLimitException : IOException("来源响应超过大小限制。")

class JhsHttp(
    transport: OkHttpClient = OkHttpClient(),
    private val diagnostics: DiagnosticsLogger? = null,
) {
    private val client = transport.newBuilder().cookieJar(CookieJar.NO_COOKIES).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectTimeout(10, TimeUnit.SECONDS).callTimeout(20, TimeUnit.SECONDS).build()
    private val sessions = SessionRequests()

    val sessionSupported: Boolean get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    fun beginLogin(site: String, privacy: Boolean, page: String? = null): LoginInput {
        check(sessionSupported) { "请更新系统 WebView 以启用独立账号会话。" }
        val target = SessionBoundary.url(site, page ?: SessionBoundary.loginUrl(site), signingIn = page == null)
            ?: error("此地址不属于所选会话。")
        check(sessions.begin(site)) { "请先关闭该账号的会话页面。" }
        return LoginInput(site, target.toString(), page == null, privacy)
    }

    fun finishLogin(site: String) = sessions.end(site)

    suspend fun clear(site: String) = withContext(Dispatchers.Main.immediate) {
        require(SessionBoundary.loginUrl(site) != null)
        check(sessionSupported) { "独立会话不可用。" }
        check(sessions.begin(site)) { "请先关闭该账号的会话页面。" }
        try {
            val profile = profile(site)
            profile.webStorage.deleteAllData()
            suspendCancellableCoroutine<Unit> { continuation ->
                profile.cookieManager.removeAllCookies {
                    try {
                        profile.cookieManager.flush()
                        continuation.resume(Unit)
                    } catch (error: RuntimeException) {
                        continuation.resumeWithException(error)
                    }
                }
            }
        } finally {
            sessions.end(site)
        }
    }

    suspend fun request(
        url: HttpUrl,
        allows: (HttpUrl) -> Boolean,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        limit: Int = 3 * 1024 * 1024,
        reportNetworkFailure: Boolean = true,
        upload: RequestBody? = null,
        receive: ((ByteArray, Int) -> Unit)? = null,
        headersOnly: Boolean = false,
    ): HttpResult {
        require(allows(url) && SessionBoundary.https(url.toString()) == url) { "来源地址超出允许范围。" }
        // WebDAV classifies expected probe responses and reports the final outcome with its operation.
        val logger = diagnostics.takeIf { reportNetworkFailure }
        return client.newCall(build(url, method, headers, body, upload)).read(limit, logger, receive, headersOnly).result
    }

    suspend fun session(
        site: String,
        raw: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        limit: Int = 3 * 1024 * 1024,
        expectedGeneration: Int? = null,
    ): HttpResult = withContext(Dispatchers.Main.immediate) {
        check(expectedGeneration == null || sessions.version(site) == expectedGeneration) { "账号会话已切换。" }
        check(sessionSupported) { "请更新系统 WebView 以启用独立账号会话。" }
        val url = SessionBoundary.url(site, raw) ?: error("会话请求超出允许范围。")
        val cookies = profile(site).cookieManager
        val request = build(url, method, headers, body).newBuilder()
        if (site == "one115") request.header("Referer", "https://115.com/")
        cookies.getCookie(url.toString())?.let { request.header("Cookie", it) }
        sessionCall(site, request.build(), limit) { received ->
            received.forEach { cookies.setCookie(url.toString(), it) }
            if (received.isNotEmpty()) cookies.flush()
        }
    }

    fun sessionGeneration(site: String): Int = sessions.version(site)

    suspend fun anonymousSessionPost(
        site: String, generation: Int, url: HttpUrl, allows: (HttpUrl) -> Boolean, body: RequestBody, limit: Int,
    ): HttpResult = withContext(Dispatchers.Main.immediate) {
        require(allows(url) && SessionBoundary.https(url.toString()) == url) { "上传地址超出允许范围。" }
        check(sessions.version(site) == generation) { "账号会话已切换，请重新选择目标。" }
        sessionCall(site, requestBuilder(url).post(body).build(), limit) { }
    }

    private suspend fun sessionCall(site: String, request: Request, limit: Int, setCookies: (List<String>) -> Unit): HttpResult {
        val call = client.newCall(request)
        val id = UUID.randomUUID().toString()
        val owner = currentCoroutineContext()[Job]!!
        check(sessions.start(id, site, call) { call.cancel(); owner.cancel() }) { "会话正忙，请稍后重试。" }
        return try {
            val response = call.read(limit)
            sessions.finish(id, call) { setCookies(response.cookies) }
            response.result
        } finally {
            sessions.discard(id)
        }
    }

    fun mediaClient(allows: (HttpUrl) -> Boolean): OkHttpClient = client.newBuilder()
        .callTimeout(0, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            var request = chain.request().newBuilder().removeHeader("Cookie").removeHeader("Authorization").build()
            for (redirect in 0..4) {
                if (SessionBoundary.https(request.url.toString()) != request.url || !allows(request.url)) {
                    throw IOException("媒体地址超出允许范围。")
                }
                val response = chain.proceed(request)
                val location = response.header("Location")
                if (response.code !in setOf(301, 302, 303, 307, 308) || location == null) return@addInterceptor response
                response.close()
                if (location.any { it.isWhitespace() || it == '\\' }) throw IOException("媒体重定向地址无效。")
                val url = request.url.resolve(location) ?: throw IOException("媒体重定向地址无效。")
                request = request.newBuilder().url(url).build()
            }
            throw IOException("媒体重定向次数超出限制。")
        }.build()

    fun imageClient(allows: (HttpUrl) -> Boolean, referer: (HttpUrl) -> String?): OkHttpClient =
        mediaClient(allows).newBuilder().callTimeout(20, TimeUnit.SECONDS).addInterceptor { chain ->
            val request = chain.request()
            val image = request.newBuilder().removeHeader("Referer")
                .header("User-Agent", USER_AGENT).header("Accept", "image/*")
            referer(request.url)?.let { image.header("Referer", it) }
            val response = chain.proceed(image.build())
            try {
                if (response.isSuccessful) {
                    val body = response.body
                    if (body == null || body.contentType()?.type == "text" || !body.source().request(1)) {
                        throw IOException("图片来源没有返回有效内容。")
                    }
                }
                response
            } catch (error: IOException) {
                response.close()
                throw error
            }
        }.build()

    private fun profile(site: String) = ProfileStore.getInstance().getOrCreateProfile(profileName(site))

    private fun requestBuilder(url: HttpUrl) = Request.Builder().url(url).header("User-Agent", USER_AGENT)

    private fun build(url: HttpUrl, method: String, headers: Map<String, String>, body: String?, upload: RequestBody? = null): Request {
        val builder = requestBuilder(url)
        headers.forEach { (name, value) -> if (SessionBoundary.allowedHeader(name)) builder.header(name, value) }
        return builder.method(method, upload ?: (body ?: if (method in methodsWithBody) "" else null)?.toRequestBody()).build()
    }

    private data class Reply(val result: HttpResult, val cookies: List<String>)

    private suspend fun Call.read(
        limit: Int, logger: DiagnosticsLogger? = diagnostics, receive: ((ByteArray, Int) -> Unit)? = null,
        headersOnly: Boolean = false,
    ): Reply = suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, error: IOException) {
                if (continuation.isActive) logger?.record(DiagnosticEvent.NETWORK_FAILURE, error)
                continuation.resumeWithException(error)
            }

            override fun onResponse(call: Call, response: Response) {
                val reply = try {
                    response.use {
                        if (continuation.isActive && it.code in 400..599) {
                            logger?.record(DiagnosticEvent.NETWORK_FAILURE, httpStatus = it.code)
                        }
                        val filtered = it.headers.newBuilder().removeAll("Set-Cookie").removeAll("Set-Cookie2").build()
                        val (bytes, size) = if (headersOnly) ByteArray(0) to 0 else readBounded(it, limit, receive)
                        Reply(HttpResult(it.code, it.request.url, filtered, bytes, size), it.headers("Set-Cookie"))
                    }
                } catch (error: Throwable) {
                    if (continuation.isActive && error is Exception) logger?.record(DiagnosticEvent.NETWORK_FAILURE, error)
                    continuation.resumeWithException(error)
                    if (error is Error) throw error
                    return
                }
                continuation.resume(reply)
            }
        })
    }

    private fun readBounded(response: Response, limit: Int, receive: ((ByteArray, Int) -> Unit)?): Pair<ByteArray, Int> {
        val body = response.body ?: return ByteArray(0) to 0
        if (body.contentLength() > limit) throw ResponseLimitException()
        val out = Buffer()
        var total = 0
        val buffer = ByteArray(8192)
        body.byteStream().use { input ->
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (count > limit - total) throw ResponseLimitException()
                total += count
                if (receive == null) out.write(buffer, 0, count)
                else if (response.code == 200) receive(buffer, count)
            }
        }
        return out.readByteArray() to total
    }

    private companion object {
        const val USER_AGENT = "JHS-Mobile/1.0"
        val methodsWithBody = setOf("POST", "PUT", "PATCH", "PROPPATCH", "REPORT")
    }
}
