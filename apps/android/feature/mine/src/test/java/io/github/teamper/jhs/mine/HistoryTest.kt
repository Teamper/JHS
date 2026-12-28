package io.github.teamper.jhs.mine

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.HistoryOperation
import io.github.teamper.jhs.data.LibraryHistory
import io.github.teamper.jhs.data.OfflineAttempt
import io.github.teamper.jhs.model.DownloadState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class HistoryTest {
    private val failed = DownloadReceipt("key", "ABC-108", "one115", "local-hash", DownloadState.FAILED, 5,
        attemptId = "attempt", resourceType = "ed2k", retryable = true)
    private val attempt = OfflineAttempt("attempt", "one115", "ed2k", "ABC-108", 5, DownloadState.FAILED)
    private val history = LibraryHistory(listOf(
        HistoryOperation("first", "更新清单", listOf("ABC-101", "ABC-108"), 6, false),
        HistoryOperation("second", "评分", listOf("ABC-200"), 4, true),
        HistoryOperation(null, "编辑作品", listOf("ABC-300"), 1, false),
    ), listOf(attempt, attempt.copy(id = "remote", site = "pan123", at = 3, type = "magnet")))

    @Test fun unifiesAttemptsWithTheirOwnReceiptsAndFiltersAcrossTypes() {
        val rows = historyItems(history, listOf(failed), emptyList())
        assertEquals(listOf(6L, 5L, 4L, 3L, 1L), rows.map(HistoryItem::at))
        assertEquals(5, rows.distinctBy(HistoryItem::key).size)
        assertEquals(3, rows.count { it.matches(" abc-108 ", HistoryFilter.ALL) })
        assertEquals(2, rows.count { it.matches("abc-108", HistoryFilter.OFFLINE) })
        assertEquals(HistoryAction.UNDO, rows.single { it.matches("清单", HistoryFilter.UNDOABLE) }.action)
        assertNull(rows.single { it.matches("", HistoryFilter.UNDONE) }.action)
        assertNull(rows.single { it.matches("编辑", HistoryFilter.OPERATIONS) }.action)
        assertEquals(HistoryAction.RETRY, rows.single { it.matches("ed2k", HistoryFilter.FAILED) }.action)
        assertNull(rows.single { it.matches("磁力", HistoryFilter.PAN123) }.action)
        assertEquals(2, rows.count { it.matches("云盘", HistoryFilter.OFFLINE) })
    }

    @Test fun onlyAnExplicitlyRetryableLocalFailureIsActionable() {
        fun receipt(item: DownloadReceipt, status: DownloadState = DownloadState.FAILED) =
            historyItems(history.copy(offline = listOf(attempt.copy(state = status))), listOf(item), emptyList())
                .single { it.localKey == item.key }
        assertEquals(HistoryAction.RETRY, receipt(failed).action)
        assertNull(receipt(failed.copy(retryable = false)).action)
        assertNull(receipt(failed.copy(attemptId = null)).action)
        assertNull(receipt(failed, DownloadState.PENDING).action)
        val pending = buildJsonObject { put("state", "pending"); put("attemptId", "in-flight") }
        val raced = historyItems(history, listOf(failed), listOf(failed.key to pending))
        assertTrue(raced.none { it.action == HistoryAction.RETRY })
        assertNull(receipt(failed.copy(state = DownloadState.COMPLETED)).action)
        assertNull(receipt(failed.copy(state = DownloadState.PENDING, canVerify = false)).action)
        for (state in listOf(DownloadState.PENDING, DownloadState.SUBMITTED, DownloadState.DOWNLOADING)) {
            assertEquals(HistoryAction.VERIFY, receipt(failed.copy(state = state)).action)
        }
        assertNotEquals(receipt(failed), receipt(failed.copy(attemptId = "replacement")))
        assertTrue(historyItems(history, emptyList(), emptyList()).filter { it.download != null }.all { it.action == null })
    }

    @Test fun pendingSubtitleUsesOnlyItsBoundLocalVerificationKeyAndDoesNotLeakPaths() {
        val subtitle = buildJsonObject {
            put("state", "pending"); put("providerId", "115"); put("carNum", "ABC-101")
            put("resourceType", "subtitle"); put("filename", "private.srt"); put("accountBinding", "private")
        }
        val rows = historyItems(LibraryHistory(emptyList(), emptyList()), emptyList(), listOf(
            "subtitle" to subtitle, "legacy" to JsonObject(subtitle - "accountBinding"),
        ))
        assertEquals(HistoryAction.VERIFY, rows.single { it.localKey == "subtitle" }.action)
        assertNull(rows.single { it.localKey == "legacy" }.action)
        assertTrue(rows.all { it.matches("字幕", HistoryFilter.PENDING) })
        assertFalse(rows.toString().contains("private"))
    }

    @Test fun aCancelledCloudSessionEndsVerificationOrRetryWithNoAutomaticReplay() = runBlocking {
        var calls = 0
        fun interrupted(): Nothing { calls++; throw CancellationException("private account") }
        for (state in listOf(DownloadState.PENDING, DownloadState.FAILED)) {
            val rows = historyItems(history, listOf(failed.copy(state = state)), emptyList())
            val result = performHistoryAction(rows.single { it.localKey == failed.key }, rows,
                undo = { error("unexpected undo") }, verify = { interrupted() }, retry = { _, _ -> interrupted() })
            assertTrue(result.orEmpty().contains("核对"))
        }
        assertEquals(2, calls)
    }

    @Test fun pendingUnboundAndReplacedAttemptsCannotReachTheRetryProvider() = runBlocking {
        val calls = mutableListOf<String>()
        val initial = historyItems(history, listOf(failed), emptyList())
        val selected = initial.single { it.action == HistoryAction.RETRY }
        val pending = historyItems(history, listOf(failed.copy(state = DownloadState.PENDING)), emptyList())
        val replacement = historyItems(history, listOf(failed.copy(attemptId = "replacement")), emptyList())
        suspend fun act(row: HistoryItem, latest: List<HistoryItem>) = performHistoryAction(row, latest,
            undo = { error("unexpected undo") }, verify = { calls += "verify/$it"; false },
            retry = { key, attemptId -> calls += "retry/$key/$attemptId"; "retried" })
        act(selected, pending)
        act(selected, replacement)
        for (unsafe in listOf(selected.copy(attemptId = null), selected.copy(attemptId = " "),
            selected.copy(download = DownloadState.PENDING))) act(unsafe, listOf(unsafe))
        act(initial.single { it.site == "pan123" }, initial)
        assertTrue(calls.isEmpty())
        act(pending.single { it.action == HistoryAction.VERIFY }, pending)
        assertEquals(listOf("verify/key"), calls)
        act(selected, initial)
        assertEquals(listOf("verify/key", "retry/key/attempt"), calls)
    }
}
