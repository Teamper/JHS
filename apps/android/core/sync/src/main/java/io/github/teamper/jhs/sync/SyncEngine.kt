package io.github.teamper.jhs.sync

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.diagnostics.SyncStage
import io.github.teamper.jhs.model.*
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.*

internal const val STATE = "jhs_native_webdav_sync_v1"
private const val LEGACY = "jhs_webdav_sync_state_v1"

internal interface SyncStore {
    suspend fun <T> atomic(action: suspend () -> T): T
    suspend fun load(key: String): ByteArray?
    suspend fun save(state: ByteArray)
    suspend fun confirm(name: String, confirmed: JsonObject)
    suspend fun data(): JsonObject
    suspend fun undoIds(): List<String>
    suspend fun apply(domains: Map<String, JsonElement>)
}

internal class RoomSyncStore(private val store: LibraryStore) : SyncStore {
    override suspend fun <T> atomic(action: suspend () -> T) = store.atomic { action() }
    override suspend fun load(key: String) = store.domainBytes(key)
    override suspend fun save(state: ByteArray) = store.storeBytes(STATE, state)
    override suspend fun confirm(name: String, confirmed: JsonObject) = store.confirmUpload(STATE, name, confirmed)
    override suspend fun data() = store.syncData()
    override suspend fun undoIds() = store.operations().filterNot { it.undone }.map { it.id }
    override suspend fun apply(domains: Map<String, JsonElement>) = store.apply(domains)
}

internal class SyncEngine(private val store: SyncStore, private val storage: SyncFiles, private val trace: SyncTrace) {
    suspend fun sync(binding: String, client: DavClient): Int {
        trace.mark(SyncStage.LIST)
        client.ensureDirectory()
        trace.mark(SyncStage.PENDING)
        val recovered = recover(binding, client)
        trace.mark(SyncStage.LIST)
        val newest = client.files().groupBy { it.replicaId }.mapValues { (_, group) ->
            val head = group.maxBy { it.sequence }
            require(group.count { it.sequence == head.sequence } == 1) { "同一副本序号存在多份快照。" }
            head
        }
        val confirmed = recovered["confirmed"].objectValue()
        for ((id, value) in confirmed) {
            val prior = value.objectValue()
            val head = newest[id] ?: error("同步目录暂未列出已确认版本。")
            val priorSeq = requireNotNull(prior.number("seq"))
            require(head.sequence > priorSeq || head.sequence == priorSeq && head.name == prior.string("name")) {
                "同步目录暂未列出已确认版本。"
            }
        }
        val updates = newest.values.filter { it.name != confirmed[it.replicaId].objectValue().string("name") }
        val proofs = JsonObject(newest.mapValues { proof(it.value) })
        // Finish network IO before taking Room's writer lock. Only authenticated ciphertext is staged.
        val downloads = linkedMapOf<SyncFile, File>()
        val upload = try {
            for (file in updates) {
                val body = storage.temporary()
                downloads[file] = body
                body.outputStream().buffered().use { client.readVerifiedContent(file, output = it) }
            }
            store.atomic { commit(recovered, newest, proofs, downloads) }
        } finally { downloads.values.forEach { it.delete() } }
        storage.cleanup(upload?.body?.name)
        if (upload != null) publish(client, upload, proofs)
        return updates.size
    }

    private suspend fun recover(binding: String, client: DavClient): JsonObject {
        val saved = store.atomic {
            val native = store.load(STATE)?.let(::decodeState).objectValue()
            storage.cleanup(native["pending"].objectValue().string("file"))
            val legacy = if (native.isEmpty()) store.load(LEGACY)?.let(::decodeState) else null
            when {
                native.string("binding") == binding -> native
                legacy?.string("binding") == binding && legacy.bool("joined") -> legacy
                else -> buildJsonObject { put("binding", binding); put("replicaId", UUID.randomUUID().toString()) }
            }
        }
        val pending = saved["pending"] as? JsonObject ?: return saved
        val upload = storage.recover(pending, trace)
        if ("content" in pending) {
            // The file is durable before switching the reference. Until commit the embedded copy is authoritative.
            trace.mark(SyncStage.DB_COMMIT, upload.body.length())
            store.atomic { store.save(encodeState(JsonObject(saved + ("pending" to upload.metadata())))) }
        }
        val confirmed = publish(client, upload, saved["confirmed"].objectValue())
        return JsonObject(saved + mapOf("pending" to JsonNull, "confirmed" to confirmed))
    }

    private suspend fun publish(client: DavClient, upload: PendingUpload, prior: JsonObject): JsonObject {
        client.publish(upload)
        trace.mark(SyncStage.FINALIZE, upload.body.length())
        val file = upload.file
        val confirmed = JsonObject(prior + (file.replicaId to proof(file)))
        store.atomic { store.confirm(file.name, confirmed) }
        upload.body.delete()
        return confirmed
    }

