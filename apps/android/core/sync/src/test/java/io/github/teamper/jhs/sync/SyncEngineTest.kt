package io.github.teamper.jhs.sync

import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.diagnostics.SyncStage
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.ResponseBody.Companion.asResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.buffer
import okio.sink
import okio.source
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SyncEngineTest {
    @get:Rule val temp = TemporaryFolder()
    private val profile = WebDavProfile.from("https://fixture.invalid/dav", "fixture-user", "fixture-password")
    private val local get() = temp.root.resolve("local")
    private val remote get() = temp.root.resolve("remote").also { it.mkdirs() }
    private val logger = DiagnosticsLogger()
    private var corrupt = false
    private var puts = 0
    private val methods = mutableListOf<String>()
    private val transport = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val target = remote.resolve(request.url.pathSegments.last())
        methods.add(request.method)
        var body = "".toResponseBody()
        val status = when (request.method) {
            "PROPFIND" -> {
                val items = remote.listFiles()!!.joinToString("") {
                    """<d:response><d:href>${it.name}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop>
                        <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"""
                }
                body = """<d:multistatus xmlns:d="DAV:">$items</d:multistatus>""".toResponseBody()
                207
            }
            "HEAD" -> if (target.isFile) 200 else 404
            "PUT" -> {
                check(request.header("If-None-Match") == "*" && !target.exists())
                target.sink().buffer().use { request.body!!.writeTo(it) }
                puts++
                201
            }
            "GET" -> {
                body = if (corrupt) "tampered".toResponseBody()
                    else target.source().buffer().asResponseBody(null, target.length())
                200
            }
            else -> 405
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).body(body).message("fixture").build()
    }.build()

    private inner class Store : SyncStore {
        private val db get() = temp.root.resolve("state")
        var library = buildJsonObject {}
        override suspend fun <T> atomic(action: suspend () -> T) = action()
        override suspend fun load(key: String) = if (key == STATE && db.exists()) db.readBytes() else null
        override suspend fun save(state: ByteArray) = db.writeBytes(state)
        fun saved() = decodeState(db.readBytes())
        override suspend fun confirm(name: String, confirmed: JsonObject) {
            val current = saved()
            check(current["pending"].objectValue().string("name") == name)
            save(encodeState(JsonObject(current + mapOf("pending" to JsonNull, "confirmed" to confirmed))))
        }
        override suspend fun data() = library
        override suspend fun undoIds() = emptyList<String>()
        override suspend fun apply(domains: Map<String, JsonElement>) { library = JsonObject(domains) }
    }
    private val store = Store()

    private suspend fun sync(): Int {
        // Recreate the service and file manager each time, as after process death.
        val trace = SyncTrace(logger)
        return SyncEngine(store, SyncFiles(local), trace).sync(profile.binding, DavClient(profile, JhsHttp(transport), trace))
    }

    @Test fun badReadBackPreservesPendingUntilRestartAndConfirmedListing() = runBlocking {
        corrupt = true
        assertTrue(runCatching { sync() }.exceptionOrNull() is RestoreChangedException)
        val pending = store.saved()["pending"].objectValue()
        assertFalse("content" in pending)
        val file = local.resolve(pending.string("file")!!)
        assertEquals(pending.string("sha256"), file.digest())
        assertEquals(listOf("HEAD", "PUT", "GET"), methods.takeLast(3))
        local.resolve("dav-orphan.tmp").writeText("unfinished")
        corrupt = false
        assertEquals(0, sync())
        assertEquals(1, puts)
        assertEquals(JsonNull, store.saved()["pending"])
        assertTrue(local.listFiles()!!.isEmpty())
        assertTrue(methods.takeLast(4).containsAll(listOf("HEAD", "GET", "PROPFIND")))
    }

    @Test fun embeddedPendingMigratesBeforeRetryAndRejectsFutureOrDamagedFiles() = runBlocking {
        corrupt = true
        assertTrue(runCatching { sync() }.exceptionOrNull() is RestoreChangedException)
        val saved = store.saved()
        val pending = saved["pending"].objectValue()
        val original = local.listFiles()!!.single()
        val embedded = buildJsonObject { put("name", pending.string("name")); put("content", original.readText()) }
        store.save(encodeState(JsonObject(saved + ("pending" to embedded))))
        original.delete()
        assertTrue(runCatching { sync() }.exceptionOrNull() is RestoreChangedException)
        assertEquals(pending, store.saved()["pending"])
        val future = JsonObject(pending + ("dataVersion" to JsonPrimitive(PortableData.VERSION + 1)))
        store.save(encodeState(JsonObject(saved + ("pending" to future))))
        assertTrue(runCatching { sync() }.exceptionOrNull() is IllegalArgumentException)
        store.save(encodeState(saved))
        original.appendText("altered")
        assertTrue(runCatching { sync() }.exceptionOrNull() is IllegalArgumentException)
        assertEquals(pending, store.saved()["pending"])
        remote.listFiles()!!.single().copyTo(original, overwrite = true)
        corrupt = false
        sync()
        assertFalse(original.exists())
        assertEquals(1, puts)
    }

    private fun replica(clock: Long, count: Int, author: String = UUID.randomUUID().toString(), label: String = "remote-$clock"): File {
        val id = UUID.randomUUID().toString()
        val instant = Instant.parse("2026-12-01T00:00:00Z")
        val tmp = temp.newFile()
        val version = """[$clock,"$author"]"""
        val note = "x".repeat(355)
        PortableCrypto.encryptTo(tmp.outputStream()) { output ->
            output.bufferedWriter().use { writer ->
                writer.write("""{"schema":1,"dataVersion":4,"replicaId":"$id","seq":1,"createdAt":"${SyncFile.timestamp(instant)}","state":{"frontiers":{},"records":{""")
                for (index in 1..count) {
                    val number = "ABC-${100000 + index}"
                    if (index > 1) writer.write(",")
                    writer.write(""""car_list/$number":{"birth":$version,"generation":null,"death":null,"fields":{""")
                    writer.write(""""f:carNum":{"v":$version,"value":"$number"},"f:title":{"v":$version,"value":"$label"},""")
                    writer.write(""""f:note":{"v":$version,"value":"$note"},"flag:favorite":{"v":$version,"value":true},""")
                    writer.write(""""f:names":{"v":$version,"value":"作品 $number"},"f:publishTime":{"v":$version,"value":"2026-12-01"},""")
                    writer.write(""""f:coverUrl":{"v":$version,"value":"https://fixture.invalid/$number.jpg"},"f:updateDate":{"v":$version,"value":"2026-12-02"}}}""")
                }
                writer.write("}}}")
            }
        }
        val file = SyncFile.fromHash(id, 1, instant, tmp.digest())
        return remote.resolve(file.name).also { check(tmp.renameTo(it)) }
    }

    @Test fun conflictingEqualVersionsAbortBeforeLocalCommit() = runBlocking {
        val author = UUID.randomUUID().toString()
        replica(8, 1, author, "a")
        replica(8, 1, author, "b")
        assertTrue(runCatching { sync() }.exceptionOrNull() is IllegalArgumentException)
        assertNull(store.load(STATE))
        assertTrue(store.library.isEmpty())
        assertEquals(0, puts)
    }

    @Test fun thirtyThousandRecordsDecryptAndParseUnder256MiB() {
        val body = replica(3, 30_000)
        val snapshot = decodeSnapshot(SyncFile.parse(body.name), body, SyncTrace(logger))
        val model = snapshot.getValue("state").jsonObject
        assertEquals(30_000, model.getValue("records").jsonObject.size)
        assertEquals(3L, SyncModel.maxVersion(model))
        println("heap=${Runtime.getRuntime().maxMemory()} records=30000 ciphertext=${body.length()} plaintext=${logger.entries.value.last().progress?.bytes}")
    }

    @Test fun twoLargeReplicasAndLocalDiffFit256MiB() = runBlocking {
        val heap = Runtime.getRuntime().maxMemory()
        assertTrue(heap <= 256L * 1024 * 1024)
        val count = 20_000
        val first = replica(7, count)
        val second = replica(12, count)
        assertTrue("ciphertext bytes = ${first.length()}", first.length() >= 21L * 1024 * 1024 * 4 / 3)
        store.library = Json.parseToJsonElement("""{"car_list":[{"carNum":"ABC-100001","title":"local"}]}""").jsonObject
        assertEquals(2, sync())
        assertEquals(count, store.library["car_list"].arrayValue().size)
        assertEquals("local", store.library["car_list"].arrayValue().first().objectValue().string("title"))
        assertEquals("remote-12", store.library["car_list"].arrayValue().last().objectValue().string("title"))
        assertEquals(1, puts)
        assertTrue(local.listFiles()!!.isEmpty())
        assertEquals(13L, SyncModel.maxVersion(store.saved()["model"].objectValue()))
        val stages = logger.entries.value.mapNotNull { it.progress }
        assertEquals(2, stages.count { it.stage == SyncStage.DECRYPT })
        assertTrue(stages.map { it.stage }.containsAll(SyncStage.entries))
        println("heap=$heap records=$count ciphertext=${first.length()},${second.length()} plaintext=${stages.filter { it.stage == SyncStage.PARSE }.map { it.bytes }}")
        assertEquals(0, sync())
        assertEquals(1, puts)
        val rows = store.library["car_list"].arrayValue().toMutableList()
        rows[0] = JsonObject(rows[0].objectValue() + ("title" to JsonPrimitive("edited")))
        store.library = JsonObject(store.library + ("car_list" to JsonArray(rows)))
        assertEquals(0, sync())
        assertEquals(2, puts)
    }
}
