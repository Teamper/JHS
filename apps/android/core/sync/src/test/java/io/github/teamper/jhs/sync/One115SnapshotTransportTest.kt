package io.github.teamper.jhs.sync

import io.github.teamper.jhs.model.*
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class One115SnapshotTransportTest {
    @get:Rule val temp = TemporaryFolder()
    private val golden = Json.parseToJsonElement(
        File(System.getProperty("jhs.repository"), "tests/fixtures/sync-v1-interop.json").readText()
    ).jsonObject
    private val files = golden.values.associate {
        SyncFile.parse(it.jsonObject.string("name")!!) to it.jsonObject.string("content")!!.encodeToByteArray()
    }.toMutableMap()
    private var switch = false
    private var lostAck = false
    private val access = object : One115FileAccess {
        override var generation = 1
        override suspend fun identity(generation: Int) = "binding"
        override suspend fun directory(session: One115Session) = "55"
        override suspend fun list(session: One115Session, folder: String) = files.map { (file, bytes) ->
            One115Entry(folder, file.hash, file.name, bytes.size, "sha", "pick")
        }
        override suspend fun read(session: One115Session, entry: One115Entry): ByteArray {
            if (switch) generation++
            return files.getValue(SyncFile.parse(entry.name))
        }
        override suspend fun upload(session: One115Session, folder: String, file: SyncFile, body: File): String {
            check(file !in files)
            files[file] = body.readBytes()
            if (lostAck) throw java.io.IOException("lost acknowledgement")
            return file.hash
        }
        override suspend fun delete(session: One115Session, entry: One115Entry) {
            files.remove(SyncFile.parse(entry.name))
        }
    }
    private val transport = One115SnapshotTransport(access, One115Session(1, "binding", access) {})

    @Test fun bothWritersAuthenticateAndMergeConcurrentFields() = runBlocking {
        transport.ensureDirectory()
        val models = transport.files().map { file ->
            val body = temp.newFile()
            body.outputStream().use { transport.readVerifiedContent(file, it) }
            val snapshot = decodeSnapshot(file, body, SyncTrace(null))
            assertEquals(4L, snapshot.number("dataVersion"))
            assertFalse(snapshot.toString().contains("excluded"))
            snapshot.getValue("state").jsonObject
        }
        val joined = SyncModel.join(models.first(), models.last())
        assertEquals(joined, SyncModel.join(models.last(), models.first()))
        val work = SyncModel.materialize(joined, buildJsonObject {})["car_list"].arrayValue().single().jsonObject
        assertEquals("Web", work.string("note"))
        assertEquals("Android", work.string("title"))
    }

    @Test fun changedAccountOrCorruptHashNeverDeliversContent() = runBlocking {
        transport.ensureDirectory()
        val file = transport.files().first()
        val out = ByteArrayOutputStream()
        files.getValue(file)[0] = 0
        assertTrue(runCatching { transport.readVerifiedContent(file, out) }.exceptionOrNull() is RestoreChangedException)
        switch = true
        assertTrue(runCatching { transport.readVerifiedContent(file, out) }.exceptionOrNull() is One115AccountChanged)
        assertEquals(0, out.size())
        assertTrue(runCatching { SyncFile.parse(file.name.replace("sync_v1", "sync_v2")) }.isFailure)
    }

    @Test fun firstJoinAndLostAcknowledgementRecoverWithoutTouchingWebDav() = runBlocking {
        val before = buildJsonObject { put("data_version", 4) }
        val restorePoints = mutableListOf<JsonObject>()
        var data = before
        var saved: ByteArray? = null
        val store = object : SyncStore {
            override val stateKey = "one115-fixture"
            override suspend fun <T> atomic(action: suspend () -> T) = action()
            override suspend fun beforeJoin(data: JsonObject) { restorePoints.add(data) }
            override suspend fun load(key: String): ByteArray? {
                assertEquals(stateKey, key)
                return saved
            }
            override suspend fun save(state: ByteArray) { saved = state }
            override suspend fun confirm(name: String, confirmed: JsonObject) {
                val state = decodeState(saved!!)
                assertEquals(name, state["pending"].objectValue().string("name"))
                save(encodeState(JsonObject(state + mapOf("pending" to JsonNull, "confirmed" to confirmed))))
            }
            override suspend fun data() = data
            override suspend fun undoIds() = emptyList<String>()
            override suspend fun apply(domains: Map<String, JsonElement>) {
                assertEquals(listOf(before), restorePoints)
                data = JsonObject(domains)
            }
        }
        suspend fun sync() = SyncEngine(store, SyncFiles(temp.root), SyncTrace(null)).sync("binding", transport)
        lostAck = true
        assertTrue(runCatching { sync() }.exceptionOrNull() is java.io.IOException)
        val pending = decodeState(saved!!)["pending"].objectValue()
        val uploaded = files.getValue(SyncFile.parse(pending.string("name")!!))
        assertArrayEquals(uploaded, temp.root.resolve(pending.string("file")!!).readBytes())
        assertEquals("Web", data["car_list"].arrayValue().single().jsonObject.string("note"))
        lostAck = false
        sync()
        assertEquals(3, files.size)
        assertEquals(JsonNull, decodeState(saved!!)["pending"])
        assertEquals(listOf(before), restorePoints)
    }

    @Test fun retentionPreservesHeadsAndNeverDeletesUnrelatedFiles() = runBlocking {
        transport.ensureDirectory()
        val own = transport.files().first()
        val other = files.keys.last()
        val now = Instant.parse("2026-11-01T00:00:00Z")
        val history = (2L..5L).map { n ->
            val file = SyncFile.create(own.replicaId, n, now, "body$n")
            val upload = PendingUpload(file, temp.newFile().apply { writeText("body$n") })
            transport.publish(upload)
            transport.publish(upload)
            file
        }
        val policy = buildJsonObject { put("webDavSyncKeepCount", 3); put("webDavSyncHistoryDays", 0) }
        val obsolete = obsoleteSnapshots(history + own, policy, now)
        transport.bindReplica(own.replicaId, (history + own).map { it.name }.toSet())
        transport.prune(obsolete)
        assertEquals(setOf(other) + history.takeLast(3), files.keys)
        assertTrue(runCatching { transport.prune(listOf(other)) }.isFailure)
        assertTrue(other in files)
    }
}
