package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.One115AccountChanged
import io.github.teamper.jhs.sync.One115SyncService
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

data class One115SyncStatus(
    val enabled: Boolean = false, val running: Boolean = false, val lastSuccessAt: Long = 0, val message: String = "",
)

class One115SyncRepository(
    private val store: LibraryStore, private val service: One115SyncService, private val schedule: (Boolean) -> Unit,
) {
    private val config = "jhs_native_one115_config_v1"
    private val revision = AtomicLong()
    private val lock = Mutex()
    private val busy = MutableStateFlow(false)
    @Volatile private var operation: Job? = null

    val status: Flow<One115SyncStatus> = combine(store.observeDomain(config), busy) { value, running ->
        val saved = value.objectValue()
        One115SyncStatus(saved.bool("enabled"), running, saved.number("lastSuccessAt") ?: 0L, saved.string("message").orEmpty())
    }.distinctUntilChanged()

    private suspend fun binding() = store.domain(config).objectValue().let { if (it.bool("enabled")) it.string("binding") else null }

    private suspend fun save(version: Long, account: String?, message: String, success: Boolean = false) {
        store.atomic {
            if (version != revision.get()) return@atomic
            val previous = domain(config).objectValue()
            store(config, buildJsonObject {
                put("enabled", account != null)
                put("binding", account.orEmpty())
                put("message", message)
                if (success) put("lastSuccessAt", System.currentTimeMillis())
                else if (account != null && previous.string("binding") == account)
                    put("lastSuccessAt", previous.number("lastSuccessAt") ?: 0L)
            })
        }
    }

    suspend fun enable() {
        val version = revision.incrementAndGet()
        operation?.cancel()
        val account = service.account()
        lock.withLock {
            if (version != revision.get()) return
            save(version, account, "等待首次同步")
            schedule(true)
        }
        syncNow()
    }

    suspend fun disable() = stop("已关闭，云端快照仍保留。")
    suspend fun onAccountChanged() = stop("115 会话已变化，请登录后重新开启同步。")

    private suspend fun stop(message: String) {
        val version = revision.incrementAndGet()
        operation?.cancel()
        withContext(NonCancellable) {
            lock.withLock {
                if (version == revision.get()) {
                    save(version, null, message)
                    schedule(false)
                }
            }
        }
    }

    suspend fun hasPendingChanges(): Boolean = binding()?.let { service.hasPendingChanges(it) } ?: false
    suspend fun syncNow() = runAutomatic(false)

    suspend fun runAutomatic(pendingOnly: Boolean = false): AutoSyncResult {
        val version = revision.get()
        return lock.withLock {
            val account = binding() ?: return@withLock AutoSyncResult.SUCCESS
            if (version != revision.get() || pendingOnly && !service.hasPendingChanges(account))
                return@withLock AutoSyncResult.SUCCESS
            val generation = service.sessionGeneration
            busy.value = true
            try {
                val count = coroutineScope {
                    operation = coroutineContext.job
                    service.syncNow(account) {
                        if (version != revision.get()) throw CancellationException("115 同步已停止")
                    }
                }
                save(version, account, "同步完成，合入 $count 个远端快照", true)
                AutoSyncResult.SUCCESS
            } catch (cancel: CancellationException) {
                // JhsHttp cancels pending session calls when login/logout starts.
                if (version == revision.get() && generation != service.sessionGeneration) withContext(NonCancellable) {
                    save(version, null, "115 会话已变化，请登录后重新开启同步。")
                    schedule(false)
                }
                throw cancel
            } catch (_: One115AccountChanged) {
                save(version, null, "115 账号已变化，请登录后重新开启同步。")
                schedule(false)
                AutoSyncResult.FAILED
            } catch (_: IOException) {
                save(version, account, "115 连接失败，将自动重试。")
                AutoSyncResult.RETRY
            } catch (_: Exception) {
                save(version, account, "同步未完成，请核对 115 同步目录和快照。")
                AutoSyncResult.FAILED
            } finally {
                operation = null
                busy.value = false
            }
        }
    }
}
