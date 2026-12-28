package io.github.teamper.jhs.sync

import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.model.*
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicReference
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.*

enum class RestoreSource { FILE, ENCRYPTED_FILE, SNAPSHOT, WEBDAV }

data class RecordCounts(val added: Int = 0, val updated: Int = 0, val retained: Int = 0, val removed: Int = 0) {
    operator fun plus(other: RecordCounts) = RecordCounts(added + other.added, updated + other.updated,
        retained + other.retained, removed + other.removed)
}

class RestoreChangedException : IllegalStateException("本机数据或备份已变化，请重新预览。")

// The UI only receives counts and a single-use capability. Neither the decoded data nor a URI
// is written to saved instance state. Dismissal releases the whole prepared transaction.
class RestorePreview internal constructor(
    val source: RestoreSource,
    val counts: Map<String, RecordCounts>,
    val includeLayout: Boolean?,
    action: suspend () -> Int,
) {
    val total = counts.values.fold(RecordCounts(), RecordCounts::plus)
    private val pending = AtomicReference<(suspend () -> Int)?>(action)

    fun cancel() { pending.set(null) }

    suspend fun confirm(): Int = (pending.getAndSet(null) ?: throw RestoreChangedException()).invoke()
}

internal fun decodeBackup(text: String): Pair<RestoreSource, JsonObject> {
    val trimmed = text.trim().removePrefix("\uFEFF").trimStart()
    val encrypted = !trimmed.startsWith("{")
    val content = if (encrypted) PortableCrypto.decrypt(trimmed) else trimmed
    val input = Json.parseToJsonElement(content) as? JsonObject ?: error("备份数据格式无效。")
    return (if (encrypted) RestoreSource.ENCRYPTED_FILE else RestoreSource.FILE) to input
}

internal class RestorePlan(current: JsonObject, input: JsonObject) {
    private val baseline: ByteArray
    val updates: JsonObject
    val counts: Map<String, RecordCounts>

    init {
        PortableData.version(current)
        val imported = PortableData.normalize(input)
        check(imported.size > 1) { "备份内没有可恢复的数据。" }
        val setting = imported["setting"] as? JsonObject
        updates = if (setting == null) imported else JsonObject(imported +
            ("setting" to PortableData.mergeSetting(current["setting"].objectValue(), setting)))
        counts = PortableData.keys.associateWith { domain ->
            val before = current[domain]
            countRecords(domain, before, updates[domain] ?: before)
        }.filterValues { it != RecordCounts() }
        baseline = fingerprint(current)
    }

    fun checkCurrent(current: JsonObject) {
        PortableData.version(current)
        if (!baseline.contentEquals(fingerprint(current))) throw RestoreChangedException()
    }
}

// Include local-only settings, source snapshots and the recovery ring. Exclude unrelated
// native caches such as recently visited works. Keep the digest independent of SQL row order.
@OptIn(ExperimentalSerializationApi::class)
private fun fingerprint(data: JsonObject): ByteArray {
    val digest = MessageDigest.getInstance("SHA-256")
    val output = object : OutputStream() {
        override fun write(b: Int) = digest.update(b.toByte())
        override fun write(bytes: ByteArray, off: Int, len: Int) = digest.update(bytes, off, len)
    }
    val keys = PortableData.keys + setOf("data_version", "snapshots")
    Json.encodeToStream(JsonObject.serializer(), JsonObject(data.filterKeys(keys::contains).toSortedMap()), output)
    return digest.digest()
}

private fun countRecords(domain: String, before: JsonElement?, after: JsonElement?): RecordCounts {
    if (domain in PortableData.objectKeys && domain != "activity_log") {
        val old = before.objectValue()
        val new = after.objectValue()
        val retained = new.count { (key, value) -> old[key] == value }
        val overlap = new.keys.count(old::containsKey)
        return RecordCounts(new.size - overlap, overlap - retained, retained, old.size - overlap)
    }
    fun rows(value: JsonElement?) = if (domain == "activity_log") value.objectValue()["entries"].arrayValue()
        else value.arrayValue()
    val old = rows(before)
    val new = rows(after)
    if (old == new) return RecordCounts(retained = old.size)

    // Match exact rows first, including duplicate keywords and older records without IDs.
    // Among unmatched rows, only a stable identity can turn a removal + addition into an update.
    val remaining = old.groupingBy { it }.eachCount().toMutableMap()
    val changed = mutableMapOf<String, Int>()
    var retained = 0
    for (row in new) {
        val count = remaining[row] ?: 0
        if (count > 0) {
            remaining[row] = count - 1
            retained++
        } else recordId(domain, row)?.let { id -> changed[id] = (changed[id] ?: 0) + 1 }
    }
    var updated = 0
    for ((row, count) in remaining) {
        if (count == 0) continue
        val id = recordId(domain, row) ?: continue
        val available = changed[id] ?: continue
        val matches = minOf(available, count)
        updated += matches
        changed[id] = available - matches
    }
    val overlap = retained + updated
    return RecordCounts(new.size - overlap, updated, retained, old.size - overlap)
}

private fun recordId(domain: String, value: JsonElement): String? {
    val row = value.objectValue()
    return when (domain) {
        "car_list", "blacklist_car_list" -> normalizeNumber(row.string("carNum"))
        "favorite_actresses", "blacklist" -> (row["starId"] as? JsonPrimitive)?.contentOrNull
        "activity_log", "offline_history" -> row.string("id")
        else -> null
    }?.takeIf(String::isNotBlank)
}
