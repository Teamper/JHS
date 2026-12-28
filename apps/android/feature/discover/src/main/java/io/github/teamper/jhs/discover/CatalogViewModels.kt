package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.FollowReadStore
import io.github.teamper.jhs.data.FollowRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.data.ScanProgress
import io.github.teamper.jhs.data.followNumber
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class CatalogIssue(val message: String, val loginSite: String?)

data class CatalogFeed(
    val works: List<Work> = emptyList(),
    val actors: List<Actor> = emptyList(),
    val nextPage: Int? = null,
    val loading: Boolean = false,
    val issue: CatalogIssue? = null,
    val refreshing: Boolean = false,
    val restored: Boolean = false,
    val previousPage: Int? = null,
    val prepending: Boolean = false,
    /** The visible first page came from storage and has not been confirmed by the source yet. */
    val cached: Boolean = false,
)

internal class CatalogPager(
    private val scope: CoroutineScope,
    private val catalog: CatalogRepository,
    windowSize: Int? = null,
) {
    private val window = windowSize?.let(::CatalogWindow)
    private val state = MutableStateFlow(CatalogFeed())
    val feed = state.asStateFlow()
    private var query: CatalogQuery? = null
    private var advanced = false
    private var page = 1
    private var loaded: CatalogPage? = null
    // A stored first page is on screen. It never enters the window, so it cannot provide paging cursors.
    private var stale = false
    private var session: Int? = null
    private var request: Job? = null
    private var projection: Job? = null
    private var awaitingCards = false
    private var generation = 0
    private var active = true

    fun visible(value: Boolean) {
        if (active == value) return
        active = value
        if (!value) {
            generation++
            request?.cancel()
            projection?.cancel()
        } else if (!invalidateSession()) {
            observeLoaded()
            if (state.value.loading && !awaitingCards) fetch()
        }
    }

    // Keep only the raw catalog on a channel switch. Never restore stale flags, rules,
    // or an interrupted request for the following page.
    fun park(anchorKey: String? = null) {
        visible(false)
        val current = state.value
        if (loaded == null) stale = false
        if (window != null && loaded != null && !stale) loaded = window.park(anchorKey)
        awaitingCards = loaded != null && !stale
        // A stored page is refreshed again on return, even if the last attempt failed.
        state.value = CatalogFeed(loading = loaded != null || current.loading, restored = loaded != null,
            issue = current.issue.takeUnless { loaded != null })
    }

    private fun invalidateSession(): Boolean {
        val current = query ?: return false
        if (window == null || session == catalog.sessionVersions.value[current.source.sessionSite]) return false
        reset(current, advanced)
        return true
    }

    private fun observeLoaded() {
        projection?.cancel()
        val snapshot = loaded ?: return
        if (!active) return
        fun publish(cards: List<Work>) {
            if (awaitingCards) {
                awaitingCards = false
                state.update { it.copy(works = cards, actors = snapshot.actors, nextPage = snapshot.nextPage,
                    previousPage = window?.previousPage, loading = false, refreshing = false,
                    restored = it.restored || it.prepending, prepending = false, cached = false) }
            } else if (stale) state.update { it.copy(works = cards, actors = snapshot.actors, cached = true) }
            else state.update { it.copy(works = cards) }
        }
        if (snapshot.works.isEmpty()) return publish(emptyList())
        projection = scope.launch {
            try {
                catalog.observeCards(snapshot.works).collect { cards ->
                    if (isActive && active && loaded === snapshot) publish(cards)
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                // The refresh of a stored page is still running and reports its own outcome.
                if (isActive && active && loaded === snapshot && !stale) {
                    awaitingCards = false
                    state.update { it.copy(issue = catalogIssue(error), loading = false, refreshing = false) }
                }
            }
        }
    }

    init {
        scope.launch {
            var previous = catalog.sessionVersions.value
            catalog.sessionVersions.collect { versions ->
                val site = query?.source?.sessionSite
                if (window != null) invalidateSession()
                else if (stale && previous[site] != versions[site]) reset(query, advanced)
                else if (site != null && previous[site] != versions[site] &&
                    (state.value.loading || state.value.issue?.loginSite == site)) fetch()
                previous = versions
            }
        }
    }

    fun reset(query: CatalogQuery?, advanced: Boolean = false, debounce: Boolean = false) {
        request?.cancel()
        projection?.cancel()
        generation++
        this.query = query
        this.advanced = advanced
        session = query?.let { catalog.sessionVersions.value[it.source.sessionSite] }
        page = 1
        loaded = null
        stale = false
        window?.clear()
        awaitingCards = false
        state.value = CatalogFeed(loading = query != null)
        if (query != null) fetch(debounce = debounce)
    }

    fun refresh() {
        if (query == null || state.value.loading) return
        if (window != null) {
            // Continue showing the last projection during refresh, but never reuse it as a cached page.
            loaded = null
            window.clear()
            projection?.cancel()
        }
        page = 1
        fetch(refreshing = true, prepending = false)
    }

    fun retry() { if (!state.value.loading) fetch() }

    fun next() {
        val current = state.value
        if (current.loading || current.issue != null) return
        page = current.nextPage ?: return
        fetch()
    }

    fun previous() {
        val current = state.value
        if (current.loading || current.issue != null) return
        page = current.previousPage ?: return
        fetch(prepending = true)
    }

    private fun fetch(refreshing: Boolean = state.value.refreshing, prepending: Boolean = state.value.prepending,
        debounce: Boolean = false) {
        val currentQuery = query?.copy(page = page) ?: return
        val currentAdvanced = advanced
        request?.cancel()
        awaitingCards = false
        val token = ++generation
        state.update { it.copy(loading = true, issue = null, refreshing = refreshing, restored = stale && it.restored,
            prepending = prepending) }
        if (!active) return
        val empty = currentQuery.page == 1 && loaded == null && state.value.let { it.works.isEmpty() && it.actors.isEmpty() }
        request = scope.launch {
            try {
                val stored = if (empty) catalog.cachedList(currentQuery, currentAdvanced) else null
                if (!isActive || token != generation || invalidateSession()) return@launch
                if (stored != null) {
                    loaded = stored.copy(nextPage = null)
                    stale = true
                    observeLoaded()
                }
                if (debounce) delay(180)
                val chunk = catalog.list(currentQuery, currentAdvanced)
                if (!isActive || token != generation || invalidateSession()) return@launch
                stale = false
                val prior = loaded.takeUnless { currentQuery.page == 1 }
                loaded = window?.add(currentQuery.page, chunk) ?: CatalogPage(
                    works = if (prior == null) chunk.works else (prior.works + chunk.works).distinctBy(Work::key),
                    actors = if (prior == null) chunk.actors else (prior.actors + chunk.actors).distinctBy(Actor::key),
                    nextPage = chunk.nextPage?.takeIf { it > currentQuery.page },
                )
                // Keep the skeleton (or previous refresh results) until local flags and rules are ready.
                awaitingCards = true
                observeLoaded()
            } catch (cancel: CancellationException) {
                // A login page can interrupt the refresh; a stored page must not pass for a finished load.
                if (token == generation && stale) state.update { it.copy(issue = CatalogIssue("刷新已中断，请重试。", null)) }
                throw cancel
            }
            catch (error: Exception) {
                if (token == generation) state.update { it.copy(issue = catalogIssue(error)) }
            } finally {
                if (token == generation && !awaitingCards) state.update { it.copy(loading = false, refreshing = false) }
            }
        }
    }
}

private fun catalogIssue(error: Exception) =
    CatalogIssue(operationError(error, "来源暂不可用。"), (error as? CatalogAccessRequired)?.site)

enum class CatalogFilter(val label: String) {
    HIDE_WATCHED("隐藏已看"), HIDE_DOWNLOADED("隐藏已下载"), UNREVIEWED("仅未鉴定"), SUBTITLED("仅带字幕"), FAVORITE("仅收藏");

    fun includes(work: Work) = when (this) {
        HIDE_WATCHED -> work.flags and Status.WATCHED.bit == 0
        HIDE_DOWNLOADED -> work.flags and Status.DOWNLOADED.bit == 0
        UNREVIEWED -> work.personalRating == null && work.flags == 0
        SUBTITLED -> work.subtitle
        FAVORITE -> work.flags and Status.FAVORITE.bit != 0
    }
}

internal fun restoreFilters(names: List<String>?, previous: String?): Set<CatalogFilter> {
    if (names == null && previous == "UNSEEN") return setOf(CatalogFilter.HIDE_WATCHED, CatalogFilter.HIDE_DOWNLOADED)
    val values = names ?: listOfNotNull(previous)
    return CatalogFilter.entries.filterTo(mutableSetOf()) { it.name in values }
}

enum class Channel(val label: String) {
    LATEST("最新"), POPULAR("热门"), FOLLOWED("关注"), FC2("FC2");

    fun defaults() = when (this) {
        LATEST -> DiscoverOptions()
        POPULAR -> DiscoverOptions(CatalogQuery(ranking = "movies"))
        FOLLOWED -> DiscoverOptions(following = true)
        FC2 -> DiscoverOptions(CatalogQuery(source = Source.FC2))
    }
}

// Multiple followed actors may carry the same number with different site IDs.
// Prefer the most recent dated copy, and keep all cast IDs for the blocking rules.
internal fun followedReleases(updates: List<FollowWork>): List<Work> {
    val groups = updates.filter { it.work.eligible && it.work.number != null }
        .groupBy { followNumber(it.work.number) }
    val works = groups.mapNotNull { (number, entries) ->
        if (number == null) return@mapNotNull null
        if (entries.any { it.disposition == FollowDisposition.IGNORED || it.disposition == FollowDisposition.SNOOZED }) {
            return@mapNotNull null
        }
        val work = DiscoverySort.DATE.applyTo(entries.map(FollowWork::work)).first()
        val cast = entries.flatMap { it.work.cast + it.actor }.distinctBy(Actor::key)
        work.copy(cast = cast, actorNames = (work.actorNames + cast.map(Actor::name)).distinct())
    }
    return DiscoverySort.DATE.applyTo(works).distinctBy(Work::key)
}

data class DiscoverOptions(
    val query: CatalogQuery = CatalogQuery(),
    val filters: Set<CatalogFilter> = emptySet(),
    val sort: DiscoverySort = DiscoverySort.DEFAULT,
    val following: Boolean = false,
    val onlyUnread: Boolean = false,
    val tagLabels: Map<String, String> = emptyMap(),
) {
    fun toggle(filter: CatalogFilter) = copy(filters = if (filter in filters) filters - filter else filters + filter)

    val channel get() = when {
        following -> Channel.FOLLOWED
        query.source == Source.FC2 -> Channel.FC2
        query.ranking != null -> Channel.POPULAR
        else -> Channel.LATEST
    }
}

data class CatalogFacets(val entries: List<Facet> = emptyList(), val issue: CatalogIssue? = null, val loading: Boolean = false)

data class DiscoverUiState(
    val options: DiscoverOptions = DiscoverOptions(),
    val feed: CatalogFeed = CatalogFeed(),
    val scan: ScanProgress = ScanProgress(),
    val facets: CatalogFacets = CatalogFacets(),
    val preferences: Preferences = Preferences(),
    val readNumbers: Set<String>? = null,
) {
    private val filtered by lazy(LazyThreadSafetyMode.PUBLICATION) {
        if (options.query.ranking == "actors") return@lazy emptyList<Work>()
        if (options.filters.isEmpty()) feed.works else feed.works.filter { work ->
            options.filters.all { it.includes(work) }
        }
    }
    val unread by lazy(LazyThreadSafetyMode.PUBLICATION) {
        if (!options.following || readNumbers == null) return@lazy emptySet<String>()
        filtered.mapNotNullTo(mutableSetOf()) { followNumber(it.number)?.takeUnless(readNumbers::contains) }
    }
    val works by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val cards = if (options.following && options.onlyUnread && readNumbers != null) {
            filtered.filter { followNumber(it.number) in unread }
        } else filtered
        options.sort.applyTo(cards)
    }
}

