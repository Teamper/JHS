package io.github.teamper.jhs.sync

import io.github.teamper.jhs.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class RestorePreviewTest {
    private val fixture = Json.parseToJsonElement(requireNotNull(javaClass.getResource("/restore-preview.json")).readText()).jsonObject
    private val current = fixture.getValue("local").jsonObject
    private val incoming = fixture.getValue("incoming").jsonObject

    @Test fun countsNormalizedRowsAndMapsAgainstTheExactWriteSet() {
        val plan = RestorePlan(current, incoming)
        assertEquals(mapOf(
            "car_list" to RecordCounts(1, 1, 1, 1),
            "setting" to RecordCounts(1, 1, 1, 2),
            "personal_ratings" to RecordCounts(retained = 1),
            "favorite_actresses" to RecordCounts(updated = 1),
            "activity_log" to RecordCounts(1, 0, 1, 1),
            "offline_history" to RecordCounts(0, 1, 0, 1),
            "filter_keyword_title" to RecordCounts(1, 0, 2, 1),
            "filter_keyword_review" to RecordCounts(retained = 1),
        ), plan.counts)
        assertEquals("device", plan.updates["setting"].objectValue().string("webDavUsername"))
        assertFalse("webDavUrl" in plan.updates["setting"].objectValue())
        assertFalse("personal_ratings" in plan.updates || "ignored" in plan.updates || "snapshots" in plan.updates)
        assertEquals(incoming["car_list"], plan.updates["car_list"])
        assertEquals(RecordCounts(4, 4, 7, 6), plan.counts.values.fold(RecordCounts(), RecordCounts::plus))
    }

    @Test fun encryptedAndPlainBackupsApplyTheSameEmptyDomainRules() {
        val (source, sealed) = decodeBackup(requireNotNull(fixture.string("encrypted")))
        val (plainSource, plain) = decodeBackup("\uFEFF  " + sealed.toString())
        assertEquals(RestoreSource.ENCRYPTED_FILE, source)
        assertEquals(RestoreSource.FILE, plainSource)
        val encrypted = RestorePlan(current, sealed)
        assertEquals(encrypted.updates, RestorePlan(current, plain).updates)
        assertEquals(RecordCounts(removed = 3), encrypted.counts["car_list"])
        assertEquals(RecordCounts(retained = 2), encrypted.counts["offline_history"])
        assertTrue(runCatching { decodeBackup(requireNotNull(fixture.string("encrypted")).dropLast(4)) }.isFailure)
    }

    @Test fun migrationRunsBeforeComparisonAndRefusesUnknownVersions() {
        val legacy = Json.parseToJsonElement("""{"car_list":[{"carNum":"abc101"},{"carNum":"ABC-101"}],
            "title_filter_keyword":null}""").jsonObject
        val plan = RestorePlan(current, legacy)
        assertEquals(1, plan.updates["car_list"].arrayValue().size)
        assertEquals(RecordCounts(updated = 1, removed = 2), plan.counts["car_list"])
        assertEquals(RecordCounts(removed = 3), plan.counts["filter_keyword_title"])
        val future = JsonObject(incoming + ("data_version" to JsonPrimitive(5)))
        assertThrows(IllegalArgumentException::class.java) { RestorePlan(current, future) }
        assertThrows(IllegalArgumentException::class.java) { RestorePlan(future, incoming) }
        assertThrows(IllegalArgumentException::class.java) { plan.checkCurrent(future) }
    }

    @Test fun materializesWebDavLayoutOnlyWhenSelectedAndPreservesDeviceSettings() {
        val snapshot = buildJsonObject {
            put("state", SyncModel.empty())
            put("recovery", buildJsonObject { put("layout", buildJsonObject {
                put("containerColumns", 5); put("webDavUsername", "remote")
            }) })
        }
        for (include in listOf(true, false)) {
            val plan = RestorePlan(current, restoreInput(snapshot, current, include))
            val setting = plan.updates["setting"].objectValue()
            assertEquals(if (include) 5L else 3L, setting.number("containerColumns"))
            assertEquals("device", setting.string("webDavUsername"))
            assertEquals(if (include) RecordCounts(0, 1, 1, 2) else RecordCounts(0, 0, 2, 2), plan.counts["setting"])
            assertEquals(RecordCounts(removed = 1), plan.counts["personal_ratings"])
        }
    }

    @Test fun rejectsSameCountEditsAndReplacedRecoveryPointsWithoutInvalidatingOnUnrelatedVisits() {
        val plan = RestorePlan(current, incoming)
        plan.checkCurrent(JsonObject(current + ("jhs_native_recent" to JsonArray(emptyList()))))
        for (key in listOf("car_list", "setting", "filter_keyword_review", "snapshots")) {
            val changed = JsonObject(current + (key to (incoming[key] ?: JsonNull)))
            assertThrows(RestoreChangedException::class.java) { plan.checkCurrent(changed) }
        }
    }

    @Test fun cancellationConfirmationAndFailureConsumeThePreparedWriteOnce() {
        var writes = 0
        fun preview() = RestorePreview(RestoreSource.SNAPSHOT, emptyMap(), null) { ++writes }
        val cancelled = preview()
        cancelled.cancel()
        assertThrows(RestoreChangedException::class.java) { runBlocking { cancelled.confirm() } }
        assertEquals(0, writes)
        val accepted = preview()
        assertEquals(1, runBlocking { accepted.confirm() })
        assertThrows(RestoreChangedException::class.java) { runBlocking { accepted.confirm() } }
        val failed = RestorePreview(RestoreSource.WEBDAV, emptyMap(), true) { error("source missing") }
        assertThrows(IllegalStateException::class.java) { runBlocking { failed.confirm() } }
        assertThrows(RestoreChangedException::class.java) { runBlocking { failed.confirm() } }
        assertEquals(1, writes)
    }
}
