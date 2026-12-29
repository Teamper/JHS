package io.github.teamper.jhs.sync

import io.github.teamper.jhs.model.number
import java.io.File
import java.io.OutputStream
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonObject

const val ONE115_SNAPSHOT_LIMIT = 10 * 1024 * 1024
class One115AccountChanged : IllegalStateException("115 账号已变化，请登录后重新开启同步。")

/** Implemented in core:cloud, which depends on core:sync. Session material stays in JhsHttp. */
interface One115FileAccess {
    val generation: Int
    suspend fun identity(generation: Int): String
    suspend fun directory(session: One115Session): String
    suspend fun list(session: One115Session, folder: String): List<One115Entry>
    suspend fun read(session: One115Session, entry: One115Entry): ByteArray
    suspend fun upload(session: One115Session, folder: String, file: SyncFile, body: File): String?
    suspend fun delete(session: One115Session, entry: One115Entry)
}

data class One115Entry(val folder: String, val id: String, val name: String, val size: Int, val sha1: String, val pickCode: String)
class One115Session(
    val generation: Int, val binding: String, private val access: One115FileAccess, private val guard: () -> Unit,
) {
    fun assertActive() {
        guard()
        if (access.generation != generation) throw One115AccountChanged()
    }

    suspend fun verify() {
        assertActive()
        if (access.identity(generation) != binding) throw One115AccountChanged()
        assertActive()
    }
}

internal class One115SnapshotTransport(
    private val access: One115FileAccess, private val session: One115Session,
) : SnapshotTransport {
    override val maxBytes = ONE115_SNAPSHOT_LIMIT.toLong()
    private lateinit var folder: String
    private lateinit var replica: String
    private var owned = emptySet<String>()

    override fun bindReplica(replica: String, owned: Set<String>) {
        this.replica = replica
        this.owned = owned
    }

    private var entries = emptyMap<String, One115Entry>()
    override fun assertActive() = session.assertActive()
    override suspend fun verifyAccount() = session.verify()

    override suspend fun ensureDirectory() {
        session.verify()
        folder = access.directory(session)
        session.verify()
    }

    override suspend fun files(): List<SyncFile> {
        assertActive()
        val rows = access.list(session, folder)
        assertActive()
        require(rows.all { it.folder == folder } && rows.distinctBy { it.id }.size == rows.size)
        val index = rows.associateBy { it.name }
        require(index.size == rows.size) { "115 同步目录有重名快照。" }
        val files = rows.map { SyncFile.parse(it.name) }
        entries = index
        return files
    }

    override suspend fun readVerifiedContent(file: SyncFile, output: OutputStream?) {
        val row = entries.getValue(file.name)
        require(row.size in 1..ONE115_SNAPSHOT_LIMIT && SyncFile.parse(row.name) == file)
        assertActive()
        val bytes = access.read(session, row)
        assertActive()
        if (bytes.size != row.size || sha256(bytes) != file.hash) throw RestoreChangedException()
        output?.write(bytes)
    }

    override suspend fun publish(upload: PendingUpload) {
        val (file, body) = upload
        require(body.length() in 1..ONE115_SNAPSHOT_LIMIT.toLong() && body.digest() == file.hash)
        val own = files().filter { it.replicaId == file.replicaId }
        require(own.none { it.sequence >= file.sequence && it != file }) { "115 同步快照序号冲突。" }
        if (file.name !in entries) {
            session.verify()
            val id = access.upload(session, folder, file, body)
            files()
            val row = entries.getValue(file.name)
            require(id == null || row.id == id)
        }
        readVerifiedContent(file)
        session.verify()
    }

    override suspend fun prune(files: List<SyncFile>) {
        require(files.all { it.replicaId == replica && it.name in owned && SyncFile.parse(it.name) == it })
        for (file in files) {
            val before = entries[file.name] ?: continue
            readVerifiedContent(file)
            val latest = files()
            require(entries[file.name] == before && latest.count {
                it.replicaId == file.replicaId && it.sequence > file.sequence
            } >= 3)
            session.verify()
            access.delete(session, before)
            check(files().none { it.name == file.name }) { "115 历史快照删除待确认。" }
        }
    }
}

internal fun obsoleteSnapshots(own: List<SyncFile>, settings: JsonObject, now: Instant): List<SyncFile> {
    if (own.isEmpty()) return emptyList()
    if (own.any { it.replicaId != own.first().replicaId }) return emptyList()
    val count = settings.number("webDavSyncKeepCount") ?: 10L
    val days = settings.number("webDavSyncHistoryDays") ?: 30L
    if (count !in 3..1_000_000 || days !in 0..365) return emptyList()
    val sorted = own.sortedByDescending { it.sequence }
    if (sorted.any { Instant.parse(it.createdAt) > now.plusSeconds(300) } ||
        sorted.zipWithNext().any { (a, b) -> a.sequence == b.sequence || a.createdAt < b.createdAt }) return emptyList()
    val today = now.atZone(ZoneOffset.UTC).toLocalDate()
    val minimum = today.minusDays(days - 1).toString()
    val daily = sorted.filter { it.createdAt.take(10) in minimum..today.toString() }.distinctBy { it.createdAt.take(10) }
    return sorted.drop(count.toInt()) - daily.toSet()
}
