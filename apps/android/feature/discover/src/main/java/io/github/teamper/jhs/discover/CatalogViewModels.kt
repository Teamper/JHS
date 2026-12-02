package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class CatalogIssue(val message: String, val loginSite: String?)

data class CatalogFeed(
    val works: List<Work> = emptyList(),
    val actors: List<Actor> = emptyList(),
    val nextPage: Int? = null,
    val loading: Boolean = false,
    val issue: CatalogIssue? = null,
    val refreshing: Boolean = false,
)

internal class CatalogPager(private val scope: CoroutineScope, private val catalog: CatalogRepository) {
    private val state = MutableStateFlow(CatalogFeed())
    val feed = state.asStateFlow()
    private var query: CatalogQuery? = null
    private var advanced = false
    private var page = 1
    private var loaded = CatalogPage()
    private var request: Job? = null
    private var projection: Job? = null
    private var generation = 0

    init {
        scope.launch {
            var previous = catalog.sessionVersions.value
            catalog.sessionVersions.collect { versions ->
                val site = query?.source?.sessionSite
                if (site != null && previous[site] != versions[site] &&
                    (state.value.loading || state.value.issue?.loginSite == site)) fetch()
                previous = versions
            }
        }
    }

    fun reset(query: CatalogQuery?, advanced: Boolean = false) {
        request?.cancel()
        projection?.cancel()
        generation++
        this.query = query
        this.advanced = advanced
        page = 1
        loaded = CatalogPage()
        state.value = CatalogFeed(loading = query != null)
        if (query != null) fetch()
    }

    fun refresh() {
        if (query == null || state.value.refreshing) return
        page = 1
        fetch(refreshing = true)
    }

    fun retry() { if (!state.value.loading) fetch() }

    fun next() {
        val current = state.value
        if (current.loading || current.issue != null) return
        page = current.nextPage ?: return
        fetch()
    }

    private fun fetch(refreshing: Boolean = state.value.refreshing) {
        val currentQuery = query?.copy(page = page) ?: return
        val currentAdvanced = advanced
        request?.cancel()
        val token = ++generation
        state.update { it.copy(loading = true, issue = null, refreshing = refreshing) }
        request = scope.launch {
            try {
                if (currentQuery.page == 1) delay(180)
                val chunk = catalog.list(currentQuery, currentAdvanced)
                if (token != generation) return@launch
                loaded = if (currentQuery.page == 1) chunk else chunk.copy(
                    works = (loaded.works + chunk.works).distinctBy(Work::key),
                    actors = (loaded.actors + chunk.actors).distinctBy(Actor::key),
                )
                val result = loaded
                projection?.cancel()
                state.update { it.copy(actors = result.actors, nextPage = result.nextPage) }
                projection = scope.launch {
                    catalog.observeCards(result.works).collect { cards ->
                        state.update { it.copy(works = cards) }
                    }
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (token == generation) state.update { it.copy(issue = catalogIssue(error)) }
            } finally {
                if (token == generation) state.update { it.copy(loading = false, refreshing = false) }
            }
        }
    }
}

private fun catalogIssue(error: Exception) =
    CatalogIssue(operationError(error, "来源暂不可用。"), (error as? CatalogAccessRequired)?.site)

enum class CatalogFilter(val label: String) {
    ALL("全部"), UNREVIEWED("待鉴定"), FAVORITE("仅收藏"), UNSEEN("隐藏已看已下载");

    fun includes(work: Work) = when (this) {
        ALL -> true
        UNREVIEWED -> work.personalRating == null && work.flags == 0
        FAVORITE -> work.flags and Status.FAVORITE.bit != 0
        UNSEEN -> work.flags and (Status.WATCHED.bit or Status.DOWNLOADED.bit) == 0
    }
}

data class DiscoverOptions(
    val query: CatalogQuery = CatalogQuery(),
    val filter: CatalogFilter = CatalogFilter.ALL,
    val sort: DiscoverySort = DiscoverySort.DEFAULT,
)

data class CatalogFacets(val entries: List<Facet> = emptyList(), val issue: CatalogIssue? = null, val loading: Boolean = false)

data class DiscoverUiState(
    val options: DiscoverOptions = DiscoverOptions(),
    val feed: CatalogFeed = CatalogFeed(),
    val recent: List<Work> = emptyList(),
    val facets: CatalogFacets = CatalogFacets(),
    val preferences: Preferences = Preferences(),
) {
    val works by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val cards = if (options.filter == CatalogFilter.ALL) feed.works else feed.works.filter(options.filter::includes)
        options.sort.applyTo(cards)
    }
}

