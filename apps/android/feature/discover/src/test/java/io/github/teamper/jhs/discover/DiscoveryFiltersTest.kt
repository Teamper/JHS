package io.github.teamper.jhs.discover

import io.github.teamper.jhs.model.*
import org.junit.Assert.*
import org.junit.Test

class DiscoveryFiltersTest {
    private val first = Work("first", Source.JAVDB, "ABC-301", "样本", subtitle = true)
    private val watched = first.copy(id = "watched", flags = Status.WATCHED.bit)
    private val downloaded = first.copy(id = "downloaded", flags = Status.DOWNLOADED.bit)
    private val favorite = first.copy(id = "favorite", flags = Status.FAVORITE.bit)
    private val rated = first.copy(id = "rated", personalRating = 3)
    private val silent = first.copy(id = "silent", subtitle = false)
    private val page = CatalogFeed(works = listOf(first, watched, downloaded, favorite, rated, silent), nextPage = 2)

    @Test fun togglesAreIndependentAndApplyAfterTheLatestLocalOverlay() {
        val noWatched = DiscoverOptions().toggle(CatalogFilter.HIDE_WATCHED)
        val noDownloaded = DiscoverOptions().toggle(CatalogFilter.HIDE_DOWNLOADED)
        assertEquals(page.works - watched, DiscoverUiState(noWatched, page).works)
        assertEquals(page.works - downloaded, DiscoverUiState(noDownloaded, page).works)
        val both = noWatched.toggle(CatalogFilter.HIDE_DOWNLOADED)
        assertEquals(noDownloaded, both.toggle(CatalogFilter.HIDE_WATCHED))
        val captions = both.toggle(CatalogFilter.SUBTITLED)
        assertEquals(listOf(first, favorite, rated), DiscoverUiState(captions, page).works)
        val options = captions.toggle(CatalogFilter.UNREVIEWED)
        val state = DiscoverUiState(options, page)
        assertEquals(listOf(first), state.works)
        val edited = page.copy(works = page.works.map { it.copy(flags = Status.WATCHED.bit) })
        assertTrue(state.copy(feed = edited).works.isEmpty())
        assertEquals(listOf(first), state.copy(feed = page).works)
        assertEquals(listOf(favorite), DiscoverUiState(captions.toggle(CatalogFilter.FAVORITE), page).works)
        assertEquals(page.works.size, state.feed.works.size)
    }

    @Test fun savedFiltersRoundTripAndUpgradeTheEarlierSingleChoice() {
        val both = setOf(CatalogFilter.HIDE_WATCHED, CatalogFilter.HIDE_DOWNLOADED)
        assertEquals(both, restoreFilters(null, "UNSEEN"))
        assertEquals(both, restoreFilters(both.map { it.name } + "unknown", "ALL"))
        assertEquals(setOf(CatalogFilter.UNREVIEWED), restoreFilters(null, "UNREVIEWED"))
        assertTrue(restoreFilters(emptyList(), "FAVORITE").isEmpty())
        assertTrue(restoreFilters(null, "ALL").isEmpty())
    }

    @Test fun emptyAndBlockedPagesAllowBoundedContinuationAndRespectLoadingAndErrors() {
        val empty = CatalogFeed(nextPage = 2)
        assertTrue(empty.canAutoPage(0))
        assertTrue(page.canAutoPage(2))
        assertFalse(empty.canAutoPage(3))
        assertFalse(page.copy(loading = true).canAutoPage(0))
        assertFalse(page.copy(refreshing = true).canAutoPage(0))
        assertFalse(page.copy(issue = CatalogIssue("需要登录", "javdb")).canAutoPage(0))
        assertFalse(empty.copy(nextPage = null).canAutoPage(0))
    }
}
