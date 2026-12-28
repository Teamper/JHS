package io.github.teamper.jhs.mine

import io.github.teamper.jhs.data.HistoryOperation
import io.github.teamper.jhs.data.LibraryHistory
import io.github.teamper.jhs.data.OfflineAttempt
import io.github.teamper.jhs.model.DownloadState
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HistoryNavigationTest {
    @Test fun browseIsAnIndependentLocalFilterAndUsesTheSameUrlIdentityAsRecent() {
        val visit = Work("one", Source.JAVDB, "ABC-101", "作品样本", "https://javdb.com/v/one")
        val other = visit.copy(id = "two", url = "https://javdb.com/v/two")
        val items = visitItems(listOf(other, visit, other))
        assertEquals(listOf(other, visit), items.map { it.visit })
        assertNotEquals(items[0].key, items[1].key)
        for (item in items) {
            assertEquals(listOf(HistoryFilter.BROWSE), HistoryFilter.entries.filter { item.matches("", it) })
            assertTrue(item.matches("abc-101", HistoryFilter.BROWSE))
            assertTrue(item.matches("样本", HistoryFilter.BROWSE))
            assertNull(item.action)
        }
    }

    @Test fun aFourthNumberAndRemoteAttemptsRemainSearchableWithoutAcquiringAnyActions() = runBlocking {
        val codes = (100..104).map { "ABC-$it" }
        val operation = HistoryOperation(null, "更新状态", codes, 5, false)
        val attempt = OfflineAttempt("desktop", "one115", "magnet", codes[3], 2, DownloadState.FAILED)
        val rows = historyItems(LibraryHistory(listOf(operation), listOf(attempt)), emptyList(), emptyList())
        assertEquals(codes, rows.first().numbers)
        for (row in rows) {
            assertTrue(row.matches("abc-103", HistoryFilter.ALL))
            assertFalse(row.matches("", HistoryFilter.BROWSE))
            assertNull(row.action)
            assertNull(performHistoryAction(row, rows, { error("undo") }, { error("verify") }, { _, _ -> error("retry") }))
        }
    }
}
