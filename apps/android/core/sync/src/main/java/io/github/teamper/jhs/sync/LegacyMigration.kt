package io.github.teamper.jhs.sync

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.ReceiptRow
import io.github.teamper.jhs.database.ReceiptStore
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.device.readLegacySnapshot
import io.github.teamper.jhs.model.*
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

class LegacyMigration(
    private val library: LibraryStore,
    private val receipts: ReceiptStore,
    private val credentials: JhsDeviceStore,
) {
    suspend fun run(context: Context): Int {
        if (library.domain(marker).stringValue() in setOf("active", "imported")) return 0
        val source = withContext(Dispatchers.IO) { readLegacySqlite(context) } ?: readLegacySnapshot(context)?.let { snapshot ->
            withContext(Dispatchers.IO) {
                try {
                    val bytes = snapshot.file.readBytes()
                    check(sha256(bytes) == snapshot.sha256) { "旧片库副本校验失败。" }
                    decode(bytes.decodeToString(throwOnInvalidSequence = true))
                } finally {
                    snapshot.file.delete()
                }
            }
        }
        return if (source == null) {
            library.atomic { if (domain(marker) == null) store(marker, JsonPrimitive("active")) }
            0
        } else apply(source)
    }

    suspend fun apply(source: JsonObject): Int = withContext(Dispatchers.IO) {
        val recovered = recoverInterruptedWrites(source)
        val normalized = PortableData.normalize(recovered)
        val captured = recovered.filterKeys { it in metadata }
        val settings = normalized["setting"].objectValue()
        val password = settings.string("webDavPassword")
        if (!password.isNullOrBlank() && credentials.get(DAV_PASSWORD) == null) {
            val secret = credentials.get("jhs_credential_install_secret")?.let(Json::parseToJsonElement).stringValue()
            val clear = if (password.startsWith("AES:")) {
                val encrypted = password.removePrefix("AES:")
                val legacy = runCatching { PortableCrypto.decrypt(encrypted, secret) }.getOrElse { PortableCrypto.decrypt(encrypted) }
                legacy
            } else password
            credentials.set(DAV_PASSWORD, JsonPrimitive(clear).toString())
        }
        val attempts = normalized["offline_history"].arrayValue().associateBy { it.objectValue().string("id") }
        val pending = source.filterKeys { it.startsWith(receiptPrefix) }.map { (key, value) ->
            val raw = value.stringValue() ?: value.toString()
            val receipt = runCatching { Json.parseToJsonElement(raw).objectValue() }.getOrNull()
            val attempt = attempts[receipt?.string("attemptId")].objectValue()
            val resource = attempt.string("resource")
            val carNum = normalizeNumber(attempt.string("carNum"))
            val recovered = if (receipt != null && carNum != null && resource != null && attempt.string("providerId") == receipt.string("providerId") &&
                key == receiptPrefix + sha256(resource.trim())) JsonObject(receipt + mapOf("resource" to JsonPrimitive(resource), "carNum" to JsonPrimitive(carNum))).toString()
                else raw
            ReceiptRow(key, recovered)
        }
        library.atomic {
            if (domain(marker).stringValue() in setOf("active", "imported")) return@atomic 0
            check(data().isEmpty()) { "本机已有片库。请先导出备份，再处理旧片库。" }
            receipts.insertMissing(pending)
            val updated = if ("setting" in normalized) normalized + ("setting" to JsonObject(settings - "webDavPassword")) else normalized
            apply(captured + updated + (marker to JsonPrimitive("imported")))
            normalized["car_list"].arrayValue().size
        }
    }

    private fun readLegacySqlite(context: Context): JsonObject? {
        val file = File(context.filesDir, "SQLite/jhs.sqlite")
        if (!file.isFile) return null
        val values = linkedMapOf<String, JsonElement>()
        SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
            db.rawQuery("SELECT [key], value FROM jhs_values", null).use { cursor ->
                while (cursor.moveToNext()) values[cursor.getString(0)] = Json.parseToJsonElement(cursor.getString(1))
            }
            db.rawQuery("SELECT value FROM works ORDER BY position", null).use { cursor ->
                val rows = mutableListOf<JsonElement>()
                while (cursor.moveToNext()) rows += Json.parseToJsonElement(cursor.getString(0))
                values["car_list"] = JsonArray(rows)
            }
        }
        return JsonObject(values)
    }

    companion object {
        private const val marker = "jhs_compose_storage_v1"
        private const val receiptPrefix = "jhs_offline_receipt_v1:"
        const val DAV_PASSWORD = "jhs-native-webdav-password"
        private val metadata = setOf("snapshots", "data_health_warnings", "mutation_journal", "mutation_journal_conflicts",
            "jhs_webdav_sync_state_v1", "jhs_webdav_sync_pending_v1", "jhs_webdav_sync_journal_v1", "jhs_webdav_auto_backup_state_v1")

        internal fun recoverInterruptedWrites(source: JsonObject): JsonObject {
            PortableData.version(source)
            val values = source.toMutableMap()
            val keys = mapOf("carList" to "car_list", "actresses" to "favorite_actresses",
                "decisions" to "new_video_decisions", "activity" to "activity_log", "ratings" to "personal_ratings")
            (values["mutation_journal"] as? JsonObject)?.let { journal ->
                val version = journal.number("dataVersion") ?: 0L
                require(version in 0L..PortableData.VERSION.toLong()) { "状态恢复日志来自更新版本。" }
                require(journal["schema"] == null || journal["schema"] == JsonNull || journal.number("schema") in 1L..2L)
                val before = journal["before"] as? JsonObject ?: error("状态恢复日志缺少修改前快照。")
                val after = journal["after"] as? JsonObject ?: error("状态恢复日志缺少修改后快照。")
                val touched = if (journal["touchedDomains"] == null) keys.keys.filter { it != "ratings" }
                    else journal["touchedDomains"].arrayValue().map { it.stringValue() ?: error("状态恢复域无效。") }
                require(touched.all(keys::containsKey) && (version < 4 || touched.all { it in before && it in after }))
                val id = journal.string("id")
                val log = values["activity_log"].objectValue()
                val entries = log["entries"].arrayValue()
                val activity = entries.firstOrNull { it.objectValue().string("id") == id }.objectValue()
                val domains = touched.filter { it != "activity" }
                if (activity.string("commitState") == "committed") {
                    if (journal.number("schema") != 2L) for (key in domains) after[key]?.let { values[keys.getValue(key)] = it }
                } else {
                    val current = domains.associateWith {
                        values[keys.getValue(it)] ?: if (it in setOf("carList", "actresses")) JsonArray(emptyList()) else JsonObject(emptyMap())
                    }
                    val conflict = domains.any { current[it] != before[it] && current[it] != after[it] }
                    if (conflict) {
                        val evidence = buildJsonObject {
                            put("journal", journal); put("detectedAt", java.time.Instant.now().toString())
                            put("currentStateHash", sha256(SyncModel.canonical(JsonObject(current))))
                        }
                        values["mutation_journal_conflicts"] =
                            JsonArray((values["mutation_journal_conflicts"].arrayValue() + evidence).takeLast(20))
                    } else {
                        for (key in domains) before[key]?.let { values[keys.getValue(key)] = it }
                        values["activity_log"] = before["activity"] ?: JsonObject(log +
                            ("entries" to JsonArray(entries.filterNot { it.objectValue().string("id") == id })))
                    }
                }
                values.remove("mutation_journal")
            }
            (values["jhs_webdav_sync_journal_v1"] as? JsonObject)?.let { journal ->
                val version = journal.number("dataVersion") ?: 3L
                require(version in 0L..PortableData.VERSION.toLong()) { "同步恢复日志来自更新版本。" }
                val domains = if (version < 4) PortableData.keys - "personal_ratings" else PortableData.keys
                val after = journal["after"] as? JsonObject ?: error("同步恢复日志缺少快照。")
                val state = journal["afterState"] as? JsonObject ?: error("同步恢复日志缺少同步状态。")
                require(journal.number("schema") == 1L && state.number("schema") == 1L && domains.all(after::containsKey))
                if (journal.string("state") != "committed") {
                    SyncModel.validate(state["model"].objectValue())
                    for (key in domains) values[key] = after.getValue(key)
                    values["jhs_webdav_sync_state_v1"] = state
                }
                values.remove("jhs_webdav_sync_journal_v1")
            }
            return JsonObject(values)
        }

        fun decode(text: String): JsonObject {
            val input = Json.parseToJsonElement(text) as? JsonObject ?: error("旧片库副本格式无效。")
            require(input.number("schema") == 1L && input.string("store") == "JAV-JHS/appData") { "旧片库副本标识不匹配。" }
            val values = linkedMapOf<String, JsonElement>()
            val rows = input["entries"] as? JsonArray ?: error("旧片库副本缺少数据项。")
            for (value in rows) {
                val row = value as? JsonArray ?: error("旧片库副本数据项无效。")
                require(row.size == 2)
                val key = row[0].stringValue() ?: error("旧片库副本数据键无效。")
                require(key in PortableData.keys || key == "data_version" || key in metadata || key.startsWith(receiptPrefix))
                require(values.put(key, row[1]) == null) { "旧片库副本包含重复数据项。" }
            }
            require(values.isNotEmpty())
            return JsonObject(values)
        }
    }
}
