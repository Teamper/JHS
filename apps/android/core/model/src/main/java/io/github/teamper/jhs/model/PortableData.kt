package io.github.teamper.jhs.model

import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.serialization.json.*

object PortableData {
    const val VERSION = 4
    val arrayKeys = setOf("car_list", "filter_keyword_title", "filter_keyword_review", "blacklist",
        "blacklist_car_list", "favorite_actresses", "highlighted_tags", "offline_history")
    val objectKeys = setOf("setting", "activity_log", "new_video_decisions", "personal_ratings")
    val keys = arrayKeys + objectKeys
    val localSettings = setOf(
        "trustedLocalOrigins", "webDavUrl", "webDavUsername", "webDavPassword", "webDavProfileRevision",
        "webDavAutoBackupEnabled", "webDavAutoBackupOnChanges", "webDavAutoBackupOnInterval",
        "webDavAutoBackupChangeCount", "webDavAutoBackupMinutes", "webDavAutoBackupKeepCount",
        "translationRequestsPerMinute", "translationRequestsPerDay", "androidTranslateTitle", "androidCatalogLayout",
    )
    private val aliases = mapOf(
        "filter_actor_actress_info_list" to "blacklist", "favorite_actresses_info_list" to "favorite_actresses",
        "car_list_filter_actor_actress" to "blacklist_car_list", "title_filter_keyword" to "filter_keyword_title",
        "review_filter_keyword" to "filter_keyword_review", "highlightedTags" to "highlighted_tags",
    )
    private val settingAliases = mapOf(
        "enableCheckFilterActorActress" to "enableCheckBlacklist", "checkIntervalTime_filterActorActress" to "checkBlacklist_intervalTime",
        "checkIntervalTime_ruleTime" to "checkNewVideo_ruleTime", "checkIntervalTime_newVideo" to "checkNewVideo_intervalTime",
        "checkIntervalTime_favoriteActress" to "checkFavoriteActress_IntervalTime",
    )

    fun version(data: JsonObject): Int {
        val raw = data["data_version"]
        val version = if (raw == null || raw == JsonNull) 0 else (raw as? JsonPrimitive)?.intOrNull
        require(version != null && version >= 0) { "备份数据版本无效。" }
        require(version <= VERSION) { "此数据来自更新版本的 JHS。" }
        return version
    }

    fun normalize(input: JsonObject): JsonObject {
        val version = version(input)
        val data = input.filterKeys { it in keys }.toMutableMap()
        for ((old, key) in aliases) input[old]?.let { data.putIfAbsent(key, it) }

        for ((key, value) in data.toMap()) {
            val array = key in arrayKeys
            require(value == JsonNull || if (array) value is JsonArray else value is JsonObject) { "备份字段 $key 格式无效。" }
            if (value == JsonNull) data[key] = if (array) JsonArray(emptyList()) else JsonObject(emptyMap())
        }
        if ("personal_ratings" in data) {
            require(version == VERSION) { "个人评分需要数据版本 4。" }
            for ((number, value) in data["personal_ratings"].objectValue()) {
                val rating = value.objectValue()
                val score = rating["rating"] as? JsonPrimitive
                require(normalizeNumber(number) == number && score?.isString == false && score.intOrNull in 1..5 &&
                    rating.keys == setOf("rating", "updatedAt") && validDate(rating.string("updatedAt"))) { "个人评分格式无效。" }
            }
        }
        if (version < 1) normalizeLegacy(data)
        if (version < 2 && "car_list" in data) data["car_list"] = mergeLegacyWorks(data.getValue("car_list").arrayValue())
        if ("favorite_actresses" in data) {
            data["favorite_actresses"] = JsonArray(data.getValue("favorite_actresses").arrayValue().map { value ->
                val actor = value as? JsonObject ?: return@map value
                val list = actor["newVideoList"] as? JsonArray ?: return@map actor
                JsonObject(actor + ("newVideoList" to JsonArray(list.mapNotNull { video ->
                    if (video is JsonObject) normalizeNumber(video.string("carNum"))?.let { number ->
                        val fields = if (video.bool("retainedAfterRebind")) video else video - "retainedAfterRebind"
                        JsonObject(fields + ("carNum" to JsonPrimitive(number)))
                    } else normalizeNumber(video.stringValue())?.let(::JsonPrimitive)
                })))
            })
        }
        if (version < 3 && setOf("car_list", "new_video_decisions", "activity_log").all(data::containsKey)) migrateDecisions(data)
        data["data_version"] = JsonPrimitive(VERSION)
        return JsonObject(data)
    }

    fun portableSetting(setting: JsonObject) = JsonObject(setting.filterKeys { it !in localSettings })

    fun mergeSetting(current: JsonObject, imported: JsonObject) =
        JsonObject(portableSetting(imported) + current.filterKeys { it in localSettings })

    fun export(domains: Map<String, JsonElement>): JsonObject {
        val result = domains.filterKeys { it in keys }.toMutableMap()
        result["data_version"] = JsonPrimitive(VERSION)
        result["setting"]?.let { result["setting"] = portableSetting(it.objectValue()) }
        return JsonObject(result)
    }

