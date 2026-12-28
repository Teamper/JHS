package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.Magnet
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class MagnetSearchTest {
    private val native = Magnet("magnet:?xt=urn:btih:" + "0".repeat(40), "站内标题", "1 GiB", seeders = 1)
    private val same = Magnet("magnet:?dn=other&xt=urn%3Abtih%3A" + "A".repeat(32),
        "ABC-123 4K", "1 GiB · 2026-12-01", subtitle = true, seeders = 33)
    private val other = Magnet("magnet:?xt=urn:btih:" + "b".repeat(40), "ABC-123 1080p", seeders = 75)
    private val work = Work("abc", Source.JAVDB, "ABC-123", "样本", magnets = listOf(native))

    @Test fun tagsDoNotConfuseTheWorkNumberFileSizeOrANegativeSubtitleLabelWithQuality() {
        val marked = native.copy(title = "ABC-720-UC", metadata = "1080 MB")
        val negative = other.copy(title = "ABC-720 不带中文字幕", subtitle = true)
        val rows = mergeMagnets(listOf(negative), listOf(marked))
        assertTrue(rows.first().subtitle)
        assertFalse(rows.last().subtitle)
        assertEquals(listOf(0, 0), rows.map(Magnet::quality))
    }

    @Test fun mergesSourcesInStableOrderWithoutGivingExternalTitlesNativeSubmitRights() {
        val results = MagnetSearchState(results = linkedMapOf(
            "U3C3" to listOf(same, other),
            "Sukebei" to listOf(other, same.copy(seeders = 7)),
            "BTSOW" to listOf(native.copy(seeders = null), Magnet("invalid", "无效")),
        ))
        val items = MagnetResults(work.magnets, results)
        assertEquals(2, items.items.size)
        val first = items.items.first()
        assertEquals(native.uri, first.uri)
        assertEquals(native.title, first.title)
        assertEquals("站内 · BTSOW · Sukebei · U3C3", items.sources(first))
        assertEquals("Sukebei · U3C3", items.sources(other))
        assertEquals("2160p · 1 GiB · 2026-12-01", first.metadata)
        assertTrue(first.subtitle)
        assertEquals(33, first.seeders)
        assertNull(directMagnet(work, listOf(first)))
        assertNull(directMagnet(work, listOf(other)))
        for (action in listOf(DetailAction.CLOUD, DetailAction.MAGNETS)) {
            val panel = ResourceUiState(ResourceRequest(work, action), magnetSearch = results)
            assertEquals(items.items, panel.magnets)
            assertEquals(listOf(native), panel.copy(magnetSearch = MagnetSearchState()).magnets)
        }
    }

    @Test fun allFourStartTogetherPublishIncrementallyAndRetryOnlyUnavailableSources() = runTest {
        val gates = externalMagnetSources.associateWith { CompletableDeferred<Unit>() }
        val calls = mutableListOf<String>()
        var state = MagnetSearchState()
        val search = MagnetSearch(this, { source, number ->
            assertEquals("ABC-123", number)
            calls += source
            gates.getValue(source).await()
            when (source) {
                "BTSOW" -> listOf(other)
                "U9A9" -> if (calls.count { it == source } == 1) error("unavailable") else listOf(same)
                else -> emptyList()
            }
        }, { state = it })
        search.start("ABC-123", ALL_MAGNET_SOURCES)
        search.start("ABC-123", "U9A9")
        runCurrent()
        assertEquals(externalMagnetSources, calls)
        assertEquals(externalMagnetSources.toSet(), state.pending)
        gates.getValue("BTSOW").complete(Unit)
        runCurrent()
        assertTrue(state.searching)
        assertEquals(listOf(other), state.results["BTSOW"])
        gates.values.forEach { it.complete(Unit) }
        runCurrent()
        assertFalse(state.searching)
        assertEquals(setOf("U9A9"), state.failed)
        assertTrue(state.results.getValue("Sukebei").isEmpty())
        search.retry("ABC-123")
        runCurrent()
        assertTrue(state.retryable.isEmpty())
        assertEquals(externalMagnetSources + "U9A9", calls)
        assertEquals(listOf(same), state.results["U9A9"])
        assertEquals(listOf(other), state.results["BTSOW"])
    }

    @Test fun cancellationKeepsCompletedRowsAndLateResponsesCannotModifyANewSearch() = runTest {
        val finish = CompletableDeferred<Unit>()
        var state = MagnetSearchState()
        var updates = 0
        val search = MagnetSearch(this, { source, number ->
            if (source == "BTSOW") listOf(native)
            else if (number == "ABC-123") {
                withContext(NonCancellable) { finish.await() }
                listOf(same)
            } else listOf(other)
        }, { state = it; updates++ })
        try {
            search.start("ABC-123", "unknown")
            assertEquals(0, updates)
            search.start("ABC-123", ALL_MAGNET_SOURCES)
            runCurrent()
            search.cancel()
            assertFalse(state.searching)
            assertEquals(setOf("Sukebei", "U9A9", "U3C3"), state.cancelled)
            assertEquals(listOf(native), state.results["BTSOW"])
            search.reset()
            assertFalse(state.started)
            search.start("ABC-999", "U3C3")
            runCurrent()
            val before = updates
            finish.complete(Unit)
            runCurrent()
            assertEquals(before, updates)
            assertEquals(mapOf("U3C3" to listOf(other)), state.results)
        } finally {
            finish.complete(Unit)
        }
    }

    @Test fun selectedSourceCanBeRefreshedWithoutDiscardingOtherProviders() = runTest {
        var state = MagnetSearchState()
        var btsow = listOf(native)
        val search = MagnetSearch(this, { source, _ -> if (source == "BTSOW") btsow else listOf(other) }, { state = it })
        fun runSource(source: String) {
            search.start("ABC-123", source)
            runCurrent()
        }
        runSource("BTSOW")
        runSource("Sukebei")
        btsow = emptyList()
        runSource("BTSOW")
        assertEquals(mapOf("BTSOW" to emptyList(), "Sukebei" to listOf(other)), state.results)
        assertFalse(state.searching)
        assertNull(work.copy(eligible = false).searchNumber())
        assertNull(work.copy(number = "JAVDB-123").searchNumber())
    }
}
