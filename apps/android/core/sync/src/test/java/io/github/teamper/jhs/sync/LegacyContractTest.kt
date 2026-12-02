package io.github.teamper.jhs.sync

import io.github.teamper.jhs.model.*
import java.time.Instant
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LegacyContractTest {
    @Test fun recognizesV28OriginStoreAndKeepsOriginalMetadata() {
        val captured = LegacyMigration.decode("""{"schema":1,"store":"JAV-JHS/appData","entries":[
            ["data_version",1],["car_list",[{"carNum":"abc_123","names":"Title","status":"hasWatch"}]],
            ["jhs_offline_receipt_v1:fixture","{}"],["jhs_webdav_sync_state_v1",{"seq":4}]]}""")
        assertEquals("{}", captured["jhs_offline_receipt_v1:fixture"].stringValue())
        assertEquals(4L, captured["jhs_webdav_sync_state_v1"].objectValue().number("seq"))
        val upgraded = PortableData.normalize(captured)
        assertEquals(4, PortableData.version(upgraded))
        val work = savedWork(upgraded["car_list"].arrayValue().single().objectValue())
        assertEquals("ABC-123", work.number)
        assertEquals(Status.WATCHED.bit, work.flags)
    }

    @Test fun retainsOfflineJavBusWorksAndActorKeysAcrossPortableNormalization() {
        val input = Json.parseToJsonElement("""{"data_version":4,"car_list":[
            {"carNum":"ABC-123","names":"旧记录","url":"https://www.javbus.com/ABC-123","status":"favorite"}],
            "favorite_actresses":[{"starId":"javbus:a1","name":"旧关注","url":"https://www.javbus.com/star/a1"}]}""").objectValue()
        val normalized = PortableData.normalize(input)
        val work = savedWork(normalized["car_list"].arrayValue().single().objectValue())
        assertEquals(Source.JAVBUS, work.source)
        assertEquals("https://www.javbus.com/ABC-123", work.url)
        assertEquals("javbus:a1", normalized["favorite_actresses"].arrayValue().single().objectValue().string("starId"))
        assertFalse(work.source.online)
    }

    @Test fun blocksDuplicateSnapshotKeysAndFutureVersions() {
        assertThrows(IllegalArgumentException::class.java) {
            LegacyMigration.decode("""{"schema":1,"store":"JAV-JHS/appData","entries":[["data_version",1],["data_version",2]]}""")
        }
        assertThrows(IllegalArgumentException::class.java) {
            PortableData.normalize(buildJsonObject { put("data_version", 5) })
        }
    }

    @Test fun webDavFileNameChecksWireTimeAndDigest() {
        val replica = "00000000-0000-4000-8000-000000000001"
        val file = SyncFile.create(replica, 29, Instant.parse("2026-11-28T10:20:30.408Z"), "sealed")
        assertEquals("2026-11-28T10:20:30.408Z", file.createdAt)
        assertEquals(29L, file.sequence)
        assertEquals(sha256("sealed"), file.hash)
        assertThrows(IllegalArgumentException::class.java) { SyncFile.parse(file.name.replace("sync_v1", "sync_v2")) }
    }
}
