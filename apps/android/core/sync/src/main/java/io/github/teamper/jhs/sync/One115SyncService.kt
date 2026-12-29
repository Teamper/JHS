package io.github.teamper.jhs.sync

import io.github.teamper.jhs.database.LibraryStore
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class One115SyncService(
    private val store: LibraryStore, private val access: One115FileAccess, private val directory: File,
) {
    private val lock = Mutex()
    val sessionGeneration: Int get() = access.generation
    private fun key(binding: String) = "jhs_native_one115_sync_v1_$binding"

    suspend fun account(): String {
        val generation = access.generation
        val binding = access.identity(generation)
        if (access.generation != generation) throw One115AccountChanged()
        require(binding.matches(Regex("[a-f0-9]{64}")))
        return binding
    }

    suspend fun hasPendingChanges(binding: String) = withContext(Dispatchers.IO) {
        lock.withLock { store.hasPendingSnapshot(key(binding), binding) }
    }

    suspend fun syncNow(binding: String, guard: () -> Unit) = withContext(Dispatchers.IO) {
        require(binding.matches(Regex("[a-f0-9]{64}")))
        lock.withLock {
            val session = One115Session(access.generation, binding, access, guard)
            val transport = One115SnapshotTransport(access, session)
            val storage = SyncFiles(directory.resolve(binding))
            SyncEngine(RoomSyncStore(store, key(binding)), storage, SyncTrace(null)).sync(binding, transport)
        }
    }
}
