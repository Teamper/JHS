package io.github.teamper.jhs.library

import io.github.teamper.jhs.data.LibraryShelves
import io.github.teamper.jhs.data.SmartView
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LibraryShelfTest {
    @Test fun viewportAccountsForHeaderFooterAndOneUpcomingRow() {
        val rows = List(60) { Work("id-$it", Source.JAVDB, "ABC-$it", "") }
        assertEquals(emptyList<Work>(), libraryWindow(rows, 0, -1, 2))
        assertEquals(rows.take(8), libraryWindow(rows, 0, 6, 2))
        assertEquals(rows.subList(20, 30), libraryWindow(rows, 21, 28, 2))
        assertEquals(rows.subList(20, 25), libraryWindow(rows, 21, 24, 1))
        assertEquals(rows.takeLast(2), libraryWindow(rows, 59, 61, 2))
        assertEquals(emptyList<Work>(), libraryWindow(rows, 61, 61, 1))
    }

    @Test fun savePreviewMakesBothSidesOfTheQueryVisibleAndResolvesTheCurrentName() {
        val query = LibraryQuery("海", flags = Status.DOWNLOADED.bit, excludedFlags = Status.WATCHED.bit,
            collection = "list", unrated = true, sort = LibrarySort.RELEASE)
        assertEquals("关键词「海」 · 已下载 · 排除已看 · 清单「假日」 · 待鉴定 · 按发行日期排序",
            query.summary(mapOf("list" to "假日")))
    }

    @Test fun changingOneFlagNeverDropsOtherExclusionsOrScope() {
        for (shelf in listOf(Shelf.TO_WATCH, Shelf.TO_DOWNLOAD)) {
            val original = LibraryQuery(text = "北岸", collection = "weekend", limit = 300,
                flags = shelf.required, excludedFlags = shelf.excluded, rated = true, sort = LibrarySort.RELEASE)
            val blocked = LibraryUiEvent.ToggleStatus(Status.BLOCKED.bit, exclude = true)
            val mixed = original.filtered(blocked).filtered(LibraryUiEvent.ToggleStatus(shelf.required))
            assertEquals(original.copy(limit = PAGE_SIZE, flags = 0,
                excludedFlags = shelf.excluded or Status.BLOCKED.bit), mixed)
            val switched = mixed.filtered(LibraryUiEvent.ToggleStatus(shelf.excluded))
            assertEquals(Status.BLOCKED.bit, switched.excludedFlags)
            assertEquals(shelf.excluded, switched.flags)
            assertEquals(mixed, switched.filtered(LibraryUiEvent.ToggleStatus(shelf.excluded, exclude = true)))
            assertEquals("weekend", mixed.filtered(LibraryUiEvent.Reset, "weekend").collection)
        }
    }

    @Test fun editsRetainIdentityAndTheDraftKeepsAllAtTheFront() {
        val view = SmartView(label = "  周末  ", query = LibraryQuery(text = "海"))
        val initial = ShelfDraft(LibraryShelves())
        val added = initial.accept(view)
        assertEquals("周末", added.tabs[1].label)
        assertEquals(added, added.move(Shelf.ALL.id, 2))
        assertEquals(added, added.move(view.id, 0))
        val pinned = added.move(Shelf.TO_WATCH.id, 1)
        assertEquals(listOf(Shelf.ALL.id, Shelf.TO_WATCH.id, view.id), pinned.tabs.take(3).map { it.id })
        val renamed = view.copy(label = "周六", query = LibraryQuery(unrated = true))
        val edited = pinned.accept(renamed)
        assertEquals(renamed, edited.tabs[2])
        assertEquals(Shelf.entries.size + 1, edited.tabs.size)
        assertEquals(Shelf.entries, initial.tabs)
    }

    @Test fun searchAndSortPreserveTheExactShelfSelection() {
        for (shelf in Shelf.entries) {
            val query = LibraryQuery(text = "北岸", sort = LibrarySort.NUMBER,
                flags = shelf.required, excludedFlags = shelf.excluded)
            assertEquals(shelf, query.selectedShelf)
            assertNull(query.copy(collection = "weekend").selectedShelf)
            assertNull(query.copy(rated = true).selectedShelf)
            assertNull(query.copy(unrated = true).selectedShelf)
        }
        assertNull(LibraryQuery(flags = Status.FAVORITE.bit or Status.WATCHED.bit).selectedShelf)
    }

    @Test fun theCountDistinguishesAPageFromTheFullResult() {
        val row = Work("fixture", Source.JAVDB, "ABC-125", "北岸")
        val page = LibraryPageResult(List(PAGE_SIZE) { row }, loading = false, hasMore = true)
        assertEquals("$PAGE_SIZE+", page.countLabel)
        assertEquals(PAGE_SIZE.toString(), page.copy(hasMore = false).countLabel)
        assertEquals("0", LibraryPageResult(loading = false).countLabel)
        assertNull(page.copy(loading = true).countLabel)
        assertNull(page.copy(error = "读取失败").countLabel)
    }
}
