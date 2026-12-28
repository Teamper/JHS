package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class CloudRetryTest {
    private val work = Work("abc", Source.JAVDB, "ABC-123", "示例")
    private val failed = buildJsonObject {
        put("attemptId", "attempt")
        put("accountBinding", "local-binding")
        put("resource", "magnet:?xt=urn:btih:" + "a".repeat(40))
        put("state", "failed")
        put("providerId", "pan123")
        put("resolutionId", "42")
        put("taskId", "9001")
        put("carNum", work.number)
        put("work", work.portableFields())
    }
    private val old = CloudTask("9001", "ABC-123", "失败", "42", DownloadState.FAILED)

    @Test fun transportAndPayloadErrorsNeverTriggerAnotherPostOrExposeRawErrors() {
        for (site in listOf("one115", "pan123")) {
            var calls = 0
            val failure = assertThrows(IllegalStateException::class.java) {
                runBlocking { submissionResponse(site) { calls++; error("private payload") } }
            }
            assertEquals(1, calls)
            assertEquals(if (site == "one115") "115 任务结果待核实。" else "123 任务结果待核实。", failure.message)
            assertThrows(CancellationException::class.java) {
                runBlocking { submissionResponse(site) { throw CancellationException() } }
            }
        }
    }

    @Test fun firstReadMustMatchTheConfirmedFailureEvenWhenTheResourceKeyIsUnchanged() {
        assertEquals(downloadReceipt("key", failed), confirmedFailure("key", failed, "attempt"))
        for (row in listOf(JsonObject(failed - "attemptId"),
            JsonObject(failed + ("attemptId" to JsonPrimitive("later"))),
            JsonObject(failed + ("state" to JsonPrimitive("pending"))),
            JsonObject(failed + ("submissionOutcome" to JsonPrimitive("unknown"))))) {
            assertThrows(IllegalStateException::class.java) { confirmedFailure("key", row, "attempt") }
        }
        assertThrows(IllegalStateException::class.java) { confirmedFailure("key", failed, "") }
    }

    @Test fun switchingAccountOrReplacingTheFailureInvalidatesTheRetry() {
        val item = downloadReceipt("key", failed)!!
        val uri = requireNotNull(failed.string("resource"))
        checkRetry(item, "key", failed, "local-binding", uri)
        assertThrows(IllegalStateException::class.java) { checkRetry(item, "key", failed, "other", uri) }
        assertThrows(IllegalStateException::class.java) { checkRetry(item, "other", failed, "local-binding", uri) }
        for ((key, value) in mapOf("attemptId" to "next", "state" to "pending", "errorCode" to "NETWORK_ERROR",
            "submissionOutcome" to "unknown")) {
            val latest = JsonObject(failed + (key to JsonPrimitive(value)))
            assertThrows(IllegalStateException::class.java) { checkRetry(item, "key", latest, "local-binding", uri) }
        }
    }

    @Test fun discoveredTaskIdsCannotAuthorizeAnAutomaticRename() {
        val row = buildJsonObject {
            put("taskId", "5"); put("accountBinding", "mine"); put("renameTemplate", "")
        }
        assertFalse(authorizedRename115(row, "mine", ""))
        val acknowledged = JsonObject(row + ("acknowledged115" to JsonPrimitive(true)))
        assertTrue(authorizedRename115(acknowledged, "mine", ""))
        assertFalse(authorizedRename115(acknowledged, "another", ""))
        assertFalse(authorizedRename115(acknowledged, "mine", null))
        assertFalse(authorizedRename115(acknowledged, "mine", "different"))
    }

    @Test fun onlyBoundFailuresWithoutALiveOrUncertainReplacementCanBeRetried() {
        val item = downloadReceipt("key", failed)!!
        assertEquals(listOf("9001"), failedTaskIds("pan123", failed, item, listOf(old)))
        assertNull(failedTaskIds("pan123", failed, item, listOf(old, old)))
        assertNull(failedTaskIds("pan123", failed, item,
            listOf(old, old.copy(id = "9002", hash = "52", progress = DownloadState.SUBMITTED)), "52"))
        for (progress in DownloadState.entries - DownloadState.FAILED) {
            assertNull(failedTaskIds("pan123", failed, item, listOf(old, old.copy(id = "9002", progress = progress))))
            val active = JsonObject(failed + ("state" to JsonPrimitive(progress.name.lowercase())))
            assertFalse(downloadReceipt("key", active)!!.retryable)
        }
        for (missing in listOf("work", "accountBinding", "resource", "attemptId")) {
            assertFalse(downloadReceipt("key", JsonObject(failed - missing))!!.retryable)
        }
    }

    @Test fun returnedIdAndPriorFailuresDoNotLeakIntoTheNewAttempt() {
        val next = JsonObject(failed - "taskId" + mapOf("state" to JsonPrimitive("pending"),
            "previousTasks" to JsonArray(listOf(JsonPrimitive("9001")))))
        val item = downloadReceipt("key", next)!!
        val done = old.copy(id = "9002", progress = DownloadState.COMPLETED)
        assertNull(matchDownload(next, item, listOf(old)))
        assertEquals(done, matchDownload(next, item, listOf(old, done)))
        val bound = JsonObject(next + ("taskId" to JsonPrimitive("9002")))
        assertNull(matchDownload(bound, item, listOf(done, done.copy(hash = "43"))))
        assertNull(matchDownload(bound, item, listOf(done.copy(hash = "43"))))
        assertEquals(work.number, completedWork(item, bound, done, true)?.number)
    }

    @Test fun conflictingTaskIdsCannotAuthorizeRetryOrResourceOnlyCompletion() {
        val item = downloadReceipt("key", failed)!!
        val conflict = old.copy(hash = "99")
        assertNull(failedTaskIds("pan123", failed, item, listOf(conflict)))
        val prior = JsonObject(failed + ("previousTasks" to JsonArray(listOf(JsonPrimitive("8999")))))
        val active = old.copy(id = "8999", hash = null, progress = DownloadState.DOWNLOADING)
        assertNull(failedTaskIds("pan123", prior, item, listOf(old, active)))
        val pending = JsonObject(failed - "taskId" + ("state" to JsonPrimitive("pending")))
        val done = old.copy(progress = DownloadState.COMPLETED)
        assertNull(matchDownload(pending, downloadReceipt("key", pending)!!, listOf(conflict, done)))
    }

    @Test fun ed2kNeedsVerifiedSourceOrItsOwnJobReceiptAndConflictsVetoTheMatch() {
        val link = "ed2k://|file|ABC-123.mkv|123456|" + "a".repeat(32) + "|/"
        val row = JsonObject(failed - "taskId" + mapOf("state" to JsonPrimitive("submitted"),
            "providerId" to JsonPrimitive("one115"), "resourceType" to JsonPrimitive("ed2k"), "resource" to JsonPrimitive(link)))
        val item = downloadReceipt("one", row)!!
        val target = TaskTarget115("5", "17", "33", "a".repeat(32), 123456)
        val done = CloudTask("c".repeat(40), "ABC-123", "完成", "c".repeat(40), DownloadState.COMPLETED, target)
        assertEquals(work.number, completedWork(item, row, done, true)?.number)
        assertNull(completedWork(item, row, done, false))
        assertNull(matchDownload(row, item, listOf(done, done)))
        val noUrl = done.copy(target115 = target.copy(sourceHash = null, ed2kSize = null))
        assertNull(matchDownload(row, item, listOf(noUrl)))
        val previous = JsonObject(row + mapOf("state" to JsonPrimitive("failed"), "responseHash" to JsonPrimitive(done.hash)))
        val retry = confirmedFailure("one", previous, "attempt")
        assertNull(failedTaskIds("one115", previous, retry, listOf(noUrl)))
        assertEquals(listOf("5"), failedTaskIds("one115", previous, retry, listOf(noUrl.copy(progress = DownloadState.FAILED))))
        val bound = JsonObject(row + ("taskId" to JsonPrimitive("5")))
        assertEquals(noUrl, matchDownload(bound, item, listOf(noUrl)))
        for (other in listOf(target.copy(taskId = "4"), target.copy(sourceHash = "b".repeat(32)), target.copy(ed2kSize = 1))) {
            assertNull(matchDownload(bound, item, listOf(done.copy(target115 = other))))
        }
    }
}
