package io.github.teamper.jhs.mine

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.target
import io.github.teamper.jhs.model.DownloadState
import org.junit.Assert.*
import org.junit.Test

class CloudTaskStateTest {
    private val failed = DownloadReceipt("key", "ABC-123", "one115", "a".repeat(40),
        DownloadState.FAILED, 1, attemptId = "first", retryable = true)

    @Test fun activePendingAndFailedAreDisjointAndClearingRestoresCompleted() {
        fun shown(mode: TaskFilter) = DownloadState.entries.filter(mode::includes)
        assertEquals(listOf(DownloadState.FAILED), shown(TaskFilter.FAILED))
        assertEquals(listOf(DownloadState.PENDING), shown(TaskFilter.PENDING))
        assertEquals(listOf(DownloadState.SUBMITTED, DownloadState.DOWNLOADING), shown(TaskFilter.ACTIVE))
        assertEquals(DownloadState.entries, shown(TaskFilter.ALL))
    }

    @Test fun aFocusedTaskCannotOperateOnANeighborOrANewerAttempt() {
        val other = failed.copy(key = "different", site = "pan123")
        val selected = CloudUiState(downloads = listOf(other, failed), target = failed.target)
        assertTrue(selected.current(failed))
        assertFalse(selected.current(other))
        assertEquals(failed, selected.focused)
        assertTrue(failed.canRetry)
        val next = failed.copy(attemptId = "next")
        val stale = selected.copy(downloads = listOf(next))
        assertNull(stale.focused)
        assertFalse(stale.current(failed))
        assertFalse(stale.current(next))
        assertFalse(failed.copy(attemptId = null).canRetry)
        assertFalse(failed.copy(state = DownloadState.PENDING).canRetry)
        assertFalse(failed.copy(retryable = false).canRetry)
    }
}
