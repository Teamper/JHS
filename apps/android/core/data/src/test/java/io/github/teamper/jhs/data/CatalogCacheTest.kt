package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.session.JhsHttp
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class CatalogCacheTest {
    @get:Rule val folder = TemporaryFolder()
    private val site = Source.JAVDB.sessionSite
    private val files get() = folder.root.listFiles().orEmpty().toList()
    private val actor = Actor("a1", "演员", Source.JAVDB, "https://javdb.com/a.jpg", heightCm = 160, cup = "C")
    private val full = Work("one", Source.JAVDB, "ABC-123", "标题", "https://javdb.com/v/one", "https://javdb.com/c.jpg", "2026-01-02",
        cast = listOf(actor), actorNames = listOf(actor.name), publicRating = 4.5, votes = 12, subtitle = true,
        fields = listOf("日期" to "2026-01-02"), stills = listOf(Stills("https://javdb.com/s.jpg", null)),
        trailer = "https://javdb.com/t.mp4", magnets = listOf(Magnet("magnet:?xt=1", "磁力", "1GB", true)),
        related = listOf(Work("two", Source.FC2, null, "相关")), eligible = true,
        coverAlternates = listOf("https://javdb.com/d.jpg"), comments = listOf(Comment("甲", "评论", "2026-01-03")))

    @Test fun storesPublicContentWithoutTokensOrLibraryFields() = runTest {
        val cache = CatalogCache({ folder.root })
        val private = full.copy(previewRequest = PreviewRequest("https://javdb.com/p", "csrf-secret"), flags = 1,
            note = "private-note", personalRating = 5, collections = setOf("private-list"))
        cache.write(site, "search private-query", CatalogPage(listOf(private), listOf(actor), nextPage = 2)).join()
        val text = files.single().readText()
        for (secret in listOf("csrf-secret", "javdb.com/p\"", "private-note", "private-list", "private-query")) assertFalse(secret, secret in text)
        assertFalse("private-query" in files.single().name)
        assertEquals(CatalogPage(listOf(full), listOf(actor)), cache.read(site, "search private-query"))
    }

    @Test fun corruptAndUnknownVersionsAreMisses() = runTest {
        val cache = CatalogCache({ folder.root })
        for (text in listOf("{\"version\":1,\"works\":[", "[]", "{\"version\":2,\"works\":[],\"actors\":[]}", "{\"version\":1}")) {
            cache.write(site, "key", CatalogPage(listOf(full))).join()
            files.single().writeText(text)
            assertNull(text, cache.read(site, "key"))
            assertTrue(files.isEmpty())
        }
    }

    @Test fun boundsEntriesAndBytesAndKeepsRecentlyReadContent() = runTest {
        val page = CatalogPage(listOf(Work("one", Source.JAVDB, null, "标题")))
        val cache = CatalogCache({ folder.root }, maxEntries = 2)
        cache.write(site, "a", page).join()
        cache.write(site, "b", page).join()
        files.forEach { it.setLastModified(1_000) }
        File(folder.root, "orphan.json.tmp").writeText("partial")
        assertNotNull(cache.read(site, "a"))
        cache.write(site, "c", page).join()
        assertEquals(2, files.size)
        assertNull(cache.read(site, "b"))
        assertNotNull(cache.read(site, "a"))

        val size = files.first().length()
        CatalogCache({ folder.root }, maxBytes = size + size / 2).write(site, "d", page).join()
        assertEquals(1, files.size)
        CatalogCache({ folder.root }, maxEntryBytes = 10).write(site, "d", page).join()
        assertTrue(files.isEmpty())
        cache.write(site, "a", page).join()
        cache.write(site, "a", CatalogPage()).join()
        assertTrue(files.isEmpty())
    }

    @Test fun detailSurvivesRestartButKeepsTheCallersIdentity() = runTest {
        val seed = Work("one", Source.JAVDB, null, "种子", full.url, eligible = false)
        val first = repository { full.copy(previewRequest = PreviewRequest("https://javdb.com/p", "token")) }
        first.detail(seed)
        first.awaitCacheWrites()
        var requests = 0
        val restarted = repository { requests++; full }
        val saved = requireNotNull(restarted.cachedDetail(seed))
        assertEquals(full.magnets, saved.magnets)
        assertNull(saved.previewRequest)
        assertNull(saved.number)
        assertFalse(saved.eligible)
        assertEquals(0, requests)
        assertNull(restarted.cachedDetail(seed.copy(url = "https://javdb.com/v/other")))
        restarted.detail(seed)
        assertEquals(1, requests)
        assertNull("memory already answers", restarted.cachedDetail(seed))
    }

    @Test fun sessionChangeAndManualClearingRemoveStoredContent() = runTest {
        val seed = full.copy(title = "种子")
        val first = repository { full }
        first.detail(seed)
        first.awaitCacheWrites()
        val changed = repository { full }
        assertNotNull(changed.cachedDetail(seed))
        changed.invalidateSession(site)
        assertNull(changed.cachedDetail(seed))
        assertNull(repository { full }.cachedDetail(seed))

        changed.detail(seed)
        changed.clearCache()
        assertEquals(1, changed.sessionVersions.value[site])
        assertNull(repository { full }.cachedDetail(seed))
    }

    @Test fun loadsStartedBeforeClearingAreNotStored() = runTest {
        val finish = CompletableDeferred<Unit>()
        val repository = repository { finish.await(); full }
        val seed = full.copy(title = "种子")
        val retired = async { runCatching { repository.detail(seed) } }
        runCurrent()
        repository.invalidateSession(site)
        val late = async { repository.detail(seed) }
        runCurrent()
        repository.clearCache(site)
        finish.complete(Unit)
        assertTrue(retired.await().exceptionOrNull() is CancellationException)
        assertEquals(full, late.await())
        repository.awaitCacheWrites()
        assertTrue(files.isEmpty())
    }

    @Test fun listsIgnoreTagOrderAndNeverServeLaterPagesOrFacets() = runTest {
        val cache = CatalogCache({ folder.root })
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }, cache = cache)
        val query = CatalogQuery(tags = linkedMapOf("c2" to "2", "c1" to "1"))
        cache.write(site, "list|JAVDB|https://javdb.com/tags?c1=1&c2=2", CatalogPage(listOf(full), nextPage = 2)).join()
        assertEquals(CatalogPage(listOf(full)), repository.cachedList(query))
        assertNotNull(repository.cachedList(query.copy(tags = query.tags.toSortedMap())))
        assertNull(repository.cachedList(query.copy(page = 2)))
        assertNull(repository.cachedList(query.copy(facets = true)))
        assertNull(repository.cachedList(query.copy(source = Source.FC2)))
        assertNull(repository.cachedList(CatalogQuery(source = Source.JAVBUS)))
    }

    // A restarted repository owns a separate IO queue. Drain this one before simulating a restart.
    private suspend fun NetworkCatalogRepository.awaitCacheWrites() { cachedDetail(full.copy(id = "barrier")) }
    private fun repository(fetch: suspend (Work) -> Work) = NetworkCatalogRepository(CatalogService(JhsHttp()),
        { works, _ -> flowOf(works) }, cache = CatalogCache({ folder.root }), fetchDetail = fetch)
}