    private fun proof(file: SyncFile) = buildJsonObject { put("seq", file.sequence); put("name", file.name) }

    private suspend fun commit(
        saved: JsonObject, newest: Map<String, SyncFile>, confirmed: JsonObject, downloads: Map<SyncFile, File>,
    ): PendingUpload? {
        trace.mark(SyncStage.MERGE)
        val data = store.data()
        PortableData.version(data)
        val replica = requireNotNull(saved.string("replicaId"))
        val old = saved["model"] as? JsonObject ?: SyncModel.empty()
        val (joined, changed) = merge(old, saved["shadow"].objectValue(), data, replica, downloads)
        val eligible = (store.undoIds() + saved["undoEligible"].arrayValue().mapNotNull { it.stringValue() }).toSet()
        val count = joined["records"].objectValue().size
        trace.mark(SyncStage.MATERIALIZE, records = count)
        val materialized = SyncModel.materialize(joined, data, eligible)
        val now = Instant.now()
        val layout = JsonObject(data["setting"].objectValue().filterKeys { it in SyncModel.layoutFields })
        val lastSeq = maxOf(saved.number("seq") ?: 0, newest[replica]?.sequence ?: 0)
        val plan = if (changed || old != joined || saved["layout"].objectValue() != layout || lastSeq == 0L) {
            require(lastSeq < SyncModel.maxClock)
            trace.mark(SyncStage.ENCRYPT, records = count)
            val fields = buildJsonObject {
                put("schema", 1); put("dataVersion", PortableData.VERSION)
                put("replicaId", replica); put("seq", lastSeq + 1)
                put("createdAt", SyncFile.timestamp(now)); put("state", joined)
                put("recovery", buildJsonObject { put("layout", layout) })
            }
            storage.encrypt(fields) { hash -> SyncFile.fromHash(replica, lastSeq + 1, now, hash) }
        } else null
        trace.mark(SyncStage.DB_COMMIT, plan?.body?.length(), count)
        val nextState = buildJsonObject {
            put("binding", saved.getValue("binding")); put("replicaId", replica)
            put("seq", plan?.file?.sequence ?: lastSeq); put("joined", true)
            put("model", joined); put("layout", layout)
            put("shadow", SyncModel.project(materialized, joined["frontiers"].objectValue()))
            put("confirmed", confirmed)
            put("undoEligible", JsonArray(eligible.map(::JsonPrimitive)))
            put("pending", plan?.metadata() ?: JsonNull)
        }
        if (PortableData.keys.any { data[it] != materialized[it] }) {
            store.apply(materialized + ("data_version" to JsonPrimitive(PortableData.VERSION)))
        }
        if (nextState != JsonObject(saved - "lastSuccessAt")) store.save(encodeState(nextState))
        return plan
    }

    private suspend fun merge(
        old: JsonObject, shadow: JsonObject, data: JsonObject, replica: String, downloads: Map<SyncFile, File>,
    ): SyncModel.Diff {
        // Preserve the original local-diff-first fold. All new local fields share one clock pair.
        // Its sentinel sorts above every admissible remote version. Resolve it exactly once, before
        // validation or serialization, after observing even the fields which lost a merge.
        val clock = mutableListOf(JsonPrimitive(SyncModel.maxClock), JsonPrimitive(replica))
        val updated = SyncModel.diff(old, shadow, SyncModel.project(data, old["frontiers"].objectValue()), JsonArray(clock))
        val merger = SyncModel.Merger(updated.model)
        var maximum = SyncModel.maxVersion(old)
        val context = currentCoroutineContext()
        for ((file, body) in downloads) {
            var count = 0
            val snapshot = decodeSnapshot(file, body, trace) { key, record ->
                if (count++ % 500 == 0) {
                    context.ensureActive()
                    if (count == 1) trace.mark(SyncStage.MERGE, body.length())
                }
                maximum = maxOf(maximum, SyncModel.recordVersion(record.objectValue()))
                check(maximum < SyncModel.maxClock) { "同步逻辑版本超出范围。" }
                merger.record(key, record)
            }
            merger.frontiers(snapshot["state"].objectValue()["frontiers"].objectValue())
            trace.mark(SyncStage.MERGE, body.length(), count)
            body.delete()
        }
        check(maximum < SyncModel.maxClock) { "同步逻辑版本超出范围。" }
        clock[0] = JsonPrimitive(maximum + 1)
        val joined = SyncModel.prune(merger.model(), Instant.now())
        SyncModel.validate(joined)
        return SyncModel.Diff(joined, updated.changed)
    }
}
