package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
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

data class LibraryImportResult(
    val created: Int, val updated: Int, val unchanged: Int, val skipped: Int, val newLists: Int,
)

private val shortFc2 = Regex("FC2-[0-9]+")
private val longFc2 = Regex("FC2-PPV-[0-9]+")

fun libraryNumberAliases(number: String): List<String> = when {
    number.matches(longFc2) -> listOf(number, number.replaceFirst("FC2-PPV-", "FC2-"))
    number.matches(shortFc2) -> listOf(number, number.replaceFirst("FC2-", "FC2-PPV-"))
    else -> listOf(number)
}

internal fun mergeAccountWork(before: JsonObject?, incoming: Work, time: String): JsonObject {
    val seed = before ?: JsonObject(incoming.portableFields() + ("createDate" to JsonPrimitive(time)))
    val flags = recordFlags(seed)
    val merged = flags or (incoming.flags and (Status.FAVORITE.bit or Status.WATCHED.bit))
    val changes = mutableMapOf<String, JsonElement>()
    if (before != null) {
        val metadata = incoming.portableFields()
        for (key in listOf("url", "coverUrl", "publishTime", "actorNames")) {
            if (key !in before) metadata[key]?.let { changes[key] = it }
        }
        if (before.string("title").isNullOrBlank() && before.string("names").isNullOrBlank()) {
            changes["title"] = JsonPrimitive(incoming.title)
        }
    }
    if (before == null || flags != merged) {
        val updated = writeFlags(seed, merged)
        changes["stateFlags"] = JsonObject(seed["stateFlags"].objectValue() + updated["stateFlags"].objectValue())
        changes["status"] = updated.getValue("status")
    }
    // A false membership is an explicit local removal and must survive repeated imports.
    val members = seed["collectionMembership"].objectValue()
    val additions = incoming.collections.filterNot(members::containsKey)
    if (additions.isNotEmpty()) changes["collectionMembership"] = JsonObject(members + additions.associateWith { JsonPrimitive(true) })
    if (changes.isEmpty()) return seed
    changes["updateDate"] = JsonPrimitive(time)
    return JsonObject(seed + changes)
}

class StateService(private val store: LibraryStore) {
    /** Network reads have finished. Re-read local state under the writer lock, then commit all or nothing. */
    suspend fun importLibrary(works: Collection<Work>, collections: Map<String, String>,
                              checkSession: suspend () -> Unit): LibraryImportResult = store.atomic {
        checkSession()
        PortableData.version(buildJsonObject { domain("data_version")?.let { put("data_version", it) } })
        val settings = domain("setting").objectValue()
        val names = settings["jhsNativeCollections"].objectValue()
        val newLists = collections.filterKeys { it !in names }
        require(collections.all { (id, name) -> validCollectionId(id) && name.isNotBlank() && name.length <= 80 })
        val ratings = domain("personal_ratings").objectValue()
        val time = Instant.now().toString()
        var created = 0
        var updated = 0
        var unchanged = 0
        var skipped = 0
        val seen = hashSetOf<String>()
        for (batch in works.chunked(250)) {
            currentCoroutineContext().ensureActive()
            val rows = dao.byNumbers(batch.flatMap { libraryNumberAliases(requireNotNull(it.number)) }.distinct()).groupBy { it.number }
            for (work in batch) {
                val number = requireNotNull(work.number)
                require(work.eligible && eligibleNumber(number) && normalizeNumber(number) == number &&
                    work.collections.all(collections::containsKey))
                val keys = libraryNumberAliases(number)
                require(keys.all(seen::add))
                val candidates = keys.flatMap { rows[it].orEmpty() }
                val row = candidates.singleOrNull()
                val before = row?.let { Json.parseToJsonElement(it.value).jsonObject }
                if (candidates.size > 1 || before?.get("stateEligibility").objectValue()["eligible"] == JsonPrimitive(false)) {
                    skipped++
                    continue
                }
                val key = row?.number ?: keys.firstOrNull(ratings::containsKey) ?: number
                val merged = mergeAccountWork(before, work.copy(number = key), time)
                if (before == merged) {
                    unchanged++
                    continue
                }
                dao.putWork(workRow(merged, ratings[key].objectValue().number("rating")?.toInt(), row?.position ?: 0))
                if (before == null) created++ else updated++
            }
        }
        if (newLists.isNotEmpty()) {
            val updatedNames = JsonObject(names + newLists.mapValues { JsonPrimitive(it.value) })
            store("setting", JsonObject(settings + ("jhsNativeCollections" to updatedNames)))
        }
        if (created + updated + newLists.size > 0) store("data_version", JsonPrimitive(PortableData.VERSION))
        checkSession()
        currentCoroutineContext().ensureActive()
        LibraryImportResult(created, updated, unchanged, skipped, newLists.size)
    }

