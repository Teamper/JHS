package io.github.teamper.jhs.library

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.LibraryCategory
import io.github.teamper.jhs.data.LibraryMetadataEnricher
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.LibraryShelfStore
import io.github.teamper.jhs.data.LibraryShelves
import io.github.teamper.jhs.data.LibraryTab
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.data.SmartView
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal const val PAGE_SIZE = 60

typealias Shelf = LibraryCategory

internal val LibraryQuery.selectedShelf: Shelf?
    get() = if (collection != null || rated || unrated) null else Shelf.entries.firstOrNull {
        flags == it.required && excludedFlags == it.excluded
    }

data class LibraryPageResult(
    val works: List<Work> = emptyList(),
    val loading: Boolean = true,
    val error: String? = null,
    val hasMore: Boolean = false,
    // Selection, quick actions and edits always use the original works.
    val cards: Map<Work, Work> = emptyMap(),
) {
    internal val countLabel: String?
        get() = when {
            loading || error != null -> null
            hasMore -> "${works.size}+"
            else -> works.size.toString()
        }
}

data class LibraryUiState(
    val query: LibraryQuery = LibraryQuery(),
    val result: LibraryPageResult = LibraryPageResult(),
    val collections: Map<String, String> = emptyMap(),
    val compact: Boolean = false,
    val refreshing: Boolean = false,
    val total: Int? = null,
    val shelves: LibraryShelves = LibraryShelves(),
    val activeView: SmartView? = null,
    val draft: ShelfDraft? = null,
) {
    val selectedTab get() = activeView ?: query.selectedShelf
}

sealed interface LibraryUiEvent {
    data class Choose(val shelf: LibraryTab) : LibraryUiEvent
    sealed interface Filter : LibraryUiEvent
    data class Search(val value: String) : Filter
    data class ToggleStatus(val flag: Int, val exclude: Boolean = false) : Filter
    data class Collection(val id: String?) : Filter
    data class Rating(val rated: Boolean?) : Filter
    data class Sort(val value: LibrarySort) : Filter
    data object Reset : Filter
    data class Viewport(val rows: List<Work>) : LibraryUiEvent
    data object More : LibraryUiEvent
    data object Refresh : LibraryUiEvent
}

internal fun LibraryQuery.filtered(event: LibraryUiEvent.Filter, listId: String? = null): LibraryQuery = when (event) {
    is LibraryUiEvent.Search -> copy(text = event.value)
    is LibraryUiEvent.ToggleStatus -> if (event.exclude)
        copy(excludedFlags = excludedFlags xor event.flag, flags = flags and event.flag.inv())
    else copy(flags = flags xor event.flag, excludedFlags = excludedFlags and event.flag.inv())
    is LibraryUiEvent.Collection -> copy(collection = listId ?: event.id)
    is LibraryUiEvent.Rating -> copy(rated = event.rated == true, unrated = event.rated == false)
    is LibraryUiEvent.Sort -> copy(sort = event.value)
    LibraryUiEvent.Reset -> LibraryQuery(text = text, collection = listId)
}.copy(limit = PAGE_SIZE)

internal fun LibraryQuery.missingCollection(collections: Map<String, String>) =
    collection != null && collection !in collections

sealed interface ShelfEvent : LibraryUiEvent {
    data object Manage : ShelfEvent
    data object Create : ShelfEvent
    data class Move(val id: String, val position: Int) : ShelfEvent
    data class Edit(val id: String) : ShelfEvent
    data class Name(val text: String) : ShelfEvent
    data class Filter(val value: LibraryUiEvent.Filter) : ShelfEvent
    data object UseCurrent : ShelfEvent
    data object Delete : ShelfEvent
    data object Back : ShelfEvent
    data object Save : ShelfEvent
}

