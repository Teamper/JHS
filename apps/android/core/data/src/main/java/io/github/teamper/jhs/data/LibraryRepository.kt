package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.database.StateService
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.database.sharedCandidates
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbTabs
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.*

data class RuleDraft(
    val title: List<String>,
    val review: List<String>,
    val numbers: List<String>,
    val actors: List<String>,
)

data class SheetPolicy(val manual: Boolean = false, val disabled: Set<String> = emptySet())

internal fun sheetPolicy(settings: JsonObject): SheetPolicy {
    val raw = settings["screenshotProviders"]
    val providers = raw.stringValue()?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() } ?: raw
    val disabled = providers.arrayValue().mapNotNull {
        val row = it.objectValue()
        row.string("id")?.uppercase()?.takeIf { row["enabled"] == JsonPrimitive(false) }
    }.toSet()
    return SheetPolicy(settings.string("enableLoadScreenShot") == "no" || settings["enableLoadScreenShot"] == JsonPrimitive(false) ||
        settings.string("screenshotMode") == "manual", disabled)
}

interface LibraryRepository {
    val javDbLinks: JavDbLinkStore? get() = null
    fun observeWorks(query: LibraryQuery, limits: Flow<Int> = flowOf(query.limit)): Flow<List<Work>>
    fun observeMatchingNumbers(query: LibraryQuery): Flow<List<String>> =
        observeWorks(query.copy(offset = 0, limit = Int.MAX_VALUE)).map { works ->
            works.filter(Work::eligible).mapNotNull(Work::number).distinct()
        }
    fun observeOverlay(works: List<Work>, hideBlocked: Boolean = true): Flow<List<Work>>
    val sheetPolicy: Flow<SheetPolicy> get() = flowOf(SheetPolicy())
    val defaultCloud: Flow<String?> get() = flowOf(null)
    val recent: Flow<List<Work>>
    val count: Flow<Int>
    val collections: Flow<Map<String, String>>
    val operations: Flow<List<OperationRow>>
    val history: Flow<LibraryHistory> get() = operations.map { libraryHistory(it, emptyMap()) }
    val rules: Flow<RuleDraft>
    suspend fun chooseCloud(site: String?)
    suspend fun recordVisit(work: Work)
    suspend fun edit(works: List<Work>, edit: WorkEdit): String?
    suspend fun commitBatch(batch: WorkBatch, change: BatchChange): String? {
        val current = when (batch) {
            is WorkBatch.Displayed -> batch.works
            is WorkBatch.Local -> observeWorks(batch.query.copy(offset = 0, limit = Int.MAX_VALUE)).first()
        }
        val works = batch.resolve(current.associateBy { it.number.orEmpty() })
        return when (change) {
            is BatchChange.Edit -> edit(works, change.edit)
            is BatchChange.Create -> createCollection(change.name, works)
        }
    }
    suspend fun undo(id: String)
    suspend fun createCollection(name: String, works: List<Work> = emptyList()): String?
    suspend fun renameCollection(id: String, name: String)
    suspend fun deleteCollection(id: String)
    suspend fun saveRules(rules: RuleDraft)
}

data class OfflinePolicy(val defaultCloud: String? = null, val fileSelection115: Boolean = false)

fun LibraryRepository.offlinePolicy() = if (this is HistoryLibrary) offlinePolicy
    else defaultCloud.map { OfflinePolicy(it) }

interface HistoryLibrary : LibraryRepository {
    val offlinePolicy: Flow<OfflinePolicy> get() = defaultCloud.map { OfflinePolicy(it) }
    suspend fun historyWork(number: String): Work?
    suspend fun removeVisit(url: String)
    suspend fun clearVisits()
}

internal fun newCollectionId() = "c" + UUID.randomUUID().toString().replace("-", "").take(31)

private const val RECENT = "jhs_native_recent"
private const val TITLE_RULES = "filter_keyword_title"
private const val REVIEW_RULES = "filter_keyword_review"
private const val WORK_RULES = "blacklist_car_list"
private const val ACTOR_RULES = "blacklist"

internal fun recentWithVisit(recent: JsonArray, work: Work): JsonArray {
    val url = work.url ?: return recent
    val (previous, others) = recent.partition { it.objectValue().string("url") == url }
    // A shared link opens with a numberless seed. Do not overwrite a known visit with its placeholder.
    val entry = previous.firstOrNull()?.takeIf { work.number == null } ?: work.portableFields()
    return JsonArray((listOf(entry) + others).take(12))
}

