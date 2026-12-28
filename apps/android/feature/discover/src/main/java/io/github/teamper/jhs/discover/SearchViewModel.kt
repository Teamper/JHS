package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.data.historyNumber
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.sharedNumber
import java.text.Normalizer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch

private val fullCode = Regex("(?:[0-9]{0,4}[A-Z]{2,12}-[0-9]{2,10}[A-Z]?|[0-9]{6}-[0-9]{2,6}|JAVDB-[A-Z0-9_-]{2,64})")

internal fun searchNumber(text: String): String? {
    val normalized = normalizeNumber(text) ?: return null
    if (normalized.startsWith("FC2")) return sharedNumber(normalized)
    return normalized.takeIf(fullCode::matches)
}

data class SearchInput(val text: String = "", val exact: Boolean = false, val numberOnly: Boolean = false) {
    val number = searchNumber(text) ?: if (numberOnly) historyNumber(text)?.takeIf(::eligibleNumber) else null
    val term get() = number ?: text.trim()
}

data class CollectionMatch(val id: String, val name: String, val sameName: Boolean)

data class LocalMatches(val collections: List<CollectionMatch> = emptyList(), val actors: List<Actor> = emptyList())

private fun folded(value: String) = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC).lowercase()

// Build the searchable labels only when the local lists change. Names are never navigation keys.
private class LocalIndex(collections: Map<String, String>, followed: List<Actor>) {
    private val names = collections.values.groupingBy(::folded).eachCount()
    private val lists = collections.map { (id, name) ->
        val label = folded(name)
        label to CollectionMatch(id, name, names.getValue(label) > 1)
    }
    private val actors = followed.distinctBy(Actor::key).map { folded(it.name) to it }

    fun matches(text: String): LocalMatches {
        val term = folded(text)
        if (term.isBlank()) return LocalMatches()
        return LocalMatches(
            lists.mapNotNull { (label, list) -> list.takeIf { term in label || it.id.equals(term, ignoreCase = true) } },
            actors.mapNotNull { (label, actor) -> actor.takeIf { term in label || it.key.equals(term, ignoreCase = true) } },
        )
    }
}

data class SearchResults(
    val query: SearchInput? = null,
    val local: CatalogFeed = CatalogFeed(),
    val online: CatalogFeed = CatalogFeed(),
    val actors: CatalogFeed = CatalogFeed(),
    val expanded: Boolean = false,
) {
    val preview = !expanded && query?.number == null && online.works.size > 4
    val displayed = if (preview) online.works.take(4) else online.works
    val works = (local.works + displayed).distinctBy(Work::key)
}

data class SearchUiState(
    val input: SearchInput = SearchInput(),
    val results: SearchResults = SearchResults(),
    val history: List<String> = emptyList(),
    val preferences: Preferences = Preferences(),
    val recent: List<Work> = emptyList(),
    val matches: LocalMatches = LocalMatches(),
) {
    val submitted get() = results.query != null
    val visibleWorks get() = when {
        submitted -> results.works
        input.text.isBlank() -> recent
        else -> emptyList()
    }
}

