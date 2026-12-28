package io.github.teamper.jhs.data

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
    private fun repository(fetch: suspend (Work) -> Work) = NetworkCatalogRepository(
        CatalogService(JhsHttp()), { works, _ -> flowOf(works) },
        cache = CatalogCache({ folder.root }), fetchDetail = fetch,
    )

    @Test fun restartReadsOnlyPublicMetadataAndPreservesLocalFields() = runTest {
        val first = repository { seed ->
            assertEquals("", seed.note)
            assertEquals(0, seed.flags)
            assertNull(seed.personalRating)
            resolved(seed)
        }
        val display = LibraryMetadataEnricher(first, this).enrich(row)
        assertEquals(resolved(row), display)
        first.cachedDetail(row.copy(id = "flush")) // Read queued behind the asynchronous disk write.
        val text = folder.root.listFiles()!!.single().readText()
        assertFalse(text.contains(row.note))
        assertFalse(text.contains(row.collections.single()))
        val restarted = LibraryMetadataEnricher(repository { throw AssertionError("network after restart") }, this)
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
        val catalog = object : CatalogRepository by repository({ error("unexpected detail") }) {
            override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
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
        val catalog = object : CatalogRepository by repository({ calls++; throw java.io.IOException() }) {
            override suspend fun cachedList(query: CatalogQuery, advanced: Boolean) = CatalogPage(listOf(cached))
        }
        val service = LibraryMetadataEnricher(catalog, this)
        repeat(2) { assertEquals(cached, service.enrich(row.copy(url = null))) }
        assertEquals(1, calls)
    }

    @Test fun missesAndErrorsCoolDownAndAmbiguousResultsNeverBind() = runTest {
        var calls = 0
        var time = 0L
        val item = row.copy(url = null)
        val catalog = object : CatalogRepository by repository({ error("unexpected detail") }) {
            override suspend fun list(query: CatalogQuery, advanced: Boolean) = when (++calls) {
                1 -> throw java.io.IOException()
                2 -> CatalogPage(listOf(resolved(row.copy(number = "ZOZO-1930"))))
                3 -> CatalogPage(listOf(resolved(row), resolved(row.copy(id = "other"))))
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
        assertNull(service.enrich(item.copy(source = Source.JAVBUS)))
        assertEquals(4, calls)
    }
}
