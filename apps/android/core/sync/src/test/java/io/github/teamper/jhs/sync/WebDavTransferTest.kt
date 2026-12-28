package io.github.teamper.jhs.sync

import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.PortableData
import io.github.teamper.jhs.session.JhsHttp
import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import java.time.Instant
import javax.net.ssl.SSLException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class WebDavTransferTest {
    private val endpoint = "https://webdav.123pan.cn/webdav"
    private val node = "https://192-0-2-10.pd1.cjjd19.com:30443/download-cdn.123295.com/object?sig=a%2Fb%2B%3D"
    private val edge = "https://192-0-2-12-v3.pd1.cjjd19.com"
    private val route = "/vip-download-cdn.123295.com/123-7/object?v=6&t=1&s=test%2F%2B%3D&filename=sync.json"
    private val replica = "1234abcd-2345-4789-89ab-0123456789ab"
    private val time = Instant.parse("2026-12-01T00:00:00Z")
    private val content = PortableCrypto.encrypt(buildJsonObject {
        put("schema", 1)
        put("dataVersion", PortableData.VERSION)
        put("replicaId", replica)
        put("seq", 1)
        put("createdAt", SyncFile.timestamp(time))
        put("state", SyncModel.empty())
    }.toString())
    private val file = SyncFile.create(replica, 1, time, content)
    private val listing = """<d:multistatus xmlns:d="DAV:"><d:response><d:href>${file.name}</d:href>
        <d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
        </d:response></d:multistatus>"""

    private class Reply(
        val code: Int, val text: String = "", val location: String? = null, val duplicate: Boolean = false,
        val length: Long? = null, val fail: Boolean = false, val beforeReply: () -> Unit = {},
    )

    private fun redirect(location: String, code: Int = 302) = Reply(code, location = location)

    // Terminal application interceptor. No DNS lookup or network access, even on an unexpected hop.
    private inner class Fixture(vararg replies: Reply, url: String = endpoint) {
        val requests = mutableListOf<Request>()
        private val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val reply = replies.getOrNull(requests.size)
            requests += request
            if (reply == null || reply.fail) throw IOException("fixture failure at ${request.url}")
            reply.beforeReply()
            Response.Builder().protocol(Protocol.HTTP_1_1).request(request).message("fixture").code(reply.code)
                .header("Set-Cookie", "sid=fixture; Domain=123pan.cn")
                .apply {
                    reply.location?.let { header("Location", it) }
                    if (reply.duplicate) addHeader("Location", "other")
                }
                .body(reply.length?.let { Buffer().asResponseBody(null, it) } ?: reply.text.toResponseBody()).build()
        }.build()
        val diagnostics = DiagnosticsLogger()
        val client = DavClient(WebDavProfile.from(url, "fixture", "test-only"), JhsHttp(transport, diagnostics))
        val methods get() = requests.map { it.method }
    }

    @Test fun directorySelfHrefWithOrWithoutTrailingSlashDoesNotHideDirectSnapshots() = runBlocking {
        val directory = "/webdav/JHS-%e5%90%8c%e6%ad%a5"
        for (self in listOf("/webdav/JHS-同步", "/webdav/JHS-同步/", directory,
                "https://webdav.123pan.cn$directory/")) {
            val xml = listing.replace(file.name, "$directory/${file.name}")
                .replace("<d:response>", "<d:response><d:href>$self</d:href></d:response><d:response>")
            val fixture = Fixture(Reply(207, xml))
            assertEquals(listOf(file), fixture.client.files())
            assertEquals(listOf("PROPFIND"), fixture.methods)
        }
    }

    @Test fun directorySelfAndFilesRemainBoundToAnExactOriginDirectoryAndDepth() = runBlocking {
        val directory = "/webdav/JHS-同步"
        for (href in listOf(
            "https://other.example$directory", "https://webdav.123pan.cn:444$directory/",
            "http://webdav.123pan.cn$directory/", "https://fixture:pw@webdav.123pan.cn$directory",
            "$directory?other=1", "$directory/#other", "/webdav/", "/webdav/JHS-同步-other",
            "/webdav/JHS-同步-other/${file.name}", "/webdav/jhs-同步/${file.name}", "../${file.name}",
            "$directory/nested/", "$directory/nested/${file.name}", "$directory/nested%2F${file.name}",
            "$directory/nested%5C${file.name}", "$directory/${file.name}/", "$directory//",
        )) {
            val fixture = Fixture(Reply(207, listing.replace(file.name, href)))
            assertTrue(runCatching { fixture.client.files() }.exceptionOrNull() is IllegalArgumentException)
            assertEquals(listOf("PROPFIND"), fixture.methods)
        }
    }

    @Test fun loginPageOrDeniedMultistatusDoesNotProveDirectoryAccess() = runBlocking {
        for (reply in listOf(Reply(200, "<html/>"), Reply(207, listing.replace("200 OK", "403 Forbidden")))) {
            val fixture = Fixture(reply)
            val failure = runCatching { fixture.client.verify() }.exceptionOrNull() as WebDavHttpException
            assertEquals(DavStep.TEST.label, failure.operation)
            assertNotNull(failure.detail)
            assertEquals(listOf("PROPFIND"), fixture.methods)
        }
    }

    @Test fun unsupportedHeadFallsBackToBodylessProbeAndStillChecksReadBack() = runBlocking {
        val fixture = Fixture(Reply(405), Reply(200, length = Long.MAX_VALUE), Reply(200, content),
            Reply(207, listing), url = "https://fixture.invalid/dav")
        fixture.client.publish(file, content)
        assertEquals(listOf("HEAD", "GET", "GET", "PROPFIND"), fixture.methods)
    }

    @Test fun cancelledDownloadDoesNotFollowALateRedirect() = runBlocking {
        lateinit var pending: Job
        val fixture = Fixture(redirect(node), Reply(302, location = "next", beforeReply = { pending.cancel() }),
            Reply(200, content))
        pending = launch(start = CoroutineStart.LAZY) { fixture.client.read(file) }
        pending.join()
        assertTrue(pending.isCancelled)
        assertEquals(listOf("GET", "GET"), fixture.methods)
    }

    @Test fun connectionAndUploadReadBackFollowOnlyTheSnapshotGet() = runBlocking {
        val fixture = Fixture(Reply(207, listing), Reply(404), Reply(201), redirect(node), Reply(200, content), Reply(207, listing))
        fixture.client.verify()
        assertEquals(listOf("PROPFIND"), fixture.methods)
        assertEquals("$endpoint/", fixture.requests.first().url.toString())
        assertEquals("0", fixture.requests.first().header("Depth"))
        fixture.client.publish(file, content)
        assertEquals(listOf("PROPFIND", "GET", "PUT", "GET", "GET", "PROPFIND"), fixture.methods)
        assertEquals("*", fixture.requests[2].header("If-None-Match"))
        assertEquals(fixture.requests[1].url, fixture.requests[2].url)
        assertEquals(fixture.requests[1].url, fixture.requests[3].url)
        assertEquals(node, fixture.requests[4].url.toString())
        assertEquals("1", fixture.requests.last().header("Depth"))
        fixture.requests.forEachIndexed { i, request ->
            assertEquals(if (i == 4) null else Credentials.basic("fixture", "test-only"), request.header("Authorization"))
            assertNull(request.header("Cookie"))
            assertNull(request.header("Referer"))
            assertEquals("no-cache", request.header("Cache-Control"))
        }
    }

    @Test fun fiveHopsStayAnonymousAfterLeavingDavEvenWhenReturningToIt() = runBlocking {
        val fixture = Fixture(
            redirect("../local", 301), redirect("https://download-cdn.123pan.cn/ticket"),
            redirect(node, 303), redirect("https://192-0-2-11.pd1.123pan.cn:30443/download-cdn.123pan.cn/object?key=fixture", 307),
            redirect("$endpoint/returned", 308), Reply(200, content),
        )
        assertEquals(SyncModel.empty(), fixture.client.read(file)["state"])
        assertEquals(6, fixture.requests.size)
        fixture.requests.forEachIndexed { index, request ->
            assertEquals("GET", request.method)
            assertNull(request.body)
            assertEquals(index < 2, request.header("Authorization") != null)
            assertNull(request.header("Cookie"))
        }
    }

    @Test fun versionedNodesDownloadAndReadBackWithoutChangingTheSignedQueryOrForwardingCredentials() = runBlocking {
        val signed = edge + route
        val next = "https://192-0-2-13-v2.pd1.cjjd19.com:30443" + route.replace("vip-", "longvip-")
        val fixture = Fixture(
            redirect(signed), Reply(200, content),
            Reply(404), Reply(201), redirect("https://download-cdn.123295.com/ticket"),
            redirect(signed), redirect(next, 307), Reply(200, content), Reply(207, listing),
        )
        assertEquals(SyncModel.empty(), fixture.client.read(file)["state"])
        fixture.client.publish(file, content)
        assertEquals(listOf("GET", "GET", "GET", "PUT", "GET", "GET", "GET", "GET", "PROPFIND"), fixture.methods)
        assertEquals(signed, fixture.requests[1].url.toString())
        assertEquals(signed, fixture.requests[6].url.toString())
        assertEquals(next, fixture.requests[7].url.toString())
        fixture.requests.forEachIndexed { i, request ->
            if (i == 1 || i in 5..7) {
                assertNull(request.header("Authorization"))
                assertNull(request.header("Cookie"))
                assertNull(request.header("Referer"))
                assertNull(request.body)
            } else assertEquals(Credentials.basic("fixture", "test-only"), request.header("Authorization"))
        }
        assertTrue(fixture.diagnostics.entries.value.isEmpty())
    }

    @Test fun edgeRouteRequiresOfficialDavAndAnExactDownloadHostPortAndPathOnEveryHop() = runBlocking {
        val rejected = listOf(
            DavFailure.UNSUPPORTED_HOST to "$edge.example.org$route",
            DavFailure.UNSUPPORTED_HOST to "https://deep.other.pd1.cjjd19.com$route",
            DavFailure.UNSUPPORTED_HOST to "https://192-0-2-12-v3.pd2.cjjd19.com$route",
            DavFailure.UNSUPPORTED_HOST to "https://webdav-123.pd1.123pan.cn$route",
            DavFailure.UNSUPPORTED_HOST to "https://user.123pan.cn$route",
            DavFailure.UNSUPPORTED_HOST to "https://-invalid.pd1.cjjd19.com$route",
            DavFailure.UNSUPPORTED_PORT to "$edge:444$route",
            DavFailure.UNSUPPORTED_PATH to "$edge/login?next=$route",
            DavFailure.UNSUPPORTED_PATH to "$edge/not-vip-download-cdn.123295.com/object?s=test",
            DavFailure.UNSUPPORTED_PATH to "$edge/vip-download-cdn.123295.com.example.org/object?s=test",
            DavFailure.UNSUPPORTED_PATH to "$edge/vip-download-cdn.123295.com/?s=test",
            DavFailure.UNSUPPORTED_PATH to "$edge/vip-download-cdn.123295.com/../login?s=test",
            DavFailure.UNSUPPORTED_PATH to "$edge/vip-download-cdn.123295.com/%2Fhidden?s=test",
            DavFailure.UNSUPPORTED_PATH to "$edge/vip-download-cdn.123295.com/object",
            DavFailure.INSECURE_LOCATION to (edge.replace("https:", "http:") + route),
            DavFailure.INVALID_LOCATION to (edge.replace("https://", "https://user@") + route),
            DavFailure.OUTSIDE_DIRECTORY to "https://webdav.123pan.cn/other?s=test",
        )
        for ((reason, location) in rejected) {
            for (prefix in listOf(emptyList(), listOf(redirect(edge + route)))) {
                val fixture = Fixture(*prefix.toTypedArray(), redirect(location))
                val failure = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavHttpException
                assertEquals(DavStep.READ, failure.step)
                assertEquals(reason, failure.reason)
                assertEquals(302, failure.code)
                assertEquals(prefix.isNotEmpty(), failure.downloadNode)
                assertEquals(prefix.isNotEmpty(), failure.anonymous)
                assertEquals(prefix.size, failure.redirects)
                assertFalse(failure.toString().contains("test"))
                assertEquals(1 + prefix.size, fixture.requests.size)
            }
        }
        for (base in listOf("https://example.org/webdav", "https://webdav.123pan.cn/webdav-other",
                "https://webdav.123pan.cn:444/webdav")) {
            val fixture = Fixture(redirect(edge + route), url = base)
            val failure = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavHttpException
            assertEquals(DavFailure.UNSUPPORTED_LOCATION, failure.reason)
            assertEquals(listOf("GET"), fixture.methods)
        }
    }

    @Test fun redirectedMissingFileNeverAuthorizesUpload() = runBlocking {
        for (location in listOf(node, edge + route, edge + route.replace("vip-", "1135-vip-"))) {
            for (back in listOf(false, true)) {
                val chain = listOfNotNull(redirect(location), if (back) redirect("$endpoint/returned") else null, Reply(404))
                val fixture = Fixture(*chain.toTypedArray())
                val error = runCatching { fixture.client.publish(file, content) }.exceptionOrNull() as WebDavHttpException
                assertEquals(404, error.code)
                assertTrue(error.anonymous)
                assertEquals(!back, error.downloadNode)
                assertEquals(chain.size - 1, error.redirects)
                assertEquals(DavStep.PROBE.label, error.operation)
                assertEquals(List(chain.size) { "GET" }, fixture.methods)
            }
        }
    }

    @Test fun existingPendingSnapshotAndRacingUploadBothRequireValidReadBackAndListing() = runBlocking {
        val pending = Fixture(redirect(node), Reply(200, content), redirect(node), Reply(200, content), Reply(207, listing))
        pending.client.publish(file, content)
        assertEquals(listOf("GET", "GET", "GET", "GET", "PROPFIND"), pending.methods)

        val corrupt = Fixture(Reply(404), Reply(412), redirect(node), Reply(200, "changed"))
        assertTrue(runCatching { corrupt.client.publish(file, content) }.exceptionOrNull() is RestoreChangedException)
        assertEquals(listOf("GET", "PUT", "GET", "GET"), corrupt.methods)
        val unlisted = Fixture(Reply(404), Reply(201), redirect(node), Reply(200, content),
            Reply(207, """<d:multistatus xmlns:d="DAV:"/>"""))
        assertTrue(runCatching { unlisted.client.publish(file, content) }.exceptionOrNull() is IllegalStateException)
    }

    @Test fun noRedirectForTestListCreateOrUploadEvenToTheSameOrigin() = runBlocking {
        val cases = listOf<Pair<DavStep, suspend (DavClient) -> Unit>>(
            DavStep.TEST to { it.verify() }, DavStep.LIST to { it.files() },
            DavStep.DIRECTORY to { it.ensureDirectory() }, DavStep.CREATE to { it.ensureDirectory() },
            DavStep.UPLOAD to { it.publish(file, content) },
        )
        for (move in listOf(redirect("$endpoint/other"), redirect(edge + route))) {
            for ((step, operation) in cases) {
                val needsProbe = step in setOf(DavStep.CREATE, DavStep.UPLOAD)
                val fixture = if (needsProbe) Fixture(Reply(404), move) else Fixture(move)
                val error = runCatching { operation(fixture.client) }.exceptionOrNull() as WebDavHttpException
                assertEquals(step.label, error.operation)
                assertEquals(302, error.code)
                assertEquals(DavFailure.REDIRECT_FORBIDDEN, error.reason)
                assertEquals(step.method, fixture.methods.last())
                assertEquals(if (needsProbe) 2 else 1, fixture.requests.size)
            }
        }
    }

    @Test fun rejectUntrustedOrMalformedLocationBeforeDispatch() = runBlocking {
        val invalid = listOf(
            "http://download-cdn.123pan.cn/file", "file:///object", "https://127.0.0.1/file", "//[::1]/object",
            "https://webdav.123pan.cn:30443/webdav/file", "https://download-cdn.123pan.cn:444/file",
            "https://192-0-2-1.pd1.cjjd19.com.evil.example/file", "https://user.123pan.cn/login",
            "https://example.org/object", "https://user:pw@download-cdn.123pan.cn/object",
            "https://@webdav.123pan.cn/webdav/file", "/other/file", "/webdav/../outside",
            "/webdav/%2e%2e%2foutside", "next#fragment", "bad path", "next\\object", "///other", "bad%2",
            "/webdav/" + "a".repeat(8192),
        ).map { redirect(it) } + listOf(Reply(302), Reply(302, location = node, duplicate = true), Reply(304))
        for (reply in invalid) {
            val fixture = Fixture(reply)
            val error = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavHttpException
            assertEquals(reply.code, error.code)
            assertEquals(1, fixture.requests.size)
        }
        for (base in listOf("https://example.org/webdav", "https://webdav.123pan.cn/other", "https://webdav.123pan.cn:444/webdav")) {
            val fixture = Fixture(redirect(node), url = base)
            val error = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavHttpException
            assertEquals("下载地址不受支持。", error.detail)
            assertEquals(1, fixture.requests.size)
        }
    }

    @Test fun stopAtLoopSixthHopOrUntrustedSecondHop() = runBlocking {
        for (chain in listOf(
            listOf(redirect(node), redirect(node)),
            List(6) { redirect("next-$it") },
            listOf(redirect(node), redirect("https://other.example/object?sig=fixture")),
        )) {
            val fixture = Fixture(*chain.toTypedArray())
            val error = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavHttpException
            assertEquals(302, error.code)
            assertEquals(chain.size, fixture.requests.size)
            assertFalse(error.toString().contains("sig="))
        }
    }

    @Test fun failedReadBackNeverExposesSignedUrlsOrAcceptsPartialOrOversizedContent() = runBlocking {
        for (last in listOf(Reply(206, content), Reply(403), Reply(200, length = 64L * 1024 * 1024 + 1), Reply(0, fail = true))) {
            val fixture = Fixture(Reply(404), Reply(201), redirect(node), last)
            val error = runCatching { fixture.client.publish(file, content) }.exceptionOrNull()
            assertTrue(error is IOException)
            assertNull(error?.cause)
            assertFalse(error.toString().contains("sig="))
            if (last.code in listOf(206, 403)) {
                assertEquals(DavStep.READ_BACK.label, (error as WebDavHttpException).operation)
                assertTrue(error.anonymous)
            }
            assertEquals(listOf("GET", "PUT", "GET", "GET"), fixture.methods)
        }
    }

    @Test fun ioFailuresKeepOnlyFixedReasonsAndTheFailingHop() = runBlocking {
        for ((cause, reason) in listOf(
            UnknownHostException(edge) to DavFailure.DNS, SSLException(route) to DavFailure.TLS,
            InterruptedIOException(route) to DavFailure.TIMEOUT, IOException(edge + route) to DavFailure.IO,
        )) {
            val fixture = Fixture(redirect(edge + route), Reply(200, beforeReply = { throw cause }))
            val error = runCatching { fixture.client.read(file) }.exceptionOrNull() as WebDavIoException
            assertEquals(DavStep.READ, error.step)
            assertTrue(error.anonymous && error.downloadNode)
            assertEquals(1, error.redirects)
            assertEquals(reason, error.reason)
            assertNull(error.cause)
            assertFalse(error.toString().contains(edge))
            assertFalse(error.toString().contains(route))
            assertTrue(fixture.diagnostics.entries.value.isEmpty())
        }
    }
}
