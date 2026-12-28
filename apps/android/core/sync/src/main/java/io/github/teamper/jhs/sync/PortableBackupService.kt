package io.github.teamper.jhs.sync

import android.content.Context
import android.content.Intent
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.device.BackupExportActivity
import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.model.*
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

class PortableBackupService(private val store: LibraryStore) {
    suspend fun export(encrypted: Boolean): String = withContext(Dispatchers.IO) {
        val data = store.atomic {
            val current = JsonObject(data())
            PortableData.version(current)
            PortableData.export(current)
        }
        require(data.size > 1) { "没有可导出的数据。" }
        if (encrypted) PortableCrypto.encrypt(data.toString()) else data.toString()
    }

    fun prepareExport(context: Context, data: String): Intent {
        val name = "jhs-${UUID.randomUUID()}.json"
        context.cacheDir.resolve(name).writeText(data)
        return Intent(context, BackupExportActivity::class.java)
            .putExtra(BackupExportActivity.CACHE_NAME, name)
            .putExtra(BackupExportActivity.TITLE, "JHS-${java.time.LocalDate.now()}.json")
    }

    suspend fun import(text: String) = previewImport(text).confirm()

    suspend fun previewImport(text: String, verify: suspend () -> Unit = {}): RestorePreview = withContext(Dispatchers.IO) {
        val (source, input) = decodeBackup(text)
        prepare(source, verify = verify) { input }
    }

    suspend fun previewSnapshot(id: String): RestorePreview = prepare(RestoreSource.SNAPSHOT) { current ->
        current["snapshots"].arrayValue().singleOrNull { it.objectValue().string("id") == id }
            .objectValue()["data"] as? JsonObject ?: error("找不到恢复点。")
    }

    internal suspend fun prepare(
        source: RestoreSource, includeLayout: Boolean? = null, verify: suspend () -> Unit = {},
        input: (JsonObject) -> JsonObject,
    ): RestorePreview = withContext(Dispatchers.IO) {
        val local = store.atomic { JsonObject(data()) }
        PortableData.version(local)
        val plan = RestorePlan(local, input(local))
        val origin = if (source == RestoreSource.FILE || source == RestoreSource.ENCRYPTED_FILE) "auto-import" else "auto-restore"
        RestorePreview(source, plan.counts, includeLayout) {
            withContext(Dispatchers.IO) {
                // No file/network IO under Room's writer lock. A concurrent local edit during
                // revalidation will be caught by the final check in the same transaction as apply.
                verify()
                currentCoroutineContext().ensureActive()
                store.atomic {
                    val current = JsonObject(data())
                    plan.checkCurrent(current)
                    currentCoroutineContext().ensureActive()
                    createRecoveryPoint(current, origin)
                    apply(plan.updates)
                    plan.updates["car_list"].arrayValue().size
                }
            }
        }
    }

    suspend fun snapshots(): List<JsonObject> =
        store.domain("snapshots").arrayValue().map { it.objectValue() }.asReversed()

    suspend fun snapshot() = store.atomic {
        val current = JsonObject(data())
        PortableData.version(current)
        createRecoveryPoint(current, "manual")
    }

    private suspend fun LibraryStore.createRecoveryPoint(current: Map<String, JsonElement>, source: String) {
        val data = PortableData.export(current)
        if (data.size <= 1) {
            check(source != "manual") { "没有可导出的数据。" }
            return
        }
        val previous = current["snapshots"].arrayValue()
        val point = buildJsonObject {
            put("id", UUID.randomUUID().toString()); put("source", source)
            put("name", when (source) { "manual" -> "手动恢复点"; "auto-restore" -> "恢复前"; else -> "导入前" })
            put("kind", "snapshot")
            put("createdAt", Instant.now().toString()); put("time", Instant.now().toString())
            put("itemCount", data["car_list"].arrayValue().size)
            put("data", data)
        }
        store("snapshots", JsonArray((previous + point).takeLast(10)))
    }
}
