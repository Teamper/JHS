package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.serialization.json.*

sealed interface WorkEdit {
    data class Flag(val status: Status, val enabled: Boolean) : WorkEdit
    data class Rating(val score: Int?, val note: String? = null) : WorkEdit
    data class Membership(val collection: String, val enabled: Boolean) : WorkEdit
    data class Snooze(val days: Long) : WorkEdit
    data object Dismiss : WorkEdit
    data object Remove : WorkEdit
    data object Save : WorkEdit
}

class StateService(private val store: LibraryStore) {
    suspend fun edit(works: List<Work>, edit: WorkEdit): String? = store.atomic {
        val chosen = works.filter { it.eligible && eligibleNumber(it.number) }.distinctBy { it.number }
        if (chosen.isEmpty()) return@atomic null
        val existing = chosen.map { requireNotNull(it.number) }.chunked(500).flatMap { dao.byNumbers(it) }
            .associateBy { it.number }
        val ratings = domain("personal_ratings").objectValue().toMutableMap()
        val decisions = domain("new_video_decisions").objectValue().toMutableMap()
        val now = Instant.now()
        val time = now.toString()
        val changes = mutableListOf<JsonObject>()
        for (work in chosen) {
            val number = requireNotNull(work.number)
            val previousRow = existing[number]
            val before = previousRow?.let { Json.parseToJsonElement(it.value).objectValue() }
            val oldRating = ratings[number]
            val oldDecision = decisions[number]
            val seed = before ?: writeFlags(
                JsonObject(work.portableFields() + ("createDate" to JsonPrimitive(time))),
                0,
            )
            val after = when (edit) {
                is WorkEdit.Flag -> {
                    val bits = recordFlags(seed)
                    val next = if (edit.enabled) bits or edit.status.bit else bits and edit.status.bit.inv()
                    if (edit.enabled) decisions.remove(number)
                    writeFlags(seed, next)
                }
                is WorkEdit.Rating -> {
                    require(edit.score == null || edit.score in 1..5)
                    if (edit.score == null) ratings.remove(number)
                    else if (oldRating.objectValue().number("rating")?.toInt() != edit.score) {
                        ratings[number] = buildJsonObject { put("rating", edit.score); put("updatedAt", time) }
                    }
                    if (edit.note == null) seed else JsonObject(seed + ("remark" to JsonPrimitive(edit.note)))
                }
                is WorkEdit.Membership -> {
                    val membership = seed["collectionMembership"].objectValue() + (edit.collection to JsonPrimitive(edit.enabled))
                    JsonObject(seed + ("collectionMembership" to JsonObject(membership)))
                }
                is WorkEdit.Snooze -> {
                    require(edit.days in setOf(1L, 3L, 7L))
                    decisions[number] = decision(oldDecision, "snoozed", now.plus(edit.days, ChronoUnit.DAYS).toString(), time)
                    before
                }
                WorkEdit.Dismiss -> {
                    decisions[number] = decision(oldDecision, "dismissed", null, time)
                    before
                }
                WorkEdit.Remove -> {
                    ratings.remove(number)
                    null
                }
                WorkEdit.Save -> seed
            }
            if (before == after && oldRating == ratings[number] && oldDecision == decisions[number]) continue
            val saved = if (after != null && after != before) JsonObject(after + ("updateDate" to JsonPrimitive(time))) else after
            if (saved != null) {
                dao.putWork(workRow(saved, ratings[number].objectValue().number("rating")?.toInt(), previousRow?.position ?: 0))
            } else if (previousRow != null) {
                dao.deleteWork(previousRow.position)
            }
            changes += buildJsonObject {
                put("carNum", number)
                put("operation", if (saved == null && before != null) "delete" else if (saved != null && before == null) "create" else "patch")
                put("fields", JsonArray(((before?.keys.orEmpty() + saved?.keys.orEmpty()).filter { before?.get(it) != saved?.get(it) }).map(::JsonPrimitive)))
                put("before", before ?: JsonNull); put("after", saved ?: JsonNull)
                put("ratingBefore", oldRating ?: JsonNull); put("ratingAfter", ratings[number] ?: JsonNull)
                put("decisionBefore", oldDecision ?: JsonNull); put("decisionAfter", decisions[number] ?: JsonNull)
                put("undoState", "pending")
            }
        }
        if (changes.isEmpty()) return@atomic null
        val id = UUID.randomUUID().toString()
        val type = when (edit) {
            is WorkEdit.Rating -> "personal-rating"
            is WorkEdit.Membership -> "collection-membership"
            is WorkEdit.Snooze, WorkEdit.Dismiss -> "new-video-decision"
            WorkEdit.Remove -> "record-delete"
            else -> "state-patch"
        }
        val label = when (edit) {
            is WorkEdit.Flag -> edit.status.label
            is WorkEdit.Rating -> "评分与备注"
            is WorkEdit.Membership -> "更新清单"
            is WorkEdit.Snooze -> "暂缓"
            WorkEdit.Dismiss -> "跳过新作"
            WorkEdit.Remove -> "移出片库"
            WorkEdit.Save -> "加入片库"
        }
        val parsed = JsonArray(changes)
        dao.putOperation(OperationRow(id, label, time, parsed.toString()))
        val activity = domain("activity_log").objectValue()
        val record = buildJsonObject {
            put("id", id); put("type", type); put("createdAt", time)
            put("commitState", "committed"); put("undoAttemptedAt", JsonNull); put("changes", parsed)
        }
        apply(mapOf(
            "data_version" to JsonPrimitive(PortableData.VERSION),
            "personal_ratings" to JsonObject(ratings),
            "new_video_decisions" to JsonObject(decisions),
            "activity_log" to JsonObject(activity + ("entries" to JsonArray((activity["entries"].arrayValue() + record).takeLast(2000)))),
        ))
        id
    }

