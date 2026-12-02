package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.database.StateService
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.*
import java.util.UUID
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.*

data class RuleDraft(
    val title: List<String>,
    val review: List<String>,
    val numbers: List<String>,
    val actors: List<String>,
)

interface LibraryRepository {
    fun observeWorks(query: LibraryQuery): Flow<List<Work>>
    fun observeOverlay(works: List<Work>, hideBlocked: Boolean = true): Flow<List<Work>>
    val recent: Flow<List<Work>>
    val count: Flow<Int>
    val collections: Flow<Map<String, String>>
    val operations: Flow<List<OperationRow>>
    val rules: Flow<RuleDraft>
    suspend fun recordVisit(work: Work)
    suspend fun edit(works: List<Work>, edit: WorkEdit): String?
    suspend fun undo(id: String)
    suspend fun createCollection(name: String)
    suspend fun saveRules(rules: RuleDraft)
}

private const val RECENT = "jhs_native_recent"
private const val TITLE_RULES = "filter_keyword_title"
private const val REVIEW_RULES = "filter_keyword_review"
private const val WORK_RULES = "blacklist_car_list"
private const val ACTOR_RULES = "blacklist"

@OptIn(ExperimentalCoroutinesApi::class)
class RoomLibraryRepository(private val store: LibraryStore, private val state: StateService) : LibraryRepository {
    override val count = store.observeCount()
    override val operations = store.observeOperations()
    override val rules = store.observeDomains(TITLE_RULES, REVIEW_RULES, WORK_RULES, ACTOR_RULES).map { values ->
        RuleDraft(
            values[TITLE_RULES].arrayValue().mapNotNull { it.stringValue() },
            values[REVIEW_RULES].arrayValue().mapNotNull { it.stringValue() },
            values[WORK_RULES].arrayValue().mapNotNull { it.objectValue().string("carNum") },
            values[ACTOR_RULES].arrayValue().mapNotNull { it.objectValue().string("starId") },
        )
    }.distinctUntilChanged()

    override val recent = store.observeDomain(RECENT).map { value ->
        value.arrayValue().map { savedWork(it.objectValue()) }
    }.flatMapLatest { observeOverlay(it, hideBlocked = false) }.distinctUntilChanged()

    override val collections = combine(store.observeDomain("setting"), store.observeCollectionIds()) { setting, ids ->
        val names = setting.objectValue()["jhsNativeCollections"].objectValue().mapNotNull { (id, value) ->
            value.stringValue()?.let { id to it }
        }.toMap()
        ids.associateWith { names[it] ?: it } + names
    }.distinctUntilChanged()

    override fun observeWorks(query: LibraryQuery) = store.observeWorks(query)

    override fun observeOverlay(works: List<Work>, hideBlocked: Boolean): Flow<List<Work>> = observeLocalOverlay(
        works, store.observeWorksByNumber(works.mapNotNull(Work::number)),
        if (hideBlocked) rules else flowOf(null),
    )

    override suspend fun recordVisit(work: Work) {
        if (work.url == null) return
        store.atomic {
            val recent = domain(RECENT).arrayValue()
            val rest = recent.filter { it.objectValue().string("url") != work.url }
            store(RECENT, JsonArray((listOf(work.portableFields()) + rest).take(12)))
        }
    }

    override suspend fun edit(works: List<Work>, edit: WorkEdit) = state.edit(works, edit)
    override suspend fun undo(id: String) = state.undo(id)

    override suspend fun createCollection(name: String) {
        val label = name.trim()
        require(label.isNotEmpty() && label.length <= 80) { "请输入清单名称。" }
        store.atomic {
            val settings = domain("setting").objectValue()
            val collections = settings["jhsNativeCollections"].objectValue() + (UUID.randomUUID().toString() to JsonPrimitive(label))
            store("setting", JsonObject(settings + ("jhsNativeCollections" to JsonObject(collections))))
        }
    }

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

internal fun observeLocalOverlay(
    works: List<Work>,
    states: Flow<Map<String, Work>>,
    rules: Flow<RuleDraft?>,
): Flow<List<Work>> {
    if (works.isEmpty()) return flowOf(emptyList())
    return combine(states, rules) { saved, ruleset ->
        val blockedNumbers = ruleset?.numbers.orEmpty().toSet()
        val blockedActors = ruleset?.actors.orEmpty().toSet()
        val blockedTitles = ruleset?.title.orEmpty()
        works.mapNotNull { work ->
            if (work.number in blockedNumbers || work.cast.any { it.key in blockedActors } ||
                blockedTitles.any { work.title.contains(it, ignoreCase = true) }) return@mapNotNull null
            val local = saved[work.number]
            work.copy(flags = local?.flags ?: 0, note = local?.note.orEmpty(),
                personalRating = local?.personalRating, collections = local?.collections.orEmpty())
        }
    }.distinctUntilChanged()
}
