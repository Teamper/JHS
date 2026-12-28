package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.SyncModel
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SyncedHistoryTest {
    @Test fun desktopActivitySurvivesWebDavWithAllNumbersButNoUndoRightsOrPrivateVisits() {
        val numbers = listOf("ABC-701", "ABC-702", "ABC-703", "FC2-1234567", "JAVDB-A_B")
        val desktop = buildJsonObject {
            put("activity_log", buildJsonObject {
                put("entries", buildJsonArray {
                    add(buildJsonObject {
                        put("id", "desktop-batch")
                        put("type", "history-batch-state")
                        put("createdAt", "2026-12-08T01:02:03Z")
                        put("commitState", "committed")
                        put("changes", JsonArray(numbers.map { buildJsonObject {
                            put("carNum", it)
                            put("before", "private")
                        } }))
                    })
                })
            })
            put("offline_history", buildJsonArray {
                add(buildJsonObject {
                    put("id", "remote-attempt")
                    put("providerId", "115")
                    put("carNum", "abc_703")
                    put("status", "submitted")
                    put("createdAt", "2026-12-08T01:02:04Z")
                })
            })
            put("jhs_native_recent", buildJsonArray { add(buildJsonObject { put("title", "private") }) })
        }
        assertFalse(PortableData.export(desktop).containsKey("jhs_native_recent"))
        val projection = SyncModel.project(desktop)
        assertFalse(projection.toString().contains("private"))
        val version = buildJsonArray { add(1); add("1234abcd-2345-4789-89ab-0123456789ab") }
        val merged = SyncModel.diff(SyncModel.empty(), buildJsonObject {}, projection, version).model
        val restored = SyncModel.materialize(merged, buildJsonObject {})
        val history = libraryHistory(emptyList(), restored)
        assertEquals(numbers, history.operations.single().numbers)
        assertNull(history.operations.single().localId)
        assertEquals("ABC-703", history.offline.single().number)
        assertEquals(DownloadState.SUBMITTED, history.offline.single().state)
        assertNull(restored["jhs_native_recent"])
    }
}
