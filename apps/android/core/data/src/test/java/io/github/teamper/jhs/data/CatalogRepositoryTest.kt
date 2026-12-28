package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.session.JhsHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test

class CatalogRepositoryTest {
    @Test fun detailCacheEvictsLeastRecentEntryAndProjectsCurrentLibraryFields() = runTest {
        val saved = MutableStateFlow(emptyMap<String, Work>())
        var requests = 0
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { items, _ ->
            observeLocalOverlay(items, saved, flowOf(null))
        }, detailCapacity = 2) { seed ->
            seed.copy(title = seed.title + " · " + (++requests))
        }
        val a = work("a")
        val b = work("b")
        val c = work("c")
        val first = repository.detail(a)
        repository.detail(b)
        assertEquals(first, repository.detail(a))
        repository.detail(c)
        assertEquals(first, repository.detail(a))
        repeat(2) { repository.detail(b) }
        assertEquals(4, requests)
        assertNotEquals(first, repository.detail(a, refresh = true))

        saved.value = mapOf(a.number!! to a.copy(flags = Status.FAVORITE.bit, personalRating = 5, note = "备注"))
        val overlay = repository.observeCards(listOf(first)).first().single()
        assertEquals(first.title, overlay.title)
        assertEquals(Status.FAVORITE.bit, overlay.flags)
        assertEquals(5, overlay.personalRating)
        assertEquals("备注", overlay.note)
    }

    @Test fun cachedDetailCannotTransferItsNumberOrSubmissionEligibilityToAnotherCard() = runTest {
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }) { it }
        val original = work("same-id")
        repository.detail(original)
        val changed = original.copy(number = "ABC-124")
        assertEquals(changed, repository.detail(changed))
        assertFalse(repository.detail(original.copy(eligible = false)).eligible)
    }

    @Test fun aLateDismissedPanelCannotReplaceTheReopenedPanelsDetailCache() = runTest {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var calls = 0
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }) { seed ->
            val call = ++calls
            if (call == 1) withContext(NonCancellable) { started.complete(Unit); release.await() }
            seed.copy(title = "详情 $call")
        }
        val seed = work("same-id")
        val old = async { repository.detail(seed) }
        started.await()
        old.cancel()
        assertEquals("详情 2", repository.detail(seed).title)
        release.complete(Unit)
        old.join()
        assertEquals("详情 2", repository.detail(seed).title)
        assertEquals(2, calls)
    }

    @Test fun dismissedSessionCannotFillTheCacheAfterLoginChanges() = runTest {
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        var requests = 0
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }) { seed ->
            requests++
            if (requests == 1) {
                started.complete(Unit)
                finish.await()
            }
            seed.copy(title = "会话 $requests")
        }
        val seed = work("pending")
        val late = async { runCatching { repository.detail(seed) } }
        started.await()
        repository.invalidateSession(Source.JAVDB.sessionSite)
        finish.complete(Unit)
        assertTrue(late.await().exceptionOrNull() is CancellationException)
        assertEquals(1, repository.sessionVersions.value[Source.JAVDB.sessionSite])
        assertEquals("会话 2", repository.detail(seed).title)
        assertEquals("会话 2", repository.detail(seed).title)
        assertEquals(2, requests)
    }

    private fun work(id: String) = Work(id, Source.JAVDB, "ABC-123", id, "https://javdb.com/v/$id")
}
