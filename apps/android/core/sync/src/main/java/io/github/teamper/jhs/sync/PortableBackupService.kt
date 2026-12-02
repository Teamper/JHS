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
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

class PortableBackupService(private val store: LibraryStore) {
    suspend fun export(encrypted: Boolean): String = withContext(Dispatchers.IO) {
        val data = store.atomic { PortableData.export(data()) }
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

    suspend fun import(text: String): Int = withContext(Dispatchers.IO) {
        val trimmed = text.trim().removePrefix("\uFEFF")
        val content = if (trimmed.startsWith("{")) trimmed else PortableCrypto.decrypt(trimmed)
        val input = Json.parseToJsonElement(content) as? JsonObject ?: error("备份数据格式无效。")
        importData(input)
    }

    suspend fun importData(input: JsonObject, source: String = "auto-import"): Int {
        val imported = PortableData.normalize(input)
        return store.atomic {
            val current = data()
            PortableData.version(JsonObject(current))
            check(imported.size > 1) { "备份内没有可恢复的数据。" }
            createRecoveryPoint(current, source)
            val updates = imported.toMutableMap()
            imported["setting"]?.let {
                updates["setting"] = PortableData.mergeSetting(current["setting"].objectValue(), it.objectValue())
            }
            apply(updates)
            imported["car_list"].arrayValue().size
        }
    }

    suspend fun snapshots(): List<JsonObject> =
        store.domain("snapshots").arrayValue().map { it.objectValue() }.asReversed()

    suspend fun snapshot() = store.atomic { createRecoveryPoint(data(), "manual") }

    suspend fun restore(id: String) {
        val target = snapshots().firstOrNull { it.string("id") == id }?.get("data") as? JsonObject
            ?: error("找不到恢复点。")
        importData(target, "auto-restore")
    }

    private suspend fun LibraryStore.createRecoveryPoint(current: Map<String, JsonElement>, source: String) {
        val data = PortableData.export(current)
        if (data.size <= 1) return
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
