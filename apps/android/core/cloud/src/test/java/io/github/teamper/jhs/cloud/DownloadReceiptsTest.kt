package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.ProviderParser
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class DownloadReceiptsTest {
    private val hash = "a".repeat(40)
    private fun row(site: String = "pan123", state: String = "submitted") = buildJsonObject {
        put("providerId", site)
        put("state", state)
        put("resource", "magnet:?xt=urn:btih:$hash")
        put("carNum", "ABC-123")
        put("resolutionId", "42")
        put("work", Work("a", Source.JAVDB, "ABC-123", "样本").portableFields())
    }
    private val task = CloudTask("123", "样本", "已完成", "42", DownloadState.COMPLETED)

    @Test fun completionRequiresPositiveRemoteEvidenceAndPreference() {
        val entry = row()
        val item = downloadReceipt("key", entry)!!
        assertEquals(DownloadState.SUBMITTED, item.state)
        for (phase in DownloadState.entries - DownloadState.COMPLETED) {
            assertNull(completedWork(item, entry, task.copy(progress = phase), true))
        }
        assertNull(completedWork(item, entry, task, false))
        assertNull(completedWork(item.copy(state = DownloadState.COMPLETED), entry, task, true))
        assertNull(completedWork(item.copy(number = "ABC-999"), entry, task, true))
        assertEquals("ABC-123", completedWork(item, entry, task, true)?.number)
        assertEquals(TaskCounts(3, 1, 1), DownloadState.entries.map { item.copy(state = it) }.counts())
    }

    @Test fun onlyFailuresAndUnknownOutcomesHighlightTheTaskCount() {
        val receipt = downloadReceipt("key", row())!!
        val active = listOf(receipt, receipt.copy(state = DownloadState.DOWNLOADING))
        assertFalse(active.counts().needsAttention)
        for (phase in listOf(DownloadState.PENDING, DownloadState.FAILED)) {
            val counts = (active + receipt.copy(state = phase)).counts()
            assertEquals(3, counts.total)
            assertTrue(counts.needsAttention)
        }
        assertEquals(0, listOf(receipt.copy(state = DownloadState.COMPLETED)).counts().total)
    }

    @Test fun ambiguousOrUnrelatedTaskIdsAreNeverMatched() {
        val row = row()
        val item = downloadReceipt("key", row)!!
        assertNull(matchDownload(row, item, listOf(task.copy(id = "42", hash = null))))
        assertNull(matchDownload(row, item, listOf(task, task.copy(id = "another"))))
        assertEquals(task, matchDownload(row, item, listOf(task)))
        val bound = JsonObject(row + ("taskId" to JsonPrimitive("123")))
        assertNull(matchDownload(bound, item, listOf(task.copy(hash = "999"))))
        assertNull(matchDownload(bound, item, listOf(task.copy(id = "999"))))
        assertEquals(task.copy(hash = null), matchDownload(bound, item, listOf(task.copy(hash = null))))
        val one = row("one115")
        val oneTask = task.copy(hash = hash.uppercase())
        assertEquals(oneTask, matchDownload(one, downloadReceipt("key", one)!!, listOf(oneTask)))
    }

    @Test fun manuallyCheckingOneReceiptCannotClaimATaskAlsoMatchedByAnotherReceipt() {
        val entry = row()
        val one = downloadReceipt("first", entry)!! to entry
        val another = downloadReceipt("second", entry)!! to entry
        val requested = setOf("first")
        assertTrue(uniqueMatches(listOf(one, another), listOf(task), requested).isEmpty())
        assertTrue(uniqueMatches(listOf(another), listOf(task), requested).isEmpty())
        assertEquals("first", uniqueMatches(listOf(one), listOf(task), requested).single().first.key)
    }

    @Test fun inconsistentProgressAndUnknownCodesCannotBecomeCompleted() {
        fun parse(status: String, progress: Int) = ProviderParser.cloudTasks("pan123",
            """{"code":0,"data":{"list":[{"task_id":42,"status":$status,"progress":$progress}]}}""").single().progress
        assertEquals(DownloadState.PENDING, parse("2", 99))
        assertEquals(DownloadState.PENDING, parse("4", 100))
        assertEquals(DownloadState.COMPLETED, parse("2", 100))
        assertEquals(DownloadState.DOWNLOADING, parse("1", 100))
        assertEquals(DownloadState.FAILED, parse("3", 0))
    }

    @Test fun uncertainProviderProgressDoesNotDowngradeConfirmedReceiptsOrHideAmbiguity() {
        for (site in listOf("one115", "pan123")) {
            val entry = row(site)
            val item = downloadReceipt("key", entry)!!
            val complete = if (site == "one115") task.copy(hash = hash) else task
            val unknown = complete.copy(progress = DownloadState.PENDING)
            assertNull(matchDownload(entry, item, listOf(unknown)))
            assertNull(matchDownload(entry, item, listOf(unknown, complete)))
            assertEquals(complete, matchDownload(entry, item, listOf(complete)))
        }
    }
}
