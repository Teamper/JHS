package io.github.teamper.jhs.sync

import io.github.teamper.jhs.model.*
import java.math.BigDecimal
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.Collator
import java.time.Instant
import java.util.Locale
import kotlinx.serialization.json.*

object SyncModel {
    val domains = PortableData.keys
    val layoutFields = setOf("mobileMode", "containerColumns", "containerWidth")
    private val maps = setOf("setting", "new_video_decisions", "personal_ratings")
    private val histories = setOf("activity_log", "offline_history")
    private val works = setOf("car_list", "blacklist_car_list")
    private val actors = setOf("favorite_actresses", "blacklist")
    private val singleton = maps + histories + setOf("filter_keyword_title", "filter_keyword_review", "highlighted_tags")
    private val omitted = setOf("status", "checkTime", "lastCheckTime", "stateFlags", "newVideoList")
    private val secret = Regex("password|token|authorization|cookie|secret|credential", RegexOption.IGNORE_CASE)
    internal val uuid = Regex("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
    internal const val maxClock = 9_007_199_254_740_991L

    data class Diff(val model: JsonObject, val changed: Boolean)

    fun empty() = pack(emptyMap(), emptyMap())

    fun sharedSetting(name: String): Boolean =
        name !in PortableData.localSettings && name !in layoutFields && name != "localOriginTrustNoticeV1" &&
            !secret.containsMatchIn(name) &&
            (!name.startsWith("webDav") || name in setOf("webDavSyncKeepCount", "webDavSyncHistoryDays"))

    fun project(data: JsonObject, frontiers: JsonObject = JsonObject(emptyMap())) = buildJsonObject {
        for (domain in domains) {
            val raw = data[domain]
            val entries = when (domain) {
                in maps -> raw.objectValue().map { it.key to it.value }
                "activity_log" -> raw.objectValue()["entries"].arrayValue().map { identity(domain, it) to it }
                "blacklist_car_list" -> raw.arrayValue().groupBy { identity(domain, it) }.map { (id, rows) ->
                    val value = if (rows.size == 1) rows.first()
                        else PortableData.normalize(buildJsonObject { put("car_list", JsonArray(rows)) })["car_list"].arrayValue().first()
                    id to value
                }
                else -> raw.arrayValue().map { identity(domain, it) to it }
            }
            val seen = mutableSetOf<String>()
            for ((id, value) in entries) {
                if (domain == "setting" && !sharedSetting(id.orEmpty())) continue
                if (domain in histories && (domain == "activity_log" && value.objectValue().string("commitState") != "committed" ||
                        rank(value) <= frontiers.string(domain).orEmpty())) continue
                require(!id.isNullOrEmpty()) { "同步记录缺少稳定标识：$domain" }
                val key = "$domain/${encode(id)}"
                require(seen.add(key)) { "同步记录标识重复：$domain" }
                put(key, fields(domain, value))
            }
        }
    }

    fun diff(model: JsonObject, before: JsonObject, after: JsonObject, version: JsonArray): Diff {
        val records = model["records"].objectValue().toMutableMap()
        var changed = false
        for (key in before.keys + after.keys) {
            val prior = before[key].objectValue()
            val next = after[key].objectValue()
            if ((key in before) == (key in after) && same(JsonObject(prior - "f:updateDate"), JsonObject(next - "f:updateDate"))) continue
            changed = true
            val record = records[key] as? JsonObject
            if (key !in after) {
                if (record != null) records[key] = JsonObject(record + ("death" to version))
                continue
            }
            val creating = record == null || compare(record["birth"], record["death"]) <= 0 || key !in before
            val fields = if (creating) mutableMapOf() else record?.get("fields").objectValue().toMutableMap()
            for (name in prior.keys + next.keys) {
                val value = next[name]
                if (same(prior[name], value) && (!creating || name in fields)) continue
                if (creating && (name.startsWith("f:") && (value == null || value == JsonNull || value == JsonPrimitive("")) ||
                        name.startsWith("flag:") && value == JsonPrimitive(false))) continue
                fields[name] = buildJsonObject {
                    put("v", version)
                    if (value == null) put("unset", true) else put("value", value)
                }
            }
            records[key] = buildJsonObject {
                put("birth", if (creating) version else requireNotNull(record?.get("birth")))
                put("generation", (if (creating) record?.get("death") else record?.get("generation")) ?: JsonNull)
                put("death", record?.get("death") ?: JsonNull)
                put("fields", JsonObject(fields))
            }
        }
        return Diff(pack(records, model["frontiers"].objectValue()), changed)
    }

    fun join(left: JsonObject, right: JsonObject): JsonObject {
        val merger = Merger(left)
        for ((key, incoming) in right["records"].objectValue()) merger.record(key, incoming)
        merger.frontiers(right["frontiers"].objectValue())
        return merger.model()
    }

    internal class Merger(left: JsonObject) {
        private val records = left["records"].objectValue().toMutableMap()
        private val frontiers = left["frontiers"].objectValue().toMutableMap()

        fun record(key: String, incoming: JsonElement) {
            val local = records[key] as? JsonObject
            val newer = incoming.objectValue()
            if (local == null) { records[key] = newer; return }
            val generation = compare(local["generation"], newer["generation"])
            val fields = (if (generation < 0) newer else local)["fields"].objectValue().toMutableMap()
            if (generation == 0) for ((name, field) in newer["fields"].objectValue()) {
                val old = fields[name]
                val order = compare(old.objectValue()["v"], field.objectValue()["v"])
                require(old == null || order != 0 || same(old, field)) { "同一同步版本包含不同数据。" }
                if (old == null || order < 0) fields[name] = field
            }
            records[key] = buildJsonObject {
                val generationSource = if (generation >= 0) local else newer
                put("generation", generationSource["generation"] ?: JsonNull)
                val birth = if (generation != 0) generationSource["birth"] else higher(local["birth"], newer["birth"])
                put("birth", requireNotNull(birth))
                put("death", higher(local["death"], newer["death"]) ?: JsonNull)
                put("fields", JsonObject(fields))
            }
        }

        fun frontiers(right: JsonObject) {
            for (domain in histories) frontiers[domain] = JsonPrimitive(maxOf(
                frontiers[domain].stringValue().orEmpty(), right.string(domain).orEmpty(),
            ))
        }

        fun model() = pack(records, frontiers)
    }

    fun visible(model: JsonObject) = buildJsonObject {
        visitVisible(model) { key, value -> put(key, value) }
    }

    private inline fun visitVisible(model: JsonObject, historyOnly: Boolean = false, visit: (String, JsonObject) -> Unit) {
        val frontiers = model["frontiers"].objectValue()
        for ((key, value) in model["records"].objectValue()) {
            if (historyOnly && key.substringBefore('/') !in histories) continue
            val record = value.objectValue()
            if (compare(record["birth"], record["death"]) <= 0) continue
            val fields = buildJsonObject {
                for ((name, wrapper) in record["fields"].objectValue()) {
                    val field = wrapper.objectValue()
                    if (!field.bool("unset")) put(name, requireNotNull(field["value"]))
                }
            }
            val domain = key.substringBefore('/')
            if (domain !in histories || rank(fields["value"]) > frontiers.string(domain).orEmpty()) visit(key, fields)
        }
    }

    fun materialize(model: JsonObject, local: JsonObject, undoEligible: Set<String> = emptySet()): JsonObject {
        val arrays = domains.filter { it !in maps }.associateWith { mutableListOf<JsonElement>() }
        val objects = maps.associateWith { linkedMapOf<String, JsonElement>() }
        objects.getValue("setting").putAll(local["setting"].objectValue().filterKeys { !sharedSetting(it) })
        val activity = local["activity_log"].objectValue()
        val localActivity = activity["entries"].arrayValue().associateBy { it.objectValue().string("id") }
        val localRecords = (works + actors).associateWith { domain -> local[domain].arrayValue().associateBy { identity(domain, it) } }
        visitVisible(model) { key, value ->
            val domain = key.substringBefore('/')
            val id = decode(key.substringAfter('/'))
            if (domain in maps) {
                objects.getValue(domain)[id] = value.getValue("value")
                return@visitVisible
            }
            val record = when {
                domain == "activity_log" && id in undoEligible && id in localActivity -> localActivity.getValue(id)
                "value" in value -> value.getValue("value")
                else -> {
                    val item = value.filterKeys { it.startsWith("f:") }.mapKeys { it.key.drop(2) }.toMutableMap()
                    val old = localRecords[domain]?.get(id).objectValue()
                    for (name in listOf("checkTime", "lastCheckTime")) old[name]?.let { item[name] = it }
                    if (domain == "favorite_actresses") item["newVideoList"] =
                        JsonArray(value.filterKeys { it.startsWith("video:") }.toSortedMap().values.toList())
                    if (domain == "car_list") {
                        item["carNum"] = JsonPrimitive(id)
                        val flags = Status.entries.fold(0) { bits, status -> bits or (if (value.bool("flag:" + status.key)) status.bit else 0) }
                        writeFlags(JsonObject(item), flags)
                    } else JsonObject(item)
                }
            }
            arrays.getValue(domain).add(record)
        }
        arrays.getValue("activity_log").addAll(localActivity.values.filter { it.objectValue().string("commitState") == "pending" })
        val collator = Collator.getInstance(Locale.ENGLISH)
        return buildJsonObject {
            for (domain in domains) {
                if (domain in maps) put(domain, JsonObject(objects.getValue(domain)))
                else {
                    val order = arrays.getValue(domain).sortedWith { a, b ->
                        val left = if (domain in histories) rank(a) else identity(domain, a).orEmpty()
                        val right = if (domain in histories) rank(b) else identity(domain, b).orEmpty()
                        collator.compare(left, right)
                    }
                    put(domain, if (domain == "activity_log") JsonObject(activity + ("entries" to JsonArray(order))) else JsonArray(order))
                }
            }
        }
    }

    fun maxVersion(model: JsonObject): Long = model["records"].objectValue().values.maxOfOrNull {
        recordVersion(it.objectValue())
    } ?: 0

    internal fun recordVersion(record: JsonObject): Long =
        maxOf(clock(record["birth"]), clock(record["death"]), record["fields"].objectValue().values
            .maxOfOrNull { clock(it.objectValue()["v"]) } ?: 0)

    fun prune(model: JsonObject, now: Instant): JsonObject {
        val records = model["records"].objectValue().toMutableMap()
        val frontiers = model["frontiers"].objectValue().toMutableMap()
        val visible = buildJsonObject { visitVisible(model, historyOnly = true) { key, value -> put(key, value) } }
        for (domain in histories) {
            val entries = visible.filterKeys { it.startsWith("$domain/") }.values.map { it.objectValue()["value"] }.sortedBy(::rank)
            val cutoff = now.minusSeconds(30L * 86400).toString()
            val keep = if (domain == "offline_history") 1000 else entries.count {
                it.objectValue().string("createdAt").orEmpty() >= cutoff
            }.coerceIn(1000, 10000)
            if (entries.size > keep) frontiers[domain] =
                JsonPrimitive(maxOf(frontiers[domain].stringValue().orEmpty(), rank(entries[entries.size - keep - 1])))
            val boundary = frontiers[domain].stringValue().orEmpty()
            records.keys.filter { it.startsWith("$domain/") &&
                rank(records[it].objectValue()["fields"].objectValue()["value"].objectValue()["value"]) <= boundary
            }.forEach(records::remove)
        }
        return pack(records, frontiers)
    }

    fun validate(model: JsonObject) {
        val records = model["records"] as? JsonObject ?: error("同步快照格式无效。")
        val frontiers = model["frontiers"] as? JsonObject ?: error("同步前沿格式无效。")
        require(frontiers.keys.all(histories::contains) && frontiers.values.all { it.stringValue() != null })
        for ((key, entry) in records) validateRecord(key, entry)
    }

    internal fun validateRecord(key: String, entry: JsonElement) {
        val domain = key.substringBefore('/')
        val encoded = key.substringAfter('/', "")
        val id = decode(encoded)
        require(domain in domains && id.isNotEmpty() && encode(id) == encoded) { "同步记录标识无效。" }
        require(domain != "setting" || sharedSetting(id)) { "同步快照包含本机专属设置。" }
        require(domain !in works && domain != "personal_ratings" || normalizeNumber(id) == id)
        val record = entry as? JsonObject ?: error("同步记录格式无效。")
        require(validVersion(record["birth"]))
        val generation = record["generation"]
        val death = record["death"]
        require(death == null || death == JsonNull || validVersion(death))
        require(generation == null || generation == JsonNull ||
            validVersion(generation) && compare(record["birth"], generation) > 0)
        val fields = record["fields"] as? JsonObject ?: error("同步字段格式无效。")
        val active = compare(record["birth"], death) > 0
        val entity = domain in works || domain in actors
        val primary = if (domain in works) "f:carNum" else "f:starId"
        for ((name, entryField) in fields) {
            val flag = domain == "car_list" && Status.entries.any { name == "flag:" + it.key }
            val video = domain == "favorite_actresses" && name.startsWith("video:") &&
                name.length > 6 && normalizeNumber(name.drop(6)) == name.drop(6)
            require((entity && name.startsWith("f:") && name.length > 2 && name.drop(2) !in omitted) ||
                flag || video || !entity && name == "value") { "同步字段内容无效。" }
            val field = entryField as? JsonObject ?: error("同步字段格式无效。")
            require(validVersion(field["v"]) && compare(field["v"], generation) > 0)
            if ("unset" in field) {
                require(field.bool("unset") && "value" !in field && name != primary && !flag && !(name == "value" && active))
                continue
            }
            val value = field["value"] ?: error("同步字段缺少数据。")
            if (name == primary && domain in works) require(normalizeNumber(value.stringValue()) == id)
            if (name == primary && domain in actors) require(value is JsonPrimitive && value.content == id)
            if (flag) require(value == JsonPrimitive(true) || value == JsonPrimitive(false))
            if (video) require(normalizeNumber(value.stringValue() ?: value.objectValue().string("carNum")) == name.drop(6))
            if (name == "value" && domain in histories) {
                require(value.objectValue().string("id") == id && value.objectValue().string("createdAt") != null)
                if (domain == "activity_log") require(value.objectValue().string("commitState") == "committed")
            }
            if (domain == "personal_ratings") PortableData.normalize(buildJsonObject {
                put("data_version", 4); put("personal_ratings", buildJsonObject { put(id, value) })
            })
        }
        if (active) require(if (entity) primary in fields else "value" in fields) { "同步记录缺少身份字段。" }
    }

    fun canonical(value: JsonElement): String = when (value) {
        is JsonObject -> value.toSortedMap().entries.joinToString(",", "{", "}") { (key, field) ->
            JsonPrimitive(key).toString() + ":" + canonical(field)
        }
        is JsonArray -> value.joinToString(",", "[", "]", transform = ::canonical)
        is JsonPrimitive -> {
            if (value.isString || value == JsonNull || value.booleanOrNull != null) value.toString()
            else {
                val number = BigDecimal(value.content).stripTrailingZeros()
                if (number.signum() == 0) "0"
                else if (number.abs() >= BigDecimal("0.000001") && number.abs() < BigDecimal("1e21")) number.toPlainString()
                else number.toString().lowercase(Locale.ROOT)
            }
        }
    }

    private fun same(a: JsonElement?, b: JsonElement?) = a == b || a != null && b != null && canonical(a) == canonical(b)

    private fun fields(domain: String, value: JsonElement): JsonObject = buildJsonObject {
        if (domain == "activity_log") {
            val item = value.objectValue()
            put("value", buildJsonObject {
                for (key in listOf("id", "type", "createdAt", "originReplicaId")) item[key]?.let { put(key, it) }
                put("commitState", "committed"); put("undoAttemptedAt", item["undoAttemptedAt"] ?: JsonNull)
                put("changes", JsonArray(item["changes"].arrayValue().map { change ->
                    JsonObject(change.objectValue().filterKeys { it in setOf("carNum", "operation", "fields", "undoState") })
                }))
            })
        } else if (domain in singleton) put("value", value)
        else {
            val item = value.objectValue()
            item.filterKeys { it !in omitted }.forEach { (key, field) -> put("f:$key", field) }
            if (domain == "car_list") {
                val values = item["stateFlags"].objectValue()
                Status.entries.forEach { put("flag:" + it.key, values.bool(it.key)) }
            }
            if (domain == "favorite_actresses") for (video in item["newVideoList"].arrayValue()) {
                normalizeNumber(video.stringValue() ?: video.objectValue().string("carNum"))?.let { put("video:$it", video) }
            }
        }
    }

    private fun identity(domain: String, item: JsonElement): String? = when (domain) {
        in works -> normalizeNumber(item.objectValue().string("carNum"))
        in actors -> (item.objectValue()["starId"] as? JsonPrimitive)?.takeUnless { it == JsonNull }?.content
        in histories -> item.objectValue().string("id")
        else -> item.stringValue() ?: item.toString()
    }

    private fun rank(item: JsonElement?): String = item.objectValue().let {
        it.string("createdAt").orEmpty() + '\u0000' + it.string("id").orEmpty()
    }

    private fun pack(records: Map<String, JsonElement>, frontiers: Map<String, JsonElement>) =
        JsonObject(mapOf("records" to JsonObject(records), "frontiers" to JsonObject(frontiers)))

    private fun clock(value: JsonElement?) = (value.arrayValue().getOrNull(0) as? JsonPrimitive)?.longOrNull ?: 0
    private fun compare(a: JsonElement?, b: JsonElement?): Int = clock(a).compareTo(clock(b)).takeIf { it != 0 }
        ?: a.arrayValue().getOrNull(1).stringValue().orEmpty().compareTo(b.arrayValue().getOrNull(1).stringValue().orEmpty())
    private fun higher(a: JsonElement?, b: JsonElement?) = if (compare(a, b) >= 0) a else b
    private fun validVersion(value: JsonElement?): Boolean = value is JsonArray && value.size == 2 &&
        (value[0] as? JsonPrimitive)?.isString == false && clock(value) in 1..maxClock &&
        uuid.matches(value[1].stringValue().orEmpty())

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
        .replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~")
    private fun decode(value: String): String = URLDecoder.decode(value, "UTF-8")
}