@OptIn(ExperimentalCoroutinesApi::class)
class RoomLibraryRepository(private val store: LibraryStore, private val state: StateService,
                            override val javDbLinks: JavDbLinkStore? = null) : HistoryLibrary {
    override val count = store.observeCount()
    override val operations = store.observeOperations()
    override val history = combine(operations, store.observeDomains("activity_log", "offline_history"), ::libraryHistory)
        .distinctUntilChanged()
    override val rules = store.observeDomains(TITLE_RULES, REVIEW_RULES, WORK_RULES, ACTOR_RULES).map { values ->
        RuleDraft(
            values[TITLE_RULES].arrayValue().mapNotNull { it.stringValue() },
            values[REVIEW_RULES].arrayValue().mapNotNull { it.stringValue() },
            values[WORK_RULES].arrayValue().mapNotNull { it.objectValue().string("carNum") },
            values[ACTOR_RULES].arrayValue().mapNotNull { it.objectValue().string("starId") },
        )
    }.distinctUntilChanged()

    override val sheetPolicy = store.observeDomain("setting").map { sheetPolicy(it.objectValue()) }.distinctUntilChanged()

    override val offlinePolicy = store.observeDomain("setting").map {
        val settings = it.objectValue()
        val site = when (settings.string("offlineProviderMode")) {
            "115" -> "one115".takeIf { settings.bool("enable115Offline") && !settings.bool("enable115OfflineFileSelection") }
            "123" -> "pan123".takeIf { settings.bool("enable123Offline") }
            else -> null
        }
        OfflinePolicy(site, settings.bool("enable115OfflineFileSelection"))
    }.distinctUntilChanged()
    override val defaultCloud = offlinePolicy.map { it.defaultCloud }.distinctUntilChanged()

    override suspend fun chooseCloud(site: String?) = store.atomic {
        require(site == null || site == "one115" || site == "pan123")
        val old = domain("setting").objectValue()
        check(site != "one115" || !old.bool("enable115OfflineFileSelection")) { "115 离线前需要选择文件，请保留每次询问。" }
        val changes = buildJsonObject {
            put("offlineProviderMode", when (site) { "one115" -> "115"; "pan123" -> "123"; else -> "ask" })
            if (site == "one115") put("enable115Offline", true)
            if (site == "pan123") put("enable123Offline", true)
        }
        apply(mapOf("setting" to JsonObject(old + changes), "data_version" to JsonPrimitive(PortableData.VERSION)))
    }

    override val recent = store.observeDomain(RECENT).map { value ->
        value.arrayValue().map { savedWork(it.objectValue()) }
    }.flatMapLatest { observeOverlay(it, hideBlocked = false) }.distinctUntilChanged()

    override val collections = combine(store.observeDomain("setting"), store.observeCollectionIds(), ::collectionNames)
        .distinctUntilChanged()

    override fun observeWorks(query: LibraryQuery, limits: Flow<Int>) = store.observeWorks(query, limits)

    override fun observeMatchingNumbers(query: LibraryQuery) = store.observeMatchingNumbers(query)

    override fun observeOverlay(works: List<Work>, hideBlocked: Boolean): Flow<List<Work>> = observeLocalOverlay(
        works, store.observeWorksByNumber(works.mapNotNull(Work::number).flatMap(::libraryNumberAliases)),
        if (hideBlocked) rules else flowOf(null),
    ).flowOn(Dispatchers.Default)

    override suspend fun recordVisit(work: Work) {
        if (work.url == null) return
        store.atomic {
            val recent = domain(RECENT).arrayValue()
            store(RECENT, recentWithVisit(recent, work))
        }
    }

    // A number-to-work map would silently pick the last duplicate, including ambiguous FC2 aliases.
    override suspend fun historyWork(number: String): Work? =
        historyNumber(number)?.let { store.sharedCandidates(listOf(it)).getValue(it).singleOrNull() }

    override suspend fun removeVisit(url: String) = store.atomic {
        val rows = domain(RECENT).arrayValue()
        val kept = rows.filterNot { it.objectValue().string("url") == url }
        if (kept.size != rows.size) store(RECENT, JsonArray(kept))
    }

    override suspend fun clearVisits() = store.store(RECENT, JsonArray(emptyList()))

    override suspend fun edit(works: List<Work>, edit: WorkEdit) = state.edit(works, edit)

    override suspend fun commitBatch(batch: WorkBatch, change: BatchChange) = store.atomic {
        val edit = when (change) {
            is BatchChange.Edit -> change.edit
            is BatchChange.Create -> {
                val id = newCollectionId()
                state.createCollection(id, change.name, emptyList())
                WorkEdit.Membership(id, true)
            }
        }
        val undo = when (batch) {
            is WorkBatch.Local -> state.editMatching(batch.query, batch.numbers, edit)
            is WorkBatch.Displayed -> {
                val works = batch.resolve(batch.works.associateBy { it.number.orEmpty() })
                state.edit(works, edit, batch = true)
            }
        }
        check(change !is BatchChange.Create || undo != null) { "没有可加入的作品。" }
        undo
    }

    override suspend fun undo(id: String) = state.undo(id)

    suspend fun acceptJavDbMark(work: Work, status: Status, score: Int?, authorized: suspend () -> Boolean): Boolean = store.atomic {
        val candidates = remoteCandidates(requireNotNull(work.number))
        val current = candidates.singleOrNull()
        if (!authorized() || candidates.size > 1 || current?.eligible == false ||
            (current != null && JavDbTabs.supports(current) && current.id != work.id) ||
            ((current?.flags ?: 0) and status.bit) != (work.flags and status.bit) ||
            (status == Status.WATCHED && current?.personalRating != work.personalRating)) return@atomic false
        // Do not feed a verified remote change back through the local gesture / ticket path.
        val target = listOf(work.copy(number = current?.number ?: work.number))
        state.edit(target, WorkEdit.Flag(status, true))
        if (status == Status.WATCHED) state.edit(target, WorkEdit.Rating(requireNotNull(score)))
        if (!authorized()) throw CatalogAccessRequired("javdb")
        true
    }

    override suspend fun createCollection(name: String, works: List<Work>) =
        state.createCollection(newCollectionId(), name, works)

    override suspend fun renameCollection(id: String, name: String) = state.renameCollection(id, name)
    override suspend fun deleteCollection(id: String) = state.deleteCollection(id)

    override suspend fun saveRules(rules: RuleDraft) = store.atomic {
        val oldNumbers = domain(WORK_RULES).arrayValue().associateBy { it.objectValue().string("carNum") }
        val oldActors = domain(ACTOR_RULES).arrayValue().associateBy { it.objectValue().string("starId") }
        apply(mapOf(
            TITLE_RULES to JsonArray(rules.title.map(::JsonPrimitive)),
            REVIEW_RULES to JsonArray(rules.review.map(::JsonPrimitive)),
            WORK_RULES to JsonArray(rules.numbers.mapNotNull(::normalizeNumber).distinct().map {
                oldNumbers[it] ?: buildJsonObject { put("carNum", it) }
            }),
            ACTOR_RULES to JsonArray(rules.actors.filter { it.matches(Regex("[A-Za-z0-9_:-]{1,72}")) }.map {
                oldActors[it] ?: buildJsonObject { put("starId", it); put("name", it) }
            }),
        ))
    }
}