sealed interface DiscoverUiEvent {
    data class ChangeChannel(val value: Channel, val anchorKey: String? = null) : DiscoverUiEvent
    data object ToggleScan : DiscoverUiEvent
    data object ToggleUnread : DiscoverUiEvent
    data class MarkRead(val numbers: Set<String>) : DiscoverUiEvent
    data class CategoryChanged(val value: String) : DiscoverUiEvent
    data class RankingChanged(val value: String) : DiscoverUiEvent
    data class PeriodChanged(val value: String) : DiscoverUiEvent
    data class TagToggled(val facet: Facet) : DiscoverUiEvent
    data class FilterChanged(val value: CatalogFilter) : DiscoverUiEvent
    data object ClearLocalFilters : DiscoverUiEvent
    data class SortChanged(val value: DiscoverySort) : DiscoverUiEvent
    data object ResetFilters : DiscoverUiEvent
    data object ReadFacets : DiscoverUiEvent
    data object CloseFacets : DiscoverUiEvent
    data object Refresh : DiscoverUiEvent
    data object Retry : DiscoverUiEvent
    data object NextPage : DiscoverUiEvent
    data object PreviousPage : DiscoverUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class DiscoverViewModel(
    private val saved: SavedStateHandle,
    private val catalog: CatalogRepository,
    library: LibraryRepository,
    private val follow: FollowRepository,
    preferences: PreferencesRepository,
    private val notify: (Notice) -> Unit,
    private val reads: FollowReadStore? = null,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val options = MutableStateFlow(restore())
    private val pagers = mutableMapOf<Channel, CatalogPager>()
    private val pager get() = pagers[options.value.channel]
    private val facets = MutableStateFlow(CatalogFacets())
    private var facetJob: Job? = null
    private var facetRequested = false
    private val active = MutableStateFlow(true)

    private fun enter(next: DiscoverOptions) {
        if (next.following) return
        val slot = pagers.getOrPut(next.channel) {
            CatalogPager(viewModelScope, catalog, windowSize = 600).also {
                it.visible(active.value)
                it.reset(next.query)
            }
        }
        slot.visible(active.value)
    }

    init { enter(options.value) }

    private val content = options.map { it.channel }.distinctUntilChanged().flatMapLatest { channel ->
        val current = options.filter { it.channel == channel }
        if (channel != Channel.FOLLOWED) {
            combine(current, pagers.getValue(channel).feed) { choice, feed -> DiscoverUiState(choice, feed) }
        } else active.flatMapLatest following@{ visible ->
            if (!visible) return@following emptyFlow()
            val feed = follow.updates.map(::followedReleases).distinctUntilChanged().flatMapLatest { releases ->
                catalog.observeCards(releases).map { CatalogFeed(works = it) }
            }
            combine(current, feed, reads?.read ?: flowOf(null)) { choice, cards, read ->
                DiscoverUiState(choice, cards, readNumbers = read)
            }
        }.onStart {
            emit(DiscoverUiState(options.value, CatalogFeed(loading = true)))
        }
    }
    val state = combine(content, follow.scanProgress, facets, preferences.values) { page, scan, facets, prefs ->
        page.copy(scan = scan, facets = facets, preferences = prefs)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, DiscoverUiState(options.value, CatalogFeed(loading = true)))

    init {
        viewModelScope.launch {
            var previous = catalog.sessionVersions.value
            catalog.sessionVersions.collect { current ->
                val site = options.value.query.source.sessionSite
                if (previous[site] != current[site]) {
                    facetJob?.cancel()
                    facets.value = CatalogFacets()
                    if (facetRequested) readFacets()
                }
                previous = current
            }
        }
    }

    fun visible(value: Boolean) {
        active.value = value
        pager?.visible(value)
        if (!value) {
            facetJob?.cancel()
            if (facets.value.loading) facets.value = CatalogFacets()
        } else if (facetRequested && facets.value.entries.isEmpty()) readFacets()
    }

    fun onEvent(event: DiscoverUiEvent) {
        val current = options.value
        val query = current.query
        when (event) {
            is DiscoverUiEvent.ChangeChannel -> if (event.value != current.channel) {
                update(restore(event.value).copy(filters = current.filters), event.anchorKey)
            }
            DiscoverUiEvent.ToggleScan -> if (follow.scanProgress.value.running) follow.cancelScan() else follow.scan()
            DiscoverUiEvent.ToggleUnread -> if (current.following) update(current.copy(onlyUnread = !current.onlyUnread))
            is DiscoverUiEvent.MarkRead -> if (current.following && reads != null) {
                val snapshot = event.numbers.intersect(state.value.unread)
                if (snapshot.isNotEmpty()) viewModelScope.launch {
                    try { reads.markRead(snapshot) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (_: Exception) { notify(Notice("未能保存已阅状态，请重试。")) }
                }
            }
            is DiscoverUiEvent.CategoryChanged -> update(current.copy(query = query.copy(category = event.value,
                ranking = null, tags = emptyMap()), tagLabels = emptyMap()))
            is DiscoverUiEvent.RankingChanged -> update(current.copy(query = query.copy(category = "all",
                ranking = event.value, tags = emptyMap())))
            is DiscoverUiEvent.PeriodChanged -> update(current.copy(query = query.copy(period = event.value)))
            is DiscoverUiEvent.TagToggled -> {
                val item = event.facet
                val tags = if (query.tags[item.key] == item.value) query.tags - item.key else query.tags + (item.key to item.value)
                val labels = if (item.key in tags) current.tagLabels + (item.key to item.label) else current.tagLabels - item.key
                update(current.copy(query = query.copy(tags = tags), tagLabels = labels))
            }
            is DiscoverUiEvent.FilterChanged -> update(current.toggle(event.value))
            DiscoverUiEvent.ClearLocalFilters -> update(current.copy(filters = emptySet()))
            is DiscoverUiEvent.SortChanged -> update(current.copy(sort = event.value))
            DiscoverUiEvent.ResetFilters -> update(current.channel.defaults())
            DiscoverUiEvent.ReadFacets -> readFacets()
            DiscoverUiEvent.CloseFacets -> {
                facetRequested = false
                facetJob?.cancel()
                if (facets.value.loading) facets.value = CatalogFacets()
            }
            DiscoverUiEvent.Refresh -> if (!current.following) pager?.refresh()
                else if (!follow.scanProgress.value.running) follow.scan()
            DiscoverUiEvent.Retry -> pager?.retry()
            DiscoverUiEvent.NextPage -> pager?.next()
            DiscoverUiEvent.PreviousPage -> pager?.previous()
        }
    }

    private fun update(next: DiscoverOptions, anchorKey: String? = null) {
        val prior = options.value
        if (prior.channel != next.channel) {
            save(prior, prior.channel.name + ".")
            pager?.park(anchorKey)
            enter(next)
        } else if (prior.query != next.query) pager?.reset(next.query, debounce = true)
        options.value = next
        save(next, "")
        saved["localFilters"] = ArrayList(next.filters.map { it.name })
        if (prior.query == next.query && prior.following == next.following) return
        if (prior.channel != next.channel) facetRequested = false
        if (prior.channel != next.channel || prior.query.category != next.query.category) {
            facetJob?.cancel()
            facets.value = CatalogFacets()
            if (facetRequested) readFacets()
        }
    }

    private fun save(next: DiscoverOptions, prefix: String) {
        saved[prefix + "following"] = next.following
        saved[prefix + "source"] = next.query.source.name
        saved[prefix + "category"] = next.query.category
        saved[prefix + "ranking"] = next.query.ranking
        saved[prefix + "period"] = next.query.period
        saved[prefix + "tags"] = ArrayList(next.query.tags.map { (key, value) -> "$key:$value" })
        saved[prefix + "tagLabels"] = ArrayList(next.tagLabels.map { (key, value) -> "$key:$value" })
        saved[prefix + "sort"] = next.sort.name
        saved[prefix + "onlyUnread"] = next.onlyUnread
    }

    private fun readFacets() {
        if (options.value.following || options.value.query.ranking != null) return
        facetRequested = true
        if (!active.value || facets.value.entries.isNotEmpty() || facetJob?.isActive == true) return
        val query = options.value.query.let { CatalogQuery(source = it.source, category = it.category, facets = true) }
        facets.value = CatalogFacets(loading = true)
        facetJob = viewModelScope.launch {
            try {
                val entries = catalog.list(query).facets
                if (isActive) facets.value = CatalogFacets(entries = entries)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { if (isActive) facets.value = CatalogFacets(issue = catalogIssue(error)) }
        }
    }

    private fun restore(channel: Channel? = null): DiscoverOptions {
        val prefix = channel?.let { it.name + "." }.orEmpty()
        if (channel != null && !saved.contains(prefix + "source")) return channel.defaults()
        fun map(key: String) = saved.get<ArrayList<String>>(prefix + key).orEmpty()
            .associate { it.substringBefore(':') to it.substringAfter(':') }
        return DiscoverOptions(
            CatalogQuery(source = saved.get<String>(prefix + "source")?.let(Source::valueOf) ?: Source.JAVDB,
                category = saved[prefix + "category"] ?: "all", ranking = saved[prefix + "ranking"],
                period = saved[prefix + "period"] ?: "weekly", tags = map("tags")),
            following = saved[prefix + "following"] ?: false,
            filters = restoreFilters(saved.get<ArrayList<String>>("localFilters"), saved["localFilter"]),
            sort = saved.get<String>(prefix + "sort")?.let(DiscoverySort::valueOf) ?: DiscoverySort.DEFAULT,
            onlyUnread = saved[prefix + "onlyUnread"] ?: false,
            tagLabels = map("tagLabels"),
        )
    }
}
