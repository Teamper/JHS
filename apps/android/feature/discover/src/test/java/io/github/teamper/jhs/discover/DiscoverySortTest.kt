package io.github.teamper.jhs.discover

import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import org.junit.Assert.assertEquals
import org.junit.Test

class DiscoverySortTest {
    @Test fun sortingLeavesSourcesUntouchedAndKeepsTiesAndMissingDatesStable() {
        val a = Work("a", Source.JAVDB, null, "A", votes = 7, releaseDate = "2025-03-10")
        val b = a.copy(id = "b", votes = null, releaseDate = "invalid")
        val c = a.copy(id = "c", votes = 1200, releaseDate = "2026/03/10")
        val d = a.copy(id = "d")
        val input = listOf(a, b, d, c)
        assertEquals(listOf(c, a, d, b), DiscoverySort.VOTES.applyTo(input))
        assertEquals(listOf(c, a, d, b), DiscoverySort.DATE.applyTo(input))
        assertEquals(input, DiscoverySort.DEFAULT.applyTo(input))
    }
}