sealed interface SearchUiEvent {
    data class Input(val text: String) : SearchUiEvent
    data class HistoryItem(val value: String) : SearchUiEvent
    data class Forget(val value: String) : SearchUiEvent
    data object ToggleExact : SearchUiEvent
    data object ClearHistory : SearchUiEvent
    data object Submit : SearchUiEvent
    data object Refresh : SearchUiEvent
    data object Retry : SearchUiEvent
    data object ExpandOnline : SearchUiEvent
    data object MoreLocal : SearchUiEvent
    data object NextPage : SearchUiEvent
    data object MoreActors : SearchUiEvent
    data object RetryActors : SearchUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModel(
    private val saved: SavedStateHandle,
    catalog: CatalogRepository,
    library: LibraryRepository,
    private val preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
    followed: Flow<List<Actor>> = flowOf(emptyList()),
    initialNumber: String? = null,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val movies = CatalogPager(viewModelScope, catalog)
    private val people = CatalogPager(viewModelScope, catalog)
    private val seed = initialNumber?.takeUnless { saved.contains("query") }?.let(::historyNumber)?.takeIf(::eligibleNumber)
    private val input = MutableStateFlow(SearchInput(saved["query"] ?: seed.orEmpty(),
        saved["exact"] ?: (seed != null), saved["numberOnly"] ?: (seed != null)))
    private val restored = (saved.get<String>("submittedQuery") ?: seed)?.let { input.value.copy(text = it) }
    private val submitted = MutableStateFlow(restored)
    private val localLimit = MutableStateFlow(4)
    private val expanded = MutableStateFlow(saved["expanded"] ?: false)
    private val local = submitted.flatMapLatest { request ->
        if (request == null) return@flatMapLatest flowOf(null)
        val query = LibraryQuery(text = request.term, priorityNumber = request.number,
            exactNumber = request.exact && request.number != null)
        library.observeWorks(query, localLimit.map { it + 1 }).map { rows ->
            val limit = localLimit.value
            CatalogFeed(works = rows.take(limit), nextPage = (limit + 1).takeIf { rows.size > limit })
        }.onStart { emit(CatalogFeed(loading = true)) }.catch {
            emit(CatalogFeed(issue = CatalogIssue(operationError(it, "片库读取失败。"), null)))
        }.map { request to it }
    }

    private val results = combine(submitted, local, movies.feed, people.feed, expanded) { request, page, online, actors, showAll ->
        if (request == null) return@combine SearchResults()
        // Cancelling the previous Room reader may suspend past the next submission.
        val local = page?.takeIf { it.first == request }?.second ?: CatalogFeed(loading = true)
        val number = request.number
        val ranked = if (number == null) online.works else {
            val (matches, others) = online.works.partition {
                (searchNumber(it.number.orEmpty()) ?: normalizeNumber(it.number)) == number
            }
            if (request.exact) matches else matches + others
        }
        SearchResults(request, local, online.copy(works = ranked), actors, showAll)
    }
    private val index = combine(library.collections, followed, ::LocalIndex)
        .onStart { emit(LocalIndex(emptyMap(), emptyList())) }
    private val recents = combine(preferences.searches, library.recent, ::Pair)
    val state = combine(input, results, preferences.values, recents, index) { draft, result, prefs, (history, recent), index ->
        val current = result.takeIf { it.query == draft } ?: SearchResults()
        val matches = if (current.query == null) index.matches(draft.text) else LocalMatches()
        SearchUiState(draft, current, history, prefs, recent, matches)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, SearchUiState(input = input.value, results = SearchResults(restored)))

    init {
        if (seed != null) update(input.value)
        restored?.let { search(it, remember = false) }
    }

    fun visible(value: Boolean) {
        movies.visible(value)
        people.visible(value)
    }

    fun onEvent(event: SearchUiEvent) {
        when (event) {
            is SearchUiEvent.Input -> {
                val text = event.text.take(120)
                if (text == input.value.text) return
                if (submitted.value != null) clear()
                update(SearchInput(text, input.value.exact))
            }
            SearchUiEvent.ToggleExact -> {
                update(input.value.copy(exact = !input.value.exact))
                if (submitted.value != null) search(input.value, remember = false, debounce = true)
            }
            is SearchUiEvent.HistoryItem -> {
                update(SearchInput(event.value, input.value.exact))
                search(input.value)
            }
            is SearchUiEvent.Forget -> viewModelScope.launch { preferences.forgetSearch(event.value) }
            SearchUiEvent.ClearHistory -> viewModelScope.launch { preferences.clearSearches() }
            SearchUiEvent.Submit -> search(input.value)
            SearchUiEvent.Refresh -> { movies.refresh(); people.refresh() }
            SearchUiEvent.Retry -> movies.retry()
            SearchUiEvent.NextPage -> movies.next()
            SearchUiEvent.MoreActors -> people.next()
            SearchUiEvent.RetryActors -> people.retry()
            SearchUiEvent.ExpandOnline -> {
                expanded.value = true
                saved["expanded"] = true
            }
            SearchUiEvent.MoreLocal -> localLimit.update { it + 20 }
        }
    }

    private fun update(next: SearchInput) {
        if (input.value != next) actions.clear()
        input.value = next
        saved["query"] = next.text
        saved["exact"] = next.exact
        saved["numberOnly"] = next.numberOnly
    }

    private fun clear() {
        saved.remove<String>("submittedQuery")
        submitted.value = null
        movies.reset(null)
        people.reset(null)
    }

    private fun search(request: SearchInput, remember: Boolean = true, debounce: Boolean = false) {
        if (request.term.isEmpty()) return clear()
        if (remember || (submitted.value != null && request != submitted.value)) {
            expanded.value = false
            saved["expanded"] = false
        }
        localLimit.value = 4
        submitted.value = request
        saved["submittedQuery"] = request.text
        if (remember) viewModelScope.launch { preferences.rememberSearch(request.text.trim()) }
        val source = if (request.term.startsWith("FC2-PPV-")) Source.FC2 else Source.JAVDB
        movies.reset(CatalogQuery(source, request.term), request.exact && request.number == null, debounce)
        people.reset(if (request.number == null) CatalogQuery(text = request.term, actorSearch = true) else null, debounce = debounce)
    }
}