    suspend fun undo(id: String) = store.atomic {
        val operation = dao.operation(id) ?: error("这条操作已失效。")
        check(!operation.undone) { "这条操作已撤销。" }
        val changes = Json.parseToJsonElement(operation.changes).arrayValue().map { it.objectValue() }
        val ratings = domain("personal_ratings").objectValue().toMutableMap()
        val decisions = domain("new_video_decisions").objectValue().toMutableMap()
        for (change in changes) {
            val number = requireNotNull(change.string("carNum"))
            val row = dao.byNumbers(listOf(number)).firstOrNull()
            val current = row?.let { Json.parseToJsonElement(it.value) }
            check((current ?: JsonNull) == change["after"] && (ratings[number] ?: JsonNull) == change["ratingAfter"] &&
                (decisions[number] ?: JsonNull) == change["decisionAfter"]) { "作品已有更新，请先检查最新状态。" }
            val before = change["before"] as? JsonObject
            val rating = change["ratingBefore"] as? JsonObject
            val decision = change["decisionBefore"] as? JsonObject
            if (rating == null) ratings.remove(number) else ratings[number] = rating
            if (decision == null) decisions.remove(number) else decisions[number] = decision
            if (before != null) dao.putWork(workRow(before, rating?.number("rating")?.toInt(), row?.position ?: 0))
            else if (row != null) dao.deleteWork(row.position)
        }
        val activity = domain("activity_log").objectValue()
        val entries = activity["entries"].arrayValue().map { value ->
            val entry = value.objectValue()
            if (entry.string("id") != id) value
            else JsonObject(entry + mapOf(
                "undoAttemptedAt" to JsonPrimitive(Instant.now().toString()),
                "changes" to JsonArray(entry["changes"].arrayValue().map {
                    JsonObject(it.objectValue() + ("undoState" to JsonPrimitive("reverted")))
                }),
            ))
        }
        apply(mapOf(
            "personal_ratings" to JsonObject(ratings), "new_video_decisions" to JsonObject(decisions),
            "activity_log" to JsonObject(activity + ("entries" to JsonArray(entries))),
        ))
        dao.putOperation(operation.copy(undone = true))
    }

    suspend fun follow(actor: Actor, selected: Boolean) = store.atomic {
        val current = domain("favorite_actresses").arrayValue()
        val kept = current.filter { it.objectValue().string("starId") != actor.key }
        val next = if (selected) kept + buildJsonObject {
            put("starId", actor.key); put("name", actor.name); put("role", "actress")
            put("url", actor.source.origin + (if (actor.source == Source.JAVBUS) "/star/" else "/actors/") + actor.id)
            actor.cover?.let { put("coverUrl", it) }
            actor.classification?.let { put("actressType", it) }
            actor.heightCm?.let { put("jhsNativeHeightCm", it) }
            actor.cup?.let { put("jhsNativeCup", it) }
            put("newVideoList", JsonArray(emptyList()))
        } else kept
        store("favorite_actresses", JsonArray(next))
        store("data_version", JsonPrimitive(PortableData.VERSION))
    }

    suspend fun cacheNewVideos(actor: Actor, works: List<Work>) = store.atomic {
        val current = domain("favorite_actresses").arrayValue()
        val updated = current.map { value ->
            val row = value.objectValue()
            if (row.string("starId") != actor.key) return@map value
            val list = (works.filter { it.eligible }.map(Work::portableFields) + row["newVideoList"].arrayValue())
                .distinctBy { normalizeNumber(it.stringValue() ?: it.objectValue().string("carNum")) }.take(120)
            JsonObject(row + ("newVideoList" to JsonArray(list)))
        }
        if (updated != current) store("favorite_actresses", JsonArray(updated))
    }

    private fun decision(old: JsonElement?, action: String, until: String?, now: String) = buildJsonObject {
        put("action", action); put("until", until?.let(::JsonPrimitive) ?: JsonNull)
        put("createdAt", old.objectValue().string("createdAt") ?: now); put("updatedAt", now)
    }
}