    suspend fun createCollection(id: String, name: String, works: List<Work>): String? = store.atomic {
        check(!hasCollection(id)) { "清单已存在。" }
        setCollectionName(id, name)
        if (works.isEmpty()) null
        else checkNotNull(edit(works, WorkEdit.Membership(id, true))) { "没有可加入的作品。" }
    }

    suspend fun renameCollection(id: String, name: String) = store.atomic {
        check(hasCollection(id)) { "清单已不存在。" }
        setCollectionName(id, name)
    }

    suspend fun deleteCollection(id: String) = store.atomic {
        require(validCollectionId(id)) { "清单标识无效。" }
        val now = Instant.now().toString()
        // Remove only this membership, including imported read-only rows. A false
        // value is the same explicit V4 removal used by ordinary membership edits.
        for (row in collectionMembers(id)) {
            val old = Json.parseToJsonElement(row.value).objectValue()
            val members = old["collectionMembership"].objectValue() + (id to JsonPrimitive(false))
            val updated = JsonObject(old + mapOf("collectionMembership" to JsonObject(members), "updateDate" to JsonPrimitive(now)))
            dao.putWork(workRow(updated, row.rating, row.position))
        }
        setCollectionName(id, null)
    }

    private suspend fun LibraryStore.hasCollection(id: String) =
        id in domain("setting").objectValue()["jhsNativeCollections"].objectValue() || id in collectionIds()

    private suspend fun LibraryStore.setCollectionName(id: String, name: String?) {
        require(validCollectionId(id)) { "清单标识无效。" }
        val settings = domain("setting").objectValue()
        val names = settings["jhsNativeCollections"].objectValue().toMutableMap()
        if (name == null) names.remove(id)
        else {
            val label = name.trim()
            require(label.length in 1..80) { "请输入清单名称。" }
            names[id] = JsonPrimitive(label)
        }
        apply(mapOf(
            "setting" to JsonObject(settings + ("jhsNativeCollections" to JsonObject(names))),
            "data_version" to JsonPrimitive(PortableData.VERSION),
        ))
    }

    suspend fun edit(works: List<Work>, edit: WorkEdit, batch: Boolean = false): String? {
        val chosen = works.filter { it.eligible && eligibleNumber(it.number) }.distinctBy { it.number }
            .associateBy { requireNotNull(it.number) }
        return editNumbers(chosen.keys.toList(), edit, batch, chosen::getValue)
    }

    suspend fun editMatching(query: LibraryQuery, numbers: List<String>, edit: WorkEdit): String? = store.atomic {
        require(numbers.isNotEmpty() && numbers.toSet().size == numbers.size)
        require(edit is WorkEdit.Flag || edit is WorkEdit.Membership || edit == WorkEdit.Remove)
        // Check the frozen subset under the writer lock. Never expand it or resurrect vanished targets.
        check(matchingNumbers(query).toHashSet().containsAll(numbers)) { "作品已有更新，请先检查最新状态。" }
        editNumbers(numbers, edit, batch = true) { number ->
            // Only standalone ratings need a seed. Saved rows go straight from V4 JSON to the patch.
            Work(number, sourceOf(null, number), number, number, ratingOnly = true)
        }
    }

