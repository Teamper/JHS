package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.database.sharedCandidates
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.SHARE_ITEM_LIMIT
import io.github.teamper.jhs.parsers.sharedNumber
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonElement

internal fun collectionNames(setting: JsonElement?, ids: List<String>): Map<String, String> {
    val names = setting.objectValue()["jhsNativeCollections"].objectValue().mapNotNull { (id, value) ->
        value.stringValue()?.let { id to it }
    }.toMap()
    return (ids.associateWith { names[it] ?: it } + names).filterKeys(::validCollectionId)
}

data class SharedItem(val number: String, val local: Work? = null, val ambiguous: Boolean = false) {
    val selectable get() = !ambiguous && local?.eligible != false
}

data class SharedPreview(val items: List<SharedItem>, val collections: Map<String, String>)

sealed interface SharedAction {
    data class Mark(val status: Status) : SharedAction
    data class Join(val id: String, val name: String) : SharedAction
    data class Create(val name: String) : SharedAction
}

data class SharedResult(val added: Int, val updated: Int, val unchanged: Int, val undo: String?)

interface ShareRepository {
    suspend fun preview(numbers: List<String>): SharedPreview
    suspend fun apply(items: List<SharedItem>, action: SharedAction): SharedResult
    suspend fun undo(id: String)
}

class SharedLibrary(
    private val store: LibraryStore,
    private val library: LibraryRepository,
    private val initialize: suspend () -> Unit,
) : ShareRepository {
    private suspend fun resolve(numbers: List<String>): List<SharedItem> {
        require(numbers.size in 1..SHARE_ITEM_LIMIT && numbers.distinct().size == numbers.size &&
            numbers.all { sharedNumber(it) == it })
        return store.sharedCandidates(numbers).map { (number, candidates) ->
            SharedItem(number, candidates.singleOrNull(), candidates.size > 1)
        }
    }

    private suspend fun lists() = collectionNames(store.domain("setting"), store.collectionIds())

    override suspend fun preview(numbers: List<String>) = SharedPreview(resolve(numbers), lists())

    override suspend fun apply(items: List<SharedItem>, action: SharedAction): SharedResult {
        initialize()
        // Same writer transaction for validation and the ordinary StateService edit. One audit
        // entry and one undo cover the whole selection, even when more than 75 items are selected.
        return store.atomic {
            val current = resolve(items.map { it.number })
            check(current == items && current.all { it.selectable } &&
                (action !is SharedAction.Join || lists()[action.id] == action.name)) {
                "作品已有更新，请先检查最新状态。"
            }
            library.editSharedItems(current, action)
        }
    }

    override suspend fun undo(id: String) = library.undo(id)
}

// Deliberately bypass single-gesture linking, including for a selection of one.
internal suspend fun LibraryRepository.editSharedItems(items: List<SharedItem>, action: SharedAction): SharedResult {
    val changed = items.filter { item ->
        when (action) {
            is SharedAction.Mark -> (item.local?.flags ?: 0) and action.status.bit == 0
            is SharedAction.Join -> action.id !in item.local?.collections.orEmpty()
            is SharedAction.Create -> true
        }
    }
    if (changed.isEmpty()) return SharedResult(0, 0, items.size, null)
    val works = changed.map { it.local ?: Work(it.number, sourceOf(null, it.number), it.number, it.number) }
    val undo = when (action) {
        is SharedAction.Mark -> edit(works, WorkEdit.Flag(action.status, true))
        is SharedAction.Join -> edit(works, WorkEdit.Membership(action.id, true))
        is SharedAction.Create -> createCollection(action.name, works)
    }
    checkNotNull(undo)
    currentCoroutineContext().ensureActive()
    val added = changed.count { it.local == null || it.local.ratingOnly }
    return SharedResult(added, changed.size - added, items.size - changed.size, undo)
}
