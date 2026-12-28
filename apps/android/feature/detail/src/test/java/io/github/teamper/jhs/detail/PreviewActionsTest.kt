package io.github.teamper.jhs.detail

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.model.*
import org.junit.Assert.*
import org.junit.Test

class PreviewActionsTest {
    private val hash = "a".repeat(40)
    private val item = Magnet("magnet:?xt=urn:btih:$hash", "ABC-123 1080p")
    private val work = Work("sample", Source.JAVDB, "ABC-123", "样本")
    private val pending = DownloadReceipt("one", "ABC-123", "one115", hash, DownloadState.PENDING, 100)
    private val second = pending.copy(key = "two", site = "pan123", state = DownloadState.DOWNLOADING)
    private val different = pending.copy(key = "other", submittedAt = 500, hash = "b".repeat(40))

    @Test fun knownResourcesMustMatchBothWorkAndMagnetAndNeverGuessBetweenDrives() {
        val rows = listOf(different, pending.copy(resourceType = "ed2k"), second, pending.copy(hash = null),
            pending.copy(number = "ABC-1234"), pending)
        assertEquals(listOf(second, pending), work.copy(magnets = listOf(item)).previewTasks(rows))
        assertTrue(work.copy(magnets = listOf(item.copy(uri = "invalid"))).previewTasks(rows).isEmpty())
        assertEquals(listOf(pending), work.copy(magnets = listOf(item)).previewTasks(listOf(different, pending)))
    }

    @Test fun cardWithoutMagnetsOffersAllVersionsAndPreservesTheExactAttempt() {
        val rows = listOf(different, second, pending, pending.copy(key = "other-account", attemptId = "older"))
        assertEquals(rows, work.previewTasks(rows + pending.copy(number = "ABC-123A")))
        assertTrue(work.copy(eligible = false).previewTasks(rows).isEmpty())
        assertTrue(work.copy(number = "JAVDB-123").previewTasks(listOf(pending.copy(number = "JAVDB-123"))).isEmpty())
        val fc2 = pending.copy(number = "FC2-1234567")
        assertEquals(listOf(fc2), work.copy(number = "FC2-PPV-1234567").previewTasks(listOf(fc2, pending)))
    }
}