    private suspend fun editNumbers(chosen: List<String>, edit: WorkEdit, batch: Boolean,
                                    seedWork: (String) -> Work): String? = store.atomic {
        if (edit is WorkEdit.Membership) require(validCollectionId(edit.collection)) { "清单标识无效。" }
        if (chosen.isEmpty()) return@atomic null
        val rows = chosen.chunked(500).flatMap { dao.byNumbers(it) }
        val existing = rows.associateBy { it.number }
        if (batch) {
            check(existing.size == rows.size) { "片库中存在多条同番号记录，请先核对。" }
            check(edit !is WorkEdit.Membership || hasCollection(edit.collection)) { "作品已有更新，请先检查最新状态。" }
        }
        val ratings = domain("personal_ratings").objectValue().toMutableMap()
        val decisions = domain("new_video_decisions").objectValue().toMutableMap()
        val now = Instant.now()
        val time = now.toString()
        val changes = mutableListOf<JsonObject>()
        for (number in chosen) {
            currentCoroutineContext().ensureActive()
            val previousRow = existing[number]
            val before = previousRow?.let { Json.parseToJsonElement(it.value).objectValue() }
            if (batch) {
                check(before?.get("stateEligibility").objectValue()["eligible"] != JsonPrimitive(false)) {
                    "作品已有更新，请先检查最新状态。"
                }
                // A negative edit must not promote a standalone rating or seed an empty online work.
                if (edit is WorkEdit.Flag && ((previousRow?.flags ?: 0) and edit.status.bit != 0) == edit.enabled) continue
                if (edit is WorkEdit.Membership &&
                    before?.get("collectionMembership").objectValue().bool(edit.collection) == edit.enabled) continue
            }
            val oldRating = ratings[number]
            val oldDecision = decisions[number]
            val seed = before ?: writeFlags(
                JsonObject(seedWork(number).portableFields() + ("createDate" to JsonPrimitive(time))),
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
                    when {
                        before == null && oldRating != null && edit.note.isNullOrBlank() -> null
                        edit.note == null -> seed
                        else -> JsonObject(seed + ("remark" to JsonPrimitive(edit.note)))
                    }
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
                put("fields", JsonArray(changedWorkFields(before, saved).map(::JsonPrimitive)))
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
        val rows = changes.map { requireNotNull(it.string("carNum")) }.chunked(500).flatMap { dao.byNumbers(it) }
        val indexed = rows.associateBy { it.number }
        check(indexed.size == rows.size) { "片库中存在多条同番号记录，请先核对。" }
        for (change in changes) {
            currentCoroutineContext().ensureActive()
            val number = requireNotNull(change.string("carNum"))
            val row = indexed[number]
            val current = row?.let { Json.parseToJsonElement(it.value).objectValue() }
            val restored = undoWork(change["before"] as? JsonObject, change["after"] as? JsonObject, current)
            undoDomain(change, "rating", ratings, number)
            undoDomain(change, "decision", decisions, number)
            if (restored != current) {
                if (restored != null) dao.putWork(workRow(restored, ratings[number].objectValue().number("rating")?.toInt(), row?.position ?: 0))
                else if (row != null) dao.deleteWork(row.position)
            }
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
        val next = if (selected) mergeFollowedActors(current, listOf(actor))
            else JsonArray(current.filterNot { it.objectValue().followKey() == actor.key })
        if (next != current) {
            store("favorite_actresses", next)
            store("data_version", JsonPrimitive(PortableData.VERSION))
        }
    }

    suspend fun importActors(actors: List<Actor>, checkSession: suspend () -> Unit): Int = store.atomic {
        require(actors.all { it.source == Source.JAVDB })
        val current = domain("favorite_actresses").arrayValue()
        val next = mergeFollowedActors(current, actors)
        checkSession()
        if (next != current) {
            store("favorite_actresses", next)
            store("data_version", JsonPrimitive(PortableData.VERSION))
        }
        checkSession()
        next.size - current.size
    }

    suspend fun cacheNewVideos(actor: Actor, works: List<Work>) = store.atomic {
        val current = domain("favorite_actresses").arrayValue()
        val updated = current.map { value ->
            val row = value.objectValue()
            if (row.followKey() != actor.key) return@map value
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

// Older JavBus backups can contain a bare starId. Keep that namespace separate from JavDB.
private fun JsonObject.followKey(): String? {
    val id = (this["starId"] as? JsonPrimitive)?.contentOrNull ?: return null
    return if (!id.startsWith("javbus:") && string("url")?.contains("javbus") == true) "javbus:$id" else id
}

internal fun mergeFollowedActors(current: JsonArray, actors: List<Actor>): JsonArray {
    val additions = actors.associateByTo(linkedMapOf(), Actor::key)
    fun record(actor: Actor) = buildJsonObject {
        put("starId", actor.key); put("name", actor.name); put("role", "actress")
        put("url", actor.source.origin + (if (actor.source == Source.JAVBUS) "/star/" else "/actors/") + actor.id)
        actor.cover?.let { put("coverUrl", it) }
        actor.classification?.let { put("actressType", it) }
        actor.heightCm?.let { put("jhsNativeHeightCm", it) }
        actor.cup?.let { put("jhsNativeCup", it) }
        put("newVideoList", JsonArray(emptyList()))
    }
    val kept = current.map { value ->
        val row = value.objectValue()
        val actor = additions.remove(row.followKey()) ?: return@map value
        JsonObject(record(actor) + row)
    }
    return JsonArray(kept + additions.values.map(::record))
}