data class ShelfDraft(
    val original: LibraryShelves,
    val tabs: List<LibraryTab> = original.tabs,
    val editor: SmartView? = null,
    val direct: Boolean = false,
    val saving: Boolean = false,
    val error: String? = null,
) {
    internal fun move(id: String, position: Int): ShelfDraft {
        val from = tabs.indexOfFirst { it.id == id }
        if (from <= 0 || position !in 1..tabs.lastIndex) return this
        return copy(tabs = tabs.toMutableList().apply { add(position, removeAt(from)) })
    }

    internal fun accept(view: SmartView): ShelfDraft {
        val updated = view.copy(label = view.label.trim())
        val index = tabs.indexOfFirst { it.id == updated.id }
        return copy(editor = null, tabs = tabs.toMutableList().apply {
            if (index == -1) add(1, updated) else this[index] = updated
        })
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryViewModel(
    private val saved: SavedStateHandle,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    private val notify: (Notice) -> Unit,
    private val shelfStore: LibraryShelfStore? = null,
    private val metadata: LibraryMetadataEnricher? = null,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    val listId: String? = saved["listId"]
    private val query = MutableStateFlow(LibraryQuery(
        text = saved["search"] ?: "", flags = saved["flags"] ?: 0, collection = listId ?: saved["collection"],
        excludedFlags = saved["excludedFlags"] ?: 0,
        unrated = saved["unrated"] ?: false, rated = saved["rated"] ?: false,
        sort = LibrarySort.entries.find { it.name == saved.get<String>("sort") } ?: LibrarySort.RECENT,
        limit = saved["limit"] ?: PAGE_SIZE,
    ))
    private val activeId = MutableStateFlow(saved.get<String>("smartView"))
    private val draft = MutableStateFlow<ShelfDraft?>(null)
    private val shelves = shelfStore?.takeIf { listId == null }?.values ?: flowOf(LibraryShelves())
    private val revision = MutableStateFlow(0)
    private val refreshing = MutableStateFlow(false)
    // A repeated viewport notification may arrive after a failed lookup's cooldown expired.
    private class Viewport(val rows: List<Work>)
    private val viewport = MutableStateFlow(Viewport(emptyList()))
    private val cards = MutableStateFlow(emptyMap<Work, Work>())

    init {
        if (metadata != null) viewModelScope.launch {
            metadata.sessions.collectLatest { observeViewport(metadata) }
        }
    }

    private suspend fun observeViewport(metadata: LibraryMetadataEnricher): Unit = coroutineScope {
        cards.value = emptyMap()
        val jobs = mutableMapOf<Work, Job>()
        combine(viewport, revision, ::Pair).collect { (visible, _) ->
            val wanted = visible.rows.toSet()
            for (row in jobs.keys - wanted) jobs.remove(row)?.cancel()
            cards.update { current -> current.filterKeys { it in wanted } }
            for (row in wanted) {
                if (row in jobs || cards.value[row]?.let(metadata::complete) == true) continue
                val job = launch(start = CoroutineStart.LAZY) {
                    try {
                        fun show(display: Work) = cards.update { it + (row to display) }
                        metadata.enrich(row, ::show)?.let(::show)
                    } finally {
                        jobs.remove(row, coroutineContext[Job])
                    }
                }
                jobs[row] = job
                job.start()
            }
        }
    }

    private val criteria = query.map { it.copy(limit = PAGE_SIZE) }.distinctUntilChanged()
    private val result = combine(criteria, revision, ::Pair).flatMapLatest { (current, version) ->
        flow {
            if (!refreshing.value) emit(current to LibraryPageResult())
            if (current.text.isNotBlank()) delay(120)
            val limits = query.filter { it.copy(limit = PAGE_SIZE) == current }.map { it.limit + 1 }.distinctUntilChanged()
            library.observeWorks(current, limits).collect { rows ->
                val size = query.value.limit
                // Desktop number-only imports can all point at /search?q=... and share the id "search".
                val works = rows.take(size).map { row ->
                    if (row.id == "search" && row.number != null) row.copy(id = requireNotNull(row.number)) else row
                }
                emit(current to LibraryPageResult(works, loading = false, hasMore = rows.size > size))
                if (version == revision.value) refreshing.value = false
            }
        }.catch {
            emit(current to LibraryPageResult(loading = false, error = operationError(it, "片库读取失败。")))
            if (version == revision.value) refreshing.value = false
        }
    }

    private val collections = library.collections.onEach { names ->
        val selection = actions.selection.value
        if (selection.active && selection.query?.missingCollection(names) == true) actions.clear()
    }
    private val listing = combine(query, result, collections, preferences.values, refreshing) { query, page, collections, prefs, updating ->
        val result = when {
            listId == null && query.missingCollection(collections) -> LibraryPageResult(loading = false)
            page.first == query.copy(limit = PAGE_SIZE) -> page.second
            else -> LibraryPageResult()
        }
        LibraryUiState(query, result, collections, prefs.compact, updating)
    }
    val state = combine(listing, library.count, shelves, activeId, draft) { state, total, savedTabs, id, changes ->
        val view = savedTabs.tabs.firstOrNull { it.id == id } as? SmartView
        state.copy(total = total, shelves = savedTabs, draft = changes,
            activeView = view?.takeIf { it.query == state.query.copy(limit = PAGE_SIZE) })
    }
        .combine(cards) { state, overrides -> state.copy(result = state.result.copy(cards = overrides)) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, LibraryUiState(query.value))

    fun onEvent(event: LibraryUiEvent) {
        val old = query.value
        when (event) {
            is ShelfEvent -> if (listId == null && shelfStore != null && draft.value?.saving != true) editShelves(event)
            is LibraryUiEvent.Choose -> when (val tab = event.shelf) {
                is SmartView -> if (listId == null && tab in state.value.shelves.tabs) select(tab.query, tab.id)
                is Shelf -> {
                    val base = if (activeId.value == null) old else LibraryQuery()
                    select(LibraryQuery(text = base.text, collection = listId, flags = tab.required,
                        excludedFlags = tab.excluded, sort = base.sort))
                }
            }
            is LibraryUiEvent.Filter -> {
                val next = old.filtered(event, listId)
                if (next != old) select(next)
            }
            is LibraryUiEvent.Viewport -> viewport.value = Viewport(event.rows)
            LibraryUiEvent.More -> select(old.copy(limit = old.limit + PAGE_SIZE), activeId.value)
            LibraryUiEvent.Refresh -> {
                if (refreshing.value || state.value.result.loading) return
                metadata?.clearFailures()
                refreshing.value = true
                revision.update { it + 1 }
            }
        }
    }

    private fun select(next: LibraryQuery, viewId: String? = null) {
        saved["smartView"] = viewId
        activeId.value = viewId
        if (next == query.value) return
        // Retire the previous filter before a delayed or debounced page reaches the UI.
        actions.showPage(next, emptyList())
        saved["search"] = next.text
        saved["flags"] = next.flags
        saved["excludedFlags"] = next.excludedFlags
        saved["collection"] = next.collection
        saved["unrated"] = next.unrated
        saved["rated"] = next.rated
        saved["sort"] = next.sort.name
        saved["limit"] = next.limit
        query.value = next
    }

    private fun editShelves(event: ShelfEvent) {
        val current = draft.value
        val initial = state.value.shelves
        if (current == null && (initial.error != null || state.value.total == null ||
                event !is ShelfEvent.Edit && event != ShelfEvent.Create && event != ShelfEvent.Manage)) return
        val pending = current?.copy(error = null) ?: ShelfDraft(initial, direct = event != ShelfEvent.Manage)
        val view = pending.editor
        val criteria = query.value.copy(limit = PAGE_SIZE)
        draft.value = when (event) {
            ShelfEvent.Manage -> pending
            ShelfEvent.Create -> pending.copy(editor = SmartView(query = criteria))
            is ShelfEvent.Edit -> pending.copy(editor = pending.tabs.firstOrNull { it.id == event.id } as? SmartView ?: return)
            is ShelfEvent.Move -> pending.move(event.id, event.position)
            is ShelfEvent.Name -> pending.copy(editor = view?.copy(label = event.text))
            is ShelfEvent.Filter -> pending.copy(editor = view?.copy(query = view.query.filtered(event.value)))
            ShelfEvent.UseCurrent -> pending.copy(editor = view?.copy(query = criteria))
            ShelfEvent.Back -> if (view != null && !pending.direct) pending.copy(editor = null) else null
            ShelfEvent.Delete -> pending.copy(editor = null, tabs = pending.tabs.filterNot { it.id == view?.id })
            ShelfEvent.Save -> {
                if (view != null && (view.nameError(pending.tabs) != null || view.query.missingCollection(state.value.collections))) return
                val accepted = if (view == null) pending else pending.accept(view)
                if (view != null && !pending.direct) accepted else {
                    commit(pending, accepted.tabs)
                    return
                }
            }
        }
    }

    private fun commit(pending: ShelfDraft, tabs: List<LibraryTab>) {
        val store = shelfStore ?: return
        draft.value = pending.copy(saving = true)
        viewModelScope.launch {
            try {
                store.save(pending.original, tabs)
                val original = pending.original.tabs.firstOrNull { it.id == activeId.value } as? SmartView
                val updated = tabs.firstOrNull { it.id == activeId.value } as? SmartView
                when {
                    pending.editor != null -> select(pending.editor.query, pending.editor.id)
                    updated == null || original?.query != query.value.copy(limit = PAGE_SIZE) -> select(query.value)
                    updated.query != original.query -> select(updated.query, updated.id)
                }
                draft.value = null
                notify(Notice(if (pending.editor != null) "常用视图已保存" else "分类已保存"))
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                val message = if (pending.original != state.value.shelves) "常用分类已更改，请取消后重新打开。"
                    else operationError(error, "保存失败，请重试。")
                draft.value = pending.copy(error = message)
            }
        }
    }
}
