package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.HttpResult
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.ResponseLimitException
import java.io.IOException
import java.net.SocketTimeoutException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.Headers.Companion.headersOf
import okhttp3.HttpUrl
import org.junit.Assert.*
import org.junit.Test

class CatalogServiceTest {
    private class Reply(val code: Int = 200, val body: String = PAGE, val location: String? = null, val challenge: Boolean = false)

    private class FakeTransport : CatalogTransport {
        val calls = mutableListOf<String>()
        var generation = 0
        var anonymous: (Int) -> Reply = { Reply() }
        var session: (Int) -> Reply = { Reply() }
        override val sessionSupported = true
        override fun sessionGeneration(site: String) = generation
        override suspend fun anonymous(url: HttpUrl, host: String, headers: Map<String, String>) = answer("anonymous", url, anonymous)
        override suspend fun session(site: String, url: HttpUrl, headers: Map<String, String>): HttpResult {
            assertEquals("javdb.com", url.host)
            return answer("session", url, session)
        }
        private fun answer(kind: String, url: HttpUrl, reply: (Int) -> Reply): HttpResult {
            calls += kind
            val value = reply(calls.count { it == kind })
            val headers = headersOf(*listOfNotNull(value.location?.let { "Location" to it },
                ("cf-mitigated" to "challenge").takeIf { value.challenge }).flatMap { it.toList() }.toTypedArray())
            return HttpResult(value.code, url, headers, value.body.toByteArray())
        }
    }

    private val transport = FakeTransport()
    private val service = CatalogService(JhsHttp(), null, transport)

    @Test fun transientFailuresAreRetriedOnce() = runBlocking {
        for (failure in listOf<(Int) -> Reply>({ throw IOException() }, { throw SocketTimeoutException() },
            { Reply(502) }, { Reply(503) }, { Reply(504) })) {
            transport.calls.clear()
            transport.anonymous = { if (it == 1) failure(it) else Reply() }
            assertEquals("one", service.list(CatalogQuery()).works.single().id)
            assertEquals(2, transport.calls.size)
        }
        transport.calls.clear()
        transport.anonymous = { Reply(503) }
        assertEquals(503, (failure { service.list(CatalogQuery()) } as HttpStatusException).code)
        assertEquals(2, transport.calls.size)
        // The retry is shared by all hops of the load.
        transport.calls.clear()
        transport.anonymous = { if (it == 2) Reply(302, location = "/next") else throw IOException() }
        assertTrue(failure { service.list(CatalogQuery()) } is IOException)
        assertEquals(3, transport.calls.size)
    }

    @Test fun permanentFailuresAreNotRetried() = runBlocking {
        val cases = listOf<(Int) -> Reply>({ Reply(404) }, { Reply(429) }, { Reply(500) }, { throw ResponseLimitException() },
            { throw CancellationException() }, { Reply(body = "<main></main>") })
        for (case in cases) {
            transport.calls.clear()
            transport.anonymous = case
            assertNotNull(failure { service.list(CatalogQuery()) })
            assertEquals(listOf("anonymous"), transport.calls)
        }
        val refused = listOf<(Int) -> Reply>({ Reply(401) }, { Reply(403) }, { Reply(503, challenge = true) }, { Reply(302, location = "/login") })
        for (case in refused) {
            transport.calls.clear()
            transport.anonymous = case
            transport.session = case
            assertTrue(failure { service.list(CatalogQuery()) } is CatalogAccessRequired)
            assertEquals(listOf("anonymous", "session"), transport.calls)
        }
    }

    @Test fun sessionReplacedDuringBackoffIsNotAskedAgain() = runBlocking {
        transport.anonymous = { Reply(403) }
        transport.session = { transport.generation++; throw IOException() }
        assertTrue(failure { service.list(CatalogQuery()) } is IOException)
        assertEquals(listOf("anonymous", "session"), transport.calls)
    }

    @Test fun refusedKindsUseTheSessionFirstUntilItChanges() = runBlocking {
        val top = CatalogQuery(ranking = "top")
        transport.anonymous = { Reply(403) }
        service.list(top)
        service.list(top)
        assertEquals(listOf("anonymous", "session", "session"), transport.calls)

        transport.calls.clear()
        transport.anonymous = { Reply() }
        service.list(CatalogQuery(ranking = "movies"))
        service.list(CatalogQuery())
        assertEquals(listOf("anonymous", "anonymous"), transport.calls)

        transport.calls.clear()
        transport.generation++
        service.list(top)
        assertEquals(listOf("anonymous"), transport.calls)
    }

    @Test fun expiredSessionFallsBackToAnonymousAndIsForgotten() = runBlocking {
        transport.anonymous = { if (it == 1) Reply(403) else Reply() }
        transport.session = { if (it == 1) Reply() else Reply(302, location = "/login") }
        repeat(3) { service.list(CatalogQuery()) }
        assertEquals(listOf("anonymous", "session", "session", "anonymous", "anonymous"), transport.calls)
    }

    @Test fun otherHostsNeverUseTheJavDbSession() = runBlocking {
        transport.anonymous = { Reply(403) }
        val work = Work("fc2-ppv-1", Source.FC2, "FC2-PPV-1", "样本", "https://123av.com/cn/v/fc2-ppv-1")
        assertEquals(403, (failure { service.detail(work) } as HttpStatusException).code)
        assertEquals(listOf("anonymous"), transport.calls)
    }

    private suspend fun failure(block: suspend () -> Unit): Throwable? =
        try { block(); null } catch (error: Exception) { error }

    private companion object {
        const val PAGE = """<div class="movie-list"><div class="item"><a href="/v/one"><div class="video-title"><strong>ABC-123</strong> 标题</div></a></div></div>"""
    }
}