    private fun normalizeLegacy(data: MutableMap<String, JsonElement>) {
        if ("setting" in data) {
            val setting = data["setting"].objectValue().toMutableMap()
            for ((old, key) in settingAliases) setting.remove(old)?.let { setting.putIfAbsent(key, it) }
            setOf("checkFilterTime", "checkFilterConcurrencyCount", "checkFilterSleep").forEach(setting::remove)
            data["setting"] = JsonObject(setting)
        }
        fun records(key: String, edit: (MutableMap<String, JsonElement>) -> Unit) {
            val rows = data[key] as? JsonArray ?: return
            data[key] = JsonArray(rows.map { row ->
                if (row is JsonObject) JsonObject(row.toMutableMap().apply(edit)) else row
            })
        }
        records("blacklist") {
            it.remove("isActor")?.let { value -> it.putIfAbsent("role", JsonPrimitive(if (value == JsonPrimitive(true)) "actor" else "actress")) }
            it.remove("recordTime")?.let { value -> it.putIfAbsent("createTime", value) }
            it.remove("key")
            it.putIfAbsent("allName", JsonArray(listOfNotNull(it["name"])))
            it.putIfAbsent("movieType", JsonPrimitive("censored"))
            val url = it["url"].stringValue()
            if (url != null) {
                val uri = runCatching { java.net.URI(url) }.getOrNull()
                uri?.path?.trimEnd('/')?.substringAfterLast('/')?.takeIf(String::isNotBlank)?.let { id ->
                    it.putIfAbsent("starId", JsonPrimitive(id))
                }
                val cleaned = url.replace(Regex("([?&])sort_type=[^&#]*&?")) { match ->
                    if (match.value.endsWith('&')) match.groupValues[1] else ""
                }
                if (cleaned != url) it["url"] = JsonPrimitive(cleaned)
            }
        }
        records("blacklist_car_list") {
            if ("starId" !in it) {
                val actress = it["actress"].stringValue()
                data["blacklist"].arrayValue().map { value -> value.objectValue() }.firstOrNull { row -> row.string("name") == actress }
                    ?.get("starId")?.let { id -> it["starId"] = id }
            }
            it.remove("type")
        }
        records("favorite_actresses") { it.remove("dbId")?.let { id -> it.putIfAbsent("starId", id) } }
        for (domain in listOf("car_list", "blacklist_car_list")) records(domain) {
            it.remove("actress")?.let { value -> it.putIfAbsent("names", value) }
        }
    }

    private fun mergeLegacyWorks(rows: JsonArray): JsonArray {
        val groups = rows.map { it.objectValue() }.mapNotNull { record ->
            normalizeNumber(record.string("carNum"))?.let { it to record }
        }.groupBy({ it.first }, { it.second })
        return JsonArray(groups.map { (number, records) ->
            val sorted = records.sortedBy { it.string("updateDate").orEmpty() }
            val fields = sorted.fold(mutableMapOf<String, JsonElement>()) { result, record ->
                result.apply { putAll(record.filter { (key, value) ->
                    key !in setOf("stateFlags", "status") && value != JsonNull && value != JsonPrimitive("")
                }) }
            }
            fields["carNum"] = JsonPrimitive(number)
            sorted.mapNotNull { it.string("createDate") }.filter(String::isNotBlank).minOrNull()?.let {
                fields["createDate"] = JsonPrimitive(it)
            }
            writeFlags(JsonObject(fields), sorted.fold(0) { bits, record -> bits or recordFlags(record) })
        })
    }

    private fun migrateDecisions(data: MutableMap<String, JsonElement>) {
        val decisions = data["new_video_decisions"].objectValue().toMutableMap()
        val evidence = mutableMapOf<String, Pair<JsonObject, JsonObject>>()
        for (entry in data["activity_log"].objectValue()["entries"].arrayValue().map { it.objectValue() }) {
            if (entry.string("type") != "new-video-remove" || entry.string("commitState") != "committed") continue
            for (change in entry["changes"].arrayValue().map { it.objectValue() }) {
                normalizeNumber(change.string("carNum"))?.let { evidence[it] = entry to change }
            }
        }
        data["car_list"] = JsonArray(data["car_list"].arrayValue().filter { value ->
            val row = value.objectValue()
            val number = normalizeNumber(row.string("carNum")) ?: return@filter true
            val (entry, change) = evidence[number] ?: return@filter true
            if (change.string("undoState") == "reverted" || recordFlags(row) != 0 ||
                listOf("url", "names", "status").any { !row.string(it).isNullOrBlank() }) return@filter true
            val time = row.string("updateDate") ?: row.string("createDate") ?: entry.string("createdAt") ?: Instant.now().toString()
            val previous = decisions[number].objectValue()
            decisions[number] = buildJsonObject {
                put("action", "dismissed"); put("until", JsonNull)
                put("createdAt", previous.string("createdAt") ?: time)
                put("updatedAt", previous.string("updatedAt") ?: time)
            }
            false
        })
        data["new_video_decisions"] = JsonObject(decisions)
    }

    private fun validDate(value: String?): Boolean = value != null &&
        runCatching { OffsetDateTime.parse(value) }.isSuccess
}