private class BlockedWorks(rules: RuleDraft) {
    private val numbers = rules.numbers.mapNotNull(::normalizeNumber).toSet()
    private val actors = rules.actors.toSet()
    private val titles = rules.title.filter(String::isNotBlank)

    fun matches(work: Work, keys: List<String>) = keys.any(numbers::contains) || work.cast.any { it.key in actors } ||
        titles.any { work.title.contains(it, ignoreCase = true) }
}

internal fun observeLocalOverlay(
    works: List<Work>,
    states: Flow<Map<String, Work>>,
    rules: Flow<RuleDraft?>,
): Flow<List<Work>> {
    if (works.isEmpty()) return flowOf(emptyList())
    // Aliases and normalized rules outlive a single mark. Only the saved states change with it.
    val entries = works.map { it to it.number?.let(::libraryNumberAliases).orEmpty() }
    val blocking = rules.map { ruleset -> ruleset?.let(::BlockedWorks) }
    return combine(states, blocking) { saved, ruleset ->
        entries.mapNotNull { (work, keys) ->
            val local = keys.firstNotNullOfOrNull { saved[it] }
            // A null rule set is the unfiltered overlay used by detail and history.
            if (ruleset != null && ((local?.flags ?: 0) and Status.BLOCKED.bit != 0 ||
                ruleset.matches(work, keys))) return@mapNotNull null
            work.copy(number = local?.number ?: work.number, flags = local?.flags ?: 0, note = local?.note.orEmpty(),
                personalRating = local?.personalRating, collections = local?.collections.orEmpty())
        }
    }.distinctUntilChanged()
}
