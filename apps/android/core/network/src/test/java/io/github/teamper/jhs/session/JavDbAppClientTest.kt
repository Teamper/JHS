package io.github.teamper.jhs.session

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class JavDbAppClientTest {
    private class Store : AppCredentials {
        var cached: AppCredential? = null
        val saved = mutableListOf<String>()
        var login: String? = null
        var key: AppCredential? = AppCredential("test-app", "fixture-secret")
        override fun application() = key
        override fun token() = login
        override fun device() = cached
        override fun save(device: AppCredential) {
            cached = device
            saved.add(device.id)
        }
    }

    private val store = Store()
    private val requests = CopyOnWriteArrayList<Request>()
    private val registered = """{"success":1,"data":{"device_id":"fresh","device_secret":"fixture-secret"}}"""
    private val expired = """{"action":"DeviceExpired"}"""
    private val ok = """{"success":true,"data":{"lists":[]}}"""
    private val path = "/v1/lists/related"

    private fun client(reply: (Request) -> Pair<Int, String>): JavDbAppClient {
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            requests.add(request)
            val (status, body) = reply(request)
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
                .header("Location", "https://example.org/").body(body.toResponseBody()).build()
        }.build()
        return JavDbAppClient(JhsHttp(transport), store, mapOf("device_uuid" to "test-uuid"))
    }

    @Test fun firstReadsRegisterOnceAndSubsequentClientsUseSavedDevice() = runBlocking {
        fun create() = client { 200 to if (it.method == "POST") registered else ok }
        val first = create()
        List(8) { async { first.read(path, emptyMap(), false) } }.awaitAll()
        first.close()
        create().read(path, emptyMap(), false)
        assertEquals(listOf("fresh"), store.saved)
        val post = requests.single { it.method == "POST" }
        assertEquals("/api/v2/devices", post.url.encodedPath)
        assertEquals("test-app", post.header("X-JD-Key"))
        assertNull(post.header("Authorization"))
        assertNull(post.url.query)
        assertEquals(0L, post.body!!.contentLength())
        assertEquals(9, requests.count { it.header("X-JD-Device") == "fresh" })
        assertEquals(requests.size, requests.map { it.header("X-JD-Nonce") }.distinct().size)
        assertTrue(requests.all { it.url.isHttps && it.url.host == "jdforrepam.com" && it.header("Cookie") == null })
    }

    @Test fun refreshesExpiredDeviceAndReplaysGetOnce() = runBlocking {
        store.cached = AppCredential("old", "old-secret")
        val api = client {
            when {
                it.method == "POST" -> 200 to registered
                it.header("X-JD-Device") == "old" -> 401 to expired
                else -> 200 to ok
            }
        }
        api.read(path, emptyMap(), false)
        assertEquals(listOf("GET", "POST", "GET"), requests.map { it.method })
        assertEquals(listOf("old", null, "fresh"), requests.map { it.header("X-JD-Device") })
        requests.clear()
        val again = client { if (it.method == "POST") 200 to registered.replace("fresh", "new") else 401 to expired }
        val failure = runCatching { again.read(path, emptyMap(), false) }.exceptionOrNull() as JavDbAppException
        assertEquals(AppFailure.DEVICE_EXPIRED, failure.reason)
        assertEquals(3, requests.size)
    }

    @Test fun rejectsReissuedOrInvalidCredentialsAndRedirectsWithoutSaving() = runBlocking {
        store.cached = AppCredential("fresh", "fixture-secret")
        for (reply in listOf(200 to registered, 200 to registered.replace("fresh", "bad id"), 302 to registered)) {
            val api = client { if (it.method == "POST") reply else 401 to expired }
            val failure = runCatching { api.read(path, emptyMap(), false) }.exceptionOrNull() as JavDbAppException
            assertEquals(if (reply.first == 302) AppFailure.PROTOCOL_REJECTED else AppFailure.MALFORMED, failure.reason)
        }
        assertEquals(6, requests.size)
        assertTrue(store.saved.isEmpty())
    }

    @Test fun requiresProvisioningAndUsesTokenOnlyWhenNeeded() = runBlocking {
        store.key = null
        val api = client { if (it.header("Authorization") == null) 401 to "{}" else 200 to ok }
        assertTrue(runCatching { api.read(path, emptyMap(), false) }.isFailure)
        assertTrue(runCatching { api.read("/v2/search", emptyMap(), true) }.isFailure)
        assertTrue(requests.isEmpty())
        store.cached = AppCredential("saved", "fixture-secret")
        store.login = "test-token"
        api.read(path, emptyMap(), false)
        assertEquals(listOf(null, "Bearer test-token"), requests.map { it.header("Authorization") })
    }

    @Test fun closeAndCallerCancellationDiscardLateRegistrations() = runBlocking {
        for (close in listOf(false, true)) {
            val started = CompletableDeferred<Unit>()
            val release = CountDownLatch(1)
            val api = client {
                started.complete(Unit)
                release.await(5, TimeUnit.SECONDS)
                200 to registered
            }
            val read = async { api.read(path, emptyMap(), false) }
            withTimeout(5_000) { started.await() }
            if (close) api.close() else read.cancel()
            release.countDown()
            read.join()
            assertTrue(read.isCancelled)
            assertTrue(store.saved.isEmpty())
            if (close) assertTrue(runCatching { api.read(path, emptyMap(), false) }.exceptionOrNull() is CancellationException)
        }
    }
}
