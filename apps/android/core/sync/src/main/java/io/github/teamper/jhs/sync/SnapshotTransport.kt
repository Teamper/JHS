package io.github.teamper.jhs.sync

import java.io.OutputStream

/** One account and one immutable snapshot directory for the duration of a round. */
internal interface SnapshotTransport {
    val maxBytes: Long get() = Long.MAX_VALUE
    fun bindReplica(replica: String, owned: Set<String>) {}
    suspend fun ensureDirectory()
    suspend fun files(): List<SyncFile>
    suspend fun readVerifiedContent(file: SyncFile, output: OutputStream? = null)
    suspend fun publish(upload: PendingUpload)
    suspend fun prune(files: List<SyncFile>) {}
    suspend fun verifyAccount() {}
    fun assertActive() {}
}
