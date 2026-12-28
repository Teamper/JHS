package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.model.DownloadState
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class LibraryHistoryTest {
    private val fixture = Json.parseToJsonElement(requireNotNull(javaClass.getResource("/library-history.json")).readText()).jsonObject

    @Test fun importedOperationsAreReadOnlyAndCannotDisguiseALocalUndo() {
        val local = OperationRow("local", "加入片库", "2026-12-01T00:00:00Z", """[{"carNum":"ABC-101"},{"carNum":"ABC-102"}]""")
        val rows = libraryHistory(listOf(local), fixture).operations
        assertEquals(3, rows.size)
        assertEquals(listOf("ABC-101", "ABC-102"), rows.single { it.localId == "local" }.numbers)
        assertEquals("加入片库", rows.first().label)
        val reverted = rows.single { it.undone }
        assertNull(reverted.localId)
        assertEquals("ABC-105", reverted.numbers.single())
        assertEquals(Instant.parse("2026-12-02T00:00:00Z").toEpochMilli(), reverted.at)
        assertNull(rows.single { it.pending }.localId)
    }

    @Test fun desktopUnknownAndLegacyTimeoutRemainUnverifiedAndNoRawResourceIsDisplayed() {
        val offline = libraryHistory(emptyList(), fixture).offline
        assertEquals(listOf(DownloadState.PENDING, DownloadState.PENDING, DownloadState.FAILED,
            DownloadState.SUBMITTED, DownloadState.PENDING), offline.map { it.state })
        assertEquals(listOf("one115", "pan123", "one115", "pan123", null), offline.map { it.site })
        assertEquals("magnet", offline.first().type)
        assertEquals("ed2k", offline[2].type)
        assertNull(offline.last().number)
        assertFalse(offline.toString().contains("private"))
    }
}
