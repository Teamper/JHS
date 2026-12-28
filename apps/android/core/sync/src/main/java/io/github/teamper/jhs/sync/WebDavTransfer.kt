package io.github.teamper.jhs.sync

import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.session.HttpResult
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import java.io.IOException
import java.io.InterruptedIOException
import java.net.URI
import java.net.URISyntaxException
import java.net.UnknownHostException
import javax.net.ssl.SSLException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.RequestBody

internal typealias DavStep = io.github.teamper.jhs.diagnostics.DavStep

/** Only fixed categories, the hop count and the status may leave the transfer layer. */
class WebDavHttpException(
    val code: Int, val step: DavStep, val anonymous: Boolean, val downloadNode: Boolean = false,
    val reason: DavFailure? = null, val redirects: Int = 0,
) : IOException("WebDAV ${step.label}失败（HTTP $code）。") {
    val operation = step.label
    val detail = reason?.label
}

class WebDavIoException(
    val step: DavStep, val anonymous: Boolean, val downloadNode: Boolean, val reason: DavFailure, val redirects: Int = 0,
) : IOException("WebDAV ${step.label}失败。${reason.label}")

internal class WebDavTransfer(profile: WebDavProfile, private val http: JhsHttp) {
    val base = profile.url.newBuilder().encodedPath(profile.url.encodedPath.trimEnd('/') + "/").build()
    private val auth = if (profile.username.isBlank() && profile.password.isBlank()) emptyMap()
        else mapOf("Authorization" to Credentials.basic(profile.username, profile.password, Charsets.UTF_8))
    val pan123 = base.isHttps && base.host == "webdav.123pan.cn" && base.port == 443 &&
        base.encodedPath.startsWith("/webdav/")

    private fun inDirectory(url: HttpUrl) = SessionBoundary.sameOrigin(url, base) &&
        (url.encodedPath.startsWith(base.encodedPath) || url.encodedPath == base.encodedPath.trimEnd('/')) &&
        url.pathSegments.none { '/' in it || '\\' in it }

    private fun rejectedDownload(url: HttpUrl): DavFailure? {
        if (!url.isHttps) return DavFailure.INSECURE_LOCATION
        if (SessionBoundary.sameOrigin(url, base)) return DavFailure.OUTSIDE_DIRECTORY
        if (!pan123) return DavFailure.UNSUPPORTED_LOCATION
        if (url.host == base.host || url.port != 443 && url.port != 30443) return DavFailure.UNSUPPORTED_PORT
        if (url.host in downloadHosts) return if (url.port == 443) null else DavFailure.UNSUPPORTED_PORT
        if (legacyNode.matches(url.host)) return null

        // 123 DAV also issues versioned edge names (e.g. ...-v3). Bind a single DNS
        // label to the known CDN route in the first path segment, never a query value.
        if (!edgeNode.matches(url.host)) return DavFailure.UNSUPPORTED_HOST
        if (url.pathSize < 2 || !cdnRoute.matches(url.encodedPathSegments.first()) ||
            url.pathSegments.any { it.isEmpty() || '/' in it || '\\' in it || it.any(Char::isISOControl) } ||
            url.encodedQuery.isNullOrBlank()) return DavFailure.UNSUPPORTED_PATH
        return null
    }

    suspend fun request(
        target: HttpUrl, step: DavStep, headers: Map<String, String> = emptyMap(), body: String? = null,
        accepted: Int? = null, upload: RequestBody? = null,
        receive: ((ByteArray, Int) -> Unit)? = null,
    ): HttpResult {
        val download = step.method == "GET"
        var remaining = if (download) 64 * 1024 * 1024 else 3 * 1024 * 1024
        val originHeaders = auth + if (download) downloadHeaders else mapOf("Cache-Control" to "no-cache") + headers
        val visited = mutableSetOf(target)
        var url = target
        var anonymous = false
        while (true) {
            currentCoroutineContext().ensureActive()
            val downloadNode = !SessionBoundary.sameOrigin(url, base)
            val hops = visited.size - 1
            val response = try {
                http.request(url, { inDirectory(it) || anonymous && rejectedDownload(it) == null },
                    method = step.method, headers = if (anonymous) downloadHeaders else originHeaders,
                    body = body, limit = remaining, reportNetworkFailure = false, upload = upload,
                    receive = receive, headersOnly = step == DavStep.PROBE || step == DavStep.HEAD_PROBE)
            } catch (error: IOException) {
                currentCoroutineContext().ensureActive()
                // Transport exceptions and their causes may contain the signed request target.
                val reason = when (error) {
                    is SSLException -> DavFailure.TLS
                    is InterruptedIOException -> DavFailure.TIMEOUT
                    is UnknownHostException -> DavFailure.DNS
                    else -> DavFailure.IO
                }
                throw WebDavIoException(step, anonymous, downloadNode, reason, hops)
            }
            currentCoroutineContext().ensureActive()
            val code = response.code
            fun fail(reason: DavFailure? = null): Nothing =
                throw WebDavHttpException(code, step, anonymous, downloadNode, reason, hops)
            if (response.url != url) fail(DavFailure.RESPONSE_URL)
            // Only the DAV origin may report a missing snapshot and permit a conditional PUT.
            if (!anonymous && code == accepted) return response
            if (code == 200 || !download && code in 200..299) return response
            if (code !in redirects) fail()
            if (!download) fail(DavFailure.REDIRECT_FORBIDDEN)
            if (hops >= MAX_REDIRECTS) fail(DavFailure.TOO_MANY_REDIRECTS)
            val location = response.headers.values("Location").singleOrNull() ?: fail(DavFailure.MISSING_LOCATION)
            if (location.startsWith("http:", ignoreCase = true)) fail(DavFailure.INSECURE_LOCATION)
            val next = resolve(url, location) ?: fail(DavFailure.INVALID_LOCATION)
            if (!inDirectory(next)) {
                rejectedDownload(next)?.let { fail(it) }
                // A later redirect back to the DAV server must stay anonymous too.
                anonymous = true
            }
            if (!visited.add(next)) fail(DavFailure.REDIRECT_LOOP)
            remaining -= response.size
            url = next
        }
    }

    private fun resolve(current: HttpUrl, location: String): HttpUrl? {
        if (location.isBlank() || location.length > 8192 || location.startsWith("///") ||
            location.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
        // Validate before HttpUrl normalizes away empty userinfo or an ambiguous authority.
        val uri = try { URI(location) } catch (_: URISyntaxException) { return null }
        if (uri.rawFragment != null || uri.rawAuthority?.contains('@') == true ||
            (uri.isAbsolute && (!uri.scheme.equals("https", true) || uri.rawAuthority == null))) return null
        return current.resolve(location)?.takeIf { SessionBoundary.https(it.toString()) == it }
    }

    private companion object {
        const val MAX_REDIRECTS = 5
        val redirects = setOf(301, 302, 303, 307, 308)
        val downloadHeaders = mapOf("Cache-Control" to "no-cache", "Accept" to "application/octet-stream")
        val downloadHosts = setOf("download-cdn.123pan.cn", "download-cdn.123295.com")
        val legacyNode = Regex("""(?:[0-9]{1,3}-){3}[0-9]{1,3}\.(?:pd1\.123pan\.cn|pd1\.cjjd19\.com|d\.123pan\.cn)""")
        val edgeNode = Regex("""[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pd1\.cjjd19\.com""")
        val cdnRoute = Regex("""(?:[0-9]+-)?(?:(?:long)?vip-)?download-cdn\.123295\.com""")
    }
}
