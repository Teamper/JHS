package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbListMembershipRequired
import io.github.teamper.jhs.session.HttpStatusException
import java.io.IOException
import java.net.SocketTimeoutException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class RelatedListsPagerTest {
    private val list = RemoteList("demo", "样本", "https://javdb.com/lists/demo")

    @Test fun anEmptyResponseIsDifferentFromDisabledLoadingFailedAndFiltered() = runTest {
        var attempt = 0
        val pager = DetailPager(this, RemoteList::id, ::listIssue) {
            when (++attempt) {
                1 -> throw IllegalArgumentException("unexpected server text")
                2 -> DetailBatch(emptyList())
                else -> DetailBatch(listOf(list))
            }
        }
        assertFalse(pager.state.value.sourceEmpty)
        pager.reset(true)
        pager.resume()
        assertTrue(pager.state.value.loading)
        assertFalse(pager.state.value.sourceEmpty)
        yield()
        assertFalse(pager.state.value.sourceEmpty)
        assertEquals("未能识别 JavDB 清单页面。", pager.state.value.issue?.message)
        pager.next()
        yield()
        assertTrue(pager.state.value.sourceEmpty)
        assertNull(pager.state.value.next)
        assertNull(pager.state.value.issue)
        pager.reset(true)
        pager.resume()
        yield()
        assertFalse(pager.state.value.copy(items = emptyList()).sourceEmpty)
    }

    @Test fun failedNextPagePreservesWorksRetriesThatPageAndDropsDuplicates() = runTest {
        val calls = mutableListOf<Int>()
        val one = Work("one", Source.JAVDB, "ABC-123", "样本")
        val pager = DetailPager(this, Work::key, ::listIssue) { page ->
            calls += page
            when (calls.size) {
                1 -> DetailBatch(listOf(one), 2)
                2 -> throw SocketTimeoutException("private URL")
                else -> DetailBatch(listOf(one, one.copy(id = "two")))
            }
        }
        pager.reset(true)
        pager.resume()
        yield()
        repeat(2) { pager.next() }
        yield()
        assertEquals(listOf(one), pager.state.value.items)
        assertEquals(2, pager.state.value.next)
        assertEquals("清单请求超时，请重试。", pager.state.value.issue?.message)
        pager.next()
        yield()
        assertEquals(listOf(1, 2, 2), calls)
        assertEquals(listOf("one", "two"), pager.state.value.items.map(Work::id))
        assertNull(pager.state.value.issue)
        assertNull(pager.state.value.next)
    }

    @Test fun cancelledReadCanResumeWithoutLeavingTheTabLoading() = runTest {
        var calls = 0
        val pager = DetailPager(this, RemoteList::id, ::listIssue) {
            if (++calls == 1) throw CancellationException()
            DetailBatch(listOf(list))
        }
        pager.reset(true)
        pager.resume()
        yield()
        assertFalse(pager.state.value.loading)
        assertNull(pager.state.value.issue)
        pager.resume()
        yield()
        assertEquals(listOf(list), pager.state.value.items)
    }

    @Test fun previousSessionCannotOverwriteAResumedTab() = runTest {
        val late = CompletableDeferred<Unit>()
        var calls = 0
        val pager = DetailPager(this, RemoteList::id, ::listIssue) {
            if (++calls == 1) {
                withContext(NonCancellable) { late.await() }
                DetailBatch(listOf(list.copy(id = "old")))
            } else DetailBatch(listOf(list))
        }
        pager.reset(true)
        pager.resume()
        yield()
        pager.pause()
        pager.reset(true)
        assertFalse(pager.state.value.loading)
        pager.resume()
        yield()
        late.complete(Unit)
        yield()
        assertEquals(2, calls)
        assertEquals(listOf(list), pager.state.value.items)
    }

    @Test fun requestsExplainAccessAndNetworkErrorsWithoutExposingTheServerResponse() {
        val login = listIssue(CatalogAccessRequired("javdb"))
        val membership = listIssue(JavDbListMembershipRequired())
        assertEquals("javdb", login.loginSite)
        assertEquals("javdb", membership.loginSite)
        assertTrue(login.message.contains("验证"))
        assertTrue(membership.message.contains("会员"))
        assertEquals(DetailIssue("清单请求失败（HTTP 503）。", null), listIssue(HttpStatusException(503)))
        assertEquals(DetailIssue("清单请求失败，请检查网络。", null), listIssue(IOException("private response")))
    }
}