sealed interface DiscoverUiEvent {
    data class SourceChanged(val value: Source) : DiscoverUiEvent
    data class CategoryChanged(val value: String) : DiscoverUiEvent
    data class RankingChanged(val value: String) : DiscoverUiEvent
    data class PeriodChanged(val value: String) : DiscoverUiEvent
    data class TagToggled(val facet: Facet) : DiscoverUiEvent
    data class FilterChanged(val value: CatalogFilter) : DiscoverUiEvent
    data class SortChanged(val value: DiscoverySort) : DiscoverUiEvent
    data object ResetFilters : DiscoverUiEvent
    data object ReadFacets : DiscoverUiEvent
    data object Refresh : DiscoverUiEvent
    data object Retry : DiscoverUiEvent
    data object NextPage : DiscoverUiEvent
}

class DiscoverViewModel(
    private val saved: SavedStateHandle,
    private val catalog: CatalogRepository,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val pager = CatalogPager(viewModelScope, catalog)
    private val options = MutableStateFlow(restore())
    private val facets = MutableStateFlow(CatalogFacets())
    private var facetJob: Job? = null
    private var facetRequested = false
    val state = combine(options, pager.feed, library.recent, facets, preferences.values, ::DiscoverUiState)
        .stateIn(viewModelScope, SharingStarted.Eagerly, DiscoverUiState(options.value))

    init {
        pager.reset(options.value.query)
        viewModelScope.launch {
            var previous = catalog.sessionVersions.value
            catalog.sessionVersions.collect { current ->
                val site = options.value.query.source.sessionSite
                if (previous[site] != current[site] && facetRequested &&
                    (facets.value.issue?.loginSite == site || facets.value.loading)) {
                    facetJob?.cancel()
                    facets.value = CatalogFacets()
                    readFacets()
                }
                previous = current
            }
        }
    }

    fun onEvent(event: DiscoverUiEvent) {
        val current = options.value
        val query = current.query
        when (event) {
            is DiscoverUiEvent.SourceChanged -> if (query.source != event.value && event.value.online) {
                update(current.copy(query = CatalogQuery(source = event.value)))
            }
            is DiscoverUiEvent.CategoryChanged -> update(current.copy(query = query.copy(category = event.value, ranking = null, tags = emptyMap())))
            is DiscoverUiEvent.RankingChanged -> update(current.copy(query = query.copy(category = "all",
                ranking = event.value.takeUnless { it == query.ranking }, tags = emptyMap())))
            is DiscoverUiEvent.PeriodChanged -> update(current.copy(query = query.copy(period = event.value)))
            is DiscoverUiEvent.TagToggled -> {
                val item = event.facet
                val tags = if (query.tags[item.key] == item.value) query.tags - item.key else query.tags + (item.key to item.value)
                update(current.copy(query = query.copy(tags = tags)))
            }
            is DiscoverUiEvent.FilterChanged -> update(current.copy(filter = event.value))
            is DiscoverUiEvent.SortChanged -> update(current.copy(sort = event.value))
            DiscoverUiEvent.ResetFilters -> update(current.copy(query = CatalogQuery(source = query.source)))
            DiscoverUiEvent.ReadFacets -> readFacets()
            DiscoverUiEvent.Refresh -> pager.refresh()
            DiscoverUiEvent.Retry -> pager.retry()
            DiscoverUiEvent.NextPage -> pager.next()
        }
    }

    private fun update(next: DiscoverOptions) {
        val prior = options.value
        options.value = next
        saved["source"] = next.query.source.name
        saved["category"] = next.query.category
        saved["ranking"] = next.query.ranking
        saved["period"] = next.query.period
        saved["tags"] = ArrayList(next.query.tags.map { (key, value) -> "$key:$value" })
        saved["localFilter"] = next.filter.name
        saved["sort"] = next.sort.name
        if (prior.query == next.query) return
        if (prior.query.source != next.query.source || prior.query.category != next.query.category) {
            facetJob?.cancel()
            facets.value = CatalogFacets()
            if (facetRequested) readFacets()
        }
        pager.reset(next.query)
    }

    private fun readFacets() {
        facetRequested = true
        if (facets.value.entries.isNotEmpty() || facetJob?.isActive == true) return
        val query = options.value.query.let { CatalogQuery(source = it.source, category = it.category, facets = true) }
        facets.value = CatalogFacets(loading = true)
        facetJob = viewModelScope.launch {
            try { facets.value = CatalogFacets(entries = catalog.list(query).facets) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { facets.value = CatalogFacets(issue = catalogIssue(error)) }
        }
    }

    private fun restore() = DiscoverOptions(
        CatalogQuery(source = saved.get<String>("source")?.let(Source::valueOf) ?: Source.JAVDB,
            category = saved["category"] ?: "all", ranking = saved["ranking"], period = saved["period"] ?: "weekly",
            tags = saved.get<ArrayList<String>>("tags").orEmpty()
                .associate { it.substringBefore(':') to it.substringAfter(':') }),
        filter = saved.get<String>("localFilter")?.let(CatalogFilter::valueOf) ?: CatalogFilter.ALL,
        sort = saved.get<String>("sort")?.let(DiscoverySort::valueOf) ?: DiscoverySort.DEFAULT,
    )
}

enum class SearchMode(val label: String, val hint: String) {
    WORK("作品", "番号或标题"), ACTOR("演员", "演员姓名"), ADVANCED("进阶", "标题关键词"),
}

data class SearchInput(val text: String = "", val mode: SearchMode = SearchMode.WORK)
data class SearchUiState(
    val input: SearchInput = SearchInput(),
    val feed: CatalogFeed = CatalogFeed(),
    val history: List<String> = emptyList(),
    val preferences: Preferences = Preferences(),
    val submitted: Boolean = false,
)

sealed interface SearchUiEvent {
    data class Input(val text: String) : SearchUiEvent
    data class Mode(val value: SearchMode) : SearchUiEvent
    data class HistoryItem(val value: String) : SearchUiEvent
    data class Forget(val value: String) : SearchUiEvent
    data object ClearHistory : SearchUiEvent
    data object Submit : SearchUiEvent
    data object Refresh : SearchUiEvent
    data object Retry : SearchUiEvent
    data object NextPage : SearchUiEvent
}

class SearchViewModel(
    val source: Source,
    private val saved: SavedStateHandle,
    catalog: CatalogRepository,
    library: LibraryRepository,
    private val preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val pager = CatalogPager(viewModelScope, catalog)
    private val input = MutableStateFlow(SearchInput(saved["query"] ?: "",
        saved.get<String>("mode")?.let(SearchMode::valueOf) ?: SearchMode.WORK))
    private val submitted = MutableStateFlow(saved.get<String>("submittedQuery") != null)
    val state = combine(input, pager.feed, preferences.searches, preferences.values, submitted, ::SearchUiState)
        .stateIn(viewModelScope, SharingStarted.Eagerly, SearchUiState(input = input.value))

    init {
        saved.get<String>("submittedQuery")?.let { query ->
            val mode = saved.get<String>("submittedMode")?.let(SearchMode::valueOf) ?: SearchMode.WORK
            search(query, mode, remember = false)
        }
    }

    fun onEvent(event: SearchUiEvent) {
        when (event) {
            is SearchUiEvent.Input -> update(input.value.copy(text = event.text.take(120)))
            is SearchUiEvent.Mode -> {
                update(input.value.copy(mode = event.value))
                if (submitted.value) submit()
            }
            is SearchUiEvent.HistoryItem -> {
                update(input.value.copy(text = event.value))
                submit()
            }
            is SearchUiEvent.Forget -> viewModelScope.launch { preferences.forgetSearch(event.value) }
            SearchUiEvent.ClearHistory -> viewModelScope.launch { preferences.clearSearches() }
            SearchUiEvent.Submit -> submit()
            SearchUiEvent.Refresh -> pager.refresh()
            SearchUiEvent.Retry -> pager.retry()
            SearchUiEvent.NextPage -> pager.next()
        }
    }

    private fun update(next: SearchInput) {
        input.value = next
        saved["query"] = next.text
        saved["mode"] = next.mode.name
    }

    private fun submit() {
        val current = input.value
        val text = current.text.trim()
        if (text.isEmpty()) {
            submitted.value = false
            saved.remove<String>("submittedQuery")
            saved.remove<String>("submittedMode")
            pager.reset(null)
            return
        }
        search(text, current.mode, remember = true)
    }

    private fun search(text: String, mode: SearchMode, remember: Boolean) {
        submitted.value = true
        saved["submittedQuery"] = text
        saved["submittedMode"] = mode.name
        if (remember) viewModelScope.launch { preferences.rememberSearch(text) }
        pager.reset(CatalogQuery(source, text, actorSearch = mode == SearchMode.ACTOR), mode == SearchMode.ADVANCED)
    }
}
