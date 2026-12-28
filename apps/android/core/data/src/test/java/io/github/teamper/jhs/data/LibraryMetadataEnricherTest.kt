package io.github.teamper.jhs.data

import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.session.JhsHttp
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryMetadataEnricherTest {
    @get:Rule val folder = TemporaryFolder()

    private val row = Work("one", Source.JAVDB, "ZOZO-193", "zozo_193", "https://javdb.com/v/one",
        flags = Status.WATCHED.bit, note = "private-note", personalRating = 4, collections = setOf("private-list"))
    private val cover = "https://javdb.com/one.jpg"
    private fun resolved(seed: Work) = seed.copy(title = "作品标题", cover = cover, releaseDate = "2026-02-03")
    private fun repository(cache: LibraryMetadataCache? = null, fetch: suspend (Work) -> Work) = NetworkCatalogRepository(
        CatalogService(JhsHttp()), { works, _ -> flowOf(works) },
        appRouter = null, libraryCache = cache, fetchDetail = fetch,
    )

    @Test fun restartReadsOnlyPublicMetadataAndPreservesLocalFields() = runTest {
        fun index() = LibraryMetadataCache({ folder.root.resolve("cards") }, io = StandardTestDispatcher(testScheduler))
        val first = repository(index()) { seed ->
            assertEquals("", seed.note)
            assertEquals(0, seed.flags)
            assertNull(seed.personalRating)
            resolved(seed)
        }
        val display = LibraryMetadataEnricher(first, this).enrich(row)
        assertEquals(resolved(row), display)
        advanceUntilIdle()
        val text = folder.root.listFiles()!!.single().readText()
        assertFalse(text.contains(row.note))
        assertFalse(text.contains(row.collections.single()))
        val restarted = LibraryMetadataEnricher(repository(index()) { throw AssertionError("network after restart") }, this)
        assertEquals(resolved(row), restarted.enrich(row))
        val changed = row.copy(title = "保留本地标题", releaseDate = "2020-01-01", flags = 0)
        assertEquals(changed.copy(cover = cover), restarted.enrich(changed))
    }

    @Test fun requestsShareAFlightAndOnlyTwoRunAtOnce() = runTest {
        val release = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        var active = 0
        var peak = 0
        val calls = mutableListOf<String>()
        val catalog = object : CatalogRepository by repository(fetch = { error("unexpected detail") }) {
            override suspend fun libraryList(query: CatalogQuery, preferredId: String?): CatalogPage {
                calls += query.text
                peak = maxOf(peak, ++active)
                if (active == 2) started.complete(Unit)
                try { release.await() } finally { active-- }
                return CatalogPage(listOf(resolved(Work(query.text, query.source, query.text, query.text))))
            }
        }
        val service = LibraryMetadataEnricher(catalog, this)
        val rows = (1..6).map { row.copy(id = "ZEX-$it", number = "ZEX-$it", title = "", url = null) }
        val duplicate = async { service.enrich(rows.first()) }
        val tasks = rows.map { async { service.enrich(it) } }
        started.await()
        duplicate.cancelAndJoin()
        release.complete(Unit)
        tasks.forEach { assertNotNull(it.await()) }
        assertEquals(2, peak)
        assertEquals(rows.map { it.number }.toSet(), calls.toSet())
        assertEquals(rows.size, calls.size)
    }

    @Test fun finalConsumerCancelsAndCancelledLookupsDoNotStartCooldown() = runTest {
        val started = CompletableDeferred<Unit>()
        val stopped = CompletableDeferred<Unit>()
        var calls = 0
        val catalog = repository {
            if (++calls == 1) {
                started.complete(Unit)
                try { awaitCancellation() } finally { stopped.complete(Unit) }
            }
            resolved(it)
        }
        val service = LibraryMetadataEnricher(catalog, this)
        val one = async { service.enrich(row) }
        val two = async { service.enrich(row) }
        started.await()
        one.cancelAndJoin()
        assertFalse(stopped.isCompleted)
        two.cancelAndJoin()
        stopped.await()
        assertEquals(resolved(row), service.enrich(row))
        assertEquals(2, calls)
    }

    @Test fun aPartialSearchHitSurvivesDetailFailureAndRespectsCooldown() = runTest {
        var calls = 0
        val cached = row.copy(cover = cover)
        val catalog = object : CatalogRepository by repository(fetch = { calls++; throw java.io.IOException() }) {
            override suspend fun cachedList(query: CatalogQuery, advanced: Boolean) = CatalogPage(listOf(cached))
            override suspend fun libraryList(query: CatalogQuery, preferredId: String?) = CatalogPage()
        }
        val service = LibraryMetadataEnricher(catalog, this)
        repeat(2) { assertEquals(cached, service.enrich(row.copy(url = null))) }
        assertEquals(1, calls)
    }

    @Test fun missesAndErrorsCoolDownAndInvalidRowsStayLocal() = runTest {
        var calls = 0
        var time = 0L
        val item = row.copy(url = null)
        val catalog = object : CatalogRepository by repository(fetch = { error("unexpected detail") }) {
            override suspend fun libraryList(query: CatalogQuery, preferredId: String?) = when (++calls) {
                1 -> throw java.io.IOException()
                2 -> CatalogPage(listOf(resolved(row.copy(number = "ZOZO-1930"))))
                3 -> CatalogPage(listOf(resolved(row.copy(eligible = false))))
                else -> CatalogPage(listOf(resolved(row)))
            }
        }
        val service = LibraryMetadataEnricher(catalog, this) { time }
        repeat(3) { index ->
            assertNull(service.enrich(item))
            time += 59_000_000_000L
            assertNull(service.enrich(item))
            assertEquals(index + 1, calls)
            time += 1_000_000_000L
        }
        assertEquals(resolved(row), service.enrich(item))
        assertNull(service.enrich(resolved(item)))
        assertNull(service.enrich(item.copy(eligible = false)))
        assertNull(service.enrich(item.copy(source = Source.JAVBUS, number = "invalid")))
        assertEquals(4, calls)
    }

    @Test fun javBusAndFc2UsePublicCardsWithoutChangingLocalIdentity() = runTest {
        val queries = mutableListOf<CatalogQuery>()
        val catalog = object : CatalogRepository by repository(fetch = { throw AssertionError("JavBus detail") }) {
            override suspend fun libraryList(query: CatalogQuery, preferredId: String?): CatalogPage {
                queries += query
                assertNull(preferredId)
                return CatalogPage(listOf(resolved(Work("db", query.source, query.text, "", "https://javdb.com/v/db"))))
            }
        }
        val service = LibraryMetadataEnricher(catalog, this)
        for (code in listOf("zex_421", "FC2-12345")) {
            val bus = row.copy(id = code, source = Source.JAVBUS, number = code, title = code, url = "https://www.javbus.com/$code")
            assertEquals(resolved(bus), service.enrich(bus))
        }
        assertEquals(listOf(CatalogQuery(text = "ZEX-421"), CatalogQuery(Source.FC2, "FC2-PPV-12345")), queries)
    }

    @Test fun staleDetailFailureMismatchOrMissingCoverFallsBackByNumber() = runTest {
        for (mode in 0..3) {
            val replacement = resolved(row.copy(id = "new", url = "https://javdb.com/v/new"))
            var searches = 0
            val catalog = object : CatalogRepository by repository(fetch = { seed ->
                when (mode) {
                    0 -> throw java.io.IOException()
                    1 -> resolved(seed.copy(number = "ZOZO-194"))
                    2 -> resolved(seed.copy(id = "wrong"))
                    else -> seed.copy(title = "作品标题")
                }
            }) {
                override suspend fun libraryList(query: CatalogQuery, preferredId: String?): CatalogPage {
                    searches++
                    assertEquals("ZOZO-193", query.text)
                    return CatalogPage(listOf(replacement))
                }
            }
            assertEquals(replacement, LibraryMetadataEnricher(catalog, this).enrich(row))
            assertEquals(1, searches)
        }
    }

    @Test fun exactEditionsPreferTrustedIdThenCoverAndTitleAndTiesSupplyDisplayOnly() = runTest {
        val query = CatalogQuery(text = "ZOZO-193")
        val other = resolved(row.copy(id = "two", url = "https://javdb.com/v/two"))
        val weak = row.copy(cover = "https://untrusted.invalid/one", title = "原版")
        val cards = listOf(other, weak, resolved(row.copy(number = "ZOZO-1930")))
        assertEquals(other.libraryCard(), cards.bestLibraryCard(query, null))
        val preferred = requireNotNull(cards.bestLibraryCard(query, "one"))
        assertEquals("one", preferred.id)
        assertEquals("原版", preferred.title)
        assertEquals(cover, preferred.cover)
        assertEquals(other.libraryCard(), listOf(row.copy(cover = cover), other).bestLibraryCard(query, null))
        val tied = listOf(other.copy(cover = "https://javdb.com/b.jpg"), resolved(row))
        for (order in listOf(tied, tied.reversed())) {
            val catalog = object : CatalogRepository by repository(fetch = { throw AssertionError("tied detail") }) {
                override suspend fun libraryList(query: CatalogQuery, preferredId: String?) = CatalogPage(order)
            }
            val original = row.copy(id = "ZOZO-193", url = null)
            assertEquals(resolved(original), LibraryMetadataEnricher(catalog, this).enrich(original))
        }
    }

    @Test fun incompleteCachedDetailRetainsTitleWhileSearchingForAValidCover() = runTest {
        val alternate = "https://c0.jdbstatic.com/cover.jpg"
        val catalog = object : CatalogRepository by repository(fetch = { throw java.io.IOException() }) {
            override suspend fun cachedDetail(seed: Work) = seed.copy(title = "缓存标题")
            override suspend fun libraryList(query: CatalogQuery, preferredId: String?) = CatalogPage(listOf(
                row.copy(cover = "https://evil.invalid/path?token=secret", coverAlternates = listOf(alternate))))
        }
        val logger = DiagnosticsLogger()
        val match = coroutineScope { LibraryMetadataEnricher(catalog, this, logger).enrich(row) }
        assertEquals(row.copy(title = "缓存标题", cover = alternate), match)
        assertEquals(setOf(DiagnosticEvent.LIBRARY_CACHE, DiagnosticEvent.LIBRARY_DETAIL_MISS,
            DiagnosticEvent.LIBRARY_COVER_REJECTED), logger.entries.value.map { it.event }.toSet())
        for (privateValue in listOf("secret", "ZOZO-193", "https", row.note)) assertFalse(privateValue in logger.report())
    }

    @Test fun partialIndexIsVisibleBeforeNetworkAndKeepsItsFieldsAfterCompletion() = runTest {
        val cache = LibraryMetadataCache({ folder.root.resolve("cards") }, io = StandardTestDispatcher(testScheduler))
        val key = LibraryMetadataCache.Key(CatalogQuery(text = "ZOZO-193"), row.url)
        cache.write(key, cache.epoch, row.copy(title = "已缓存标题")).join()
        val gate = CompletableDeferred<Unit>()
        val service = LibraryMetadataEnricher(repository(cache) { gate.await(); resolved(it) }, this)
        val shown = mutableListOf<Work>()
        val result = async { service.enrich(row, shown::add) }
        advanceTimeBy(150)
        assertEquals(listOf(row.copy(title = "已缓存标题")), shown)
        assertFalse(result.isCompleted)
        gate.complete(Unit)
        assertEquals(resolved(row).copy(title = "已缓存标题"), result.await())
        advanceUntilIdle()
        assertEquals("已缓存标题", cache.read(key, cache.epoch)?.title)
    }

    @Test fun genericDetailCacheCannotMaskAConflictingNumber() = runTest {
        val disk = CatalogCache({ folder.root }, io = StandardTestDispatcher(testScheduler))
        fun open() = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }, cache = disk) {
            resolved(it.copy(number = "ZOZO-194"))
        }
        open().detail(row)
        advanceUntilIdle()
        assertNull(open().cachedDetail(row))
    }

    @Test fun clearingCacheDuringDetailRejectsTheLateResponseAndAnyPendingWrite() = runTest {
        val cache = LibraryMetadataCache({ folder.root.resolve("cards") }, io = StandardTestDispatcher(testScheduler))
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val repo = repository(cache) { started.complete(Unit); release.await(); resolved(it) }
        val service = LibraryMetadataEnricher(repo, this)
        val result = async { service.enrich(row) }
        started.await()
        repo.clearCache("javdb")
        release.complete(Unit)
        assertNull(result.await())
        advanceUntilIdle()
        assertTrue(folder.root.listFiles()!!.isEmpty())
        assertEquals(resolved(row), service.enrich(row))
        advanceUntilIdle()
        assertEquals(1, folder.root.listFiles()!!.size)
    }
}
