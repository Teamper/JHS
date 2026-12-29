package io.github.teamper.jhs.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudAccessRequired
import io.github.teamper.jhs.cloud.DownloadPlan
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.SubmissionResult
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.data.JavDbLinkStore
import io.github.teamper.jhs.data.LinkHint
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.parsers.JavDbTabs
import io.github.teamper.jhs.parsers.SheetSource
import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import io.github.teamper.jhs.data.ConnectionSettings
import io.github.teamper.jhs.data.ActorLinkHint
import io.github.teamper.jhs.data.FollowRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.offlinePolicy
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DetailIssue(val message: String, val loginSite: String?)
internal fun issue(error: Exception, fallback: String) = DetailIssue(operationError(error, fallback), when (error) {
    is CatalogAccessRequired -> error.site
    is CloudAccessRequired -> error.site
    else -> null
})

data class DetailUiState(
    val work: Work,
    val loading: Boolean = false,
    val issue: DetailIssue? = null,
    val title: TitleTranslation? = null,
    val showOriginalTitle: Boolean = true,
    val magnets: MagnetPreview = MagnetPreview(),
    val stillColumns: Int = 3,
    val defaultCloud: String? = null,
    val feed: DetailFeed = DetailFeed(),
    /** The work is a stored copy that the source has not confirmed. Display only. */
    val cached: Boolean = false,
    val fileSelection115: Boolean = false,
    val followed: Set<String>? = null,
    val actorLookup: ActorLookup? = null,
    val actorHints: List<ActorLinkHint> = emptyList(),
) {
    val ready get() = !loading && issue == null && !cached
}

data class MagnetPreview(
    val search: MagnetSearchState = MagnetSearchState(),
    val searching: String? = null,
    val submitting: DetailUiEvent.SubmitMagnet? = null,
    val feedback: String? = null,
    val result: DownloadReceipt? = null,
    val loginSite: String? = null,
) {
    val busy get() = searching != null || submitting != null
}

sealed interface DetailUiEvent {
    data class StillColumns(val count: Int) : DetailUiEvent
    data class RetryActorLink(val hint: ActorLinkHint) : DetailUiEvent
    data class ToggleActor(val actor: Actor) : DetailUiEvent
    data class ResolveActor(val name: String?) : DetailUiEvent
    data class ToggleFlag(val status: Status) : DetailUiEvent
    data class Edit(val edit: WorkEdit) : DetailUiEvent
    data object NextReviews : DetailUiEvent
    data object NextLists : DetailUiEvent
    data class LoadSheet(val source: SheetSource, val refresh: Boolean) : DetailUiEvent
    data class SheetViewport(val nearby: Boolean) : DetailUiEvent
    data class SheetFailed(val image: SheetImage) : DetailUiEvent
    data class RetryLink(val status: Status) : DetailUiEvent
    data object RetryDetail : DetailUiEvent
    data object RetryTranslation : DetailUiEvent
    data class Visible(val value: Boolean) : DetailUiEvent
    data class FindMagnets(val source: String = ALL_MAGNET_SOURCES) : DetailUiEvent
    data object RetryMagnets : DetailUiEvent
    data object CancelMagnets : DetailUiEvent
    data class SubmitMagnet(val site: String, val magnet: Magnet, val confirmation: DownloadPlan? = null,
        val session: Int? = null) : DetailUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class DetailViewModel(
    private val seed: Work,
    private val catalog: CatalogRepository,
    private val library: LibraryRepository,
    private val preferences: PreferencesRepository,
    connections: ConnectionSettings,
    private val notify: (Notice) -> Unit,
    findMagnets: suspend (String, String) -> List<Magnet>,
    private val submitMagnet: suspend (String, Work, Magnet, DownloadPlan?) -> SubmissionResult,
    loadSheet: suspend (String, SheetSource, Boolean) -> SheetImage? = { _, _, _ -> null },
    downloads: Flow<List<DownloadReceipt>> = flowOf(emptyList()),
    private val links: JavDbLinkStore? = null,
    private val follow: FollowRepository? = null,
) : ViewModel() {
    private data class Load(val work: Work, val loading: Boolean = false, val issue: DetailIssue? = null,
        val stale: Boolean = false)
    val actions = WorkActions(viewModelScope, library, notify, links ?: library.javDbLinks)
    private val raw = MutableStateFlow(Load(seed, loading = seed.source.online))
    private val translationRetry = MutableSharedFlow<Boolean>(extraBufferCapacity = 1)
    private val visible = MutableStateFlow(false)
    private val magnets = MutableStateFlow(MagnetPreview())
    private val sheet = DetailSheet(viewModelScope, load = loadSheet)
    private val reviews = DetailPager(viewModelScope, Comment::key) { catalog.reviews(raw.value.work, it) }
    private val lists = DetailPager(viewModelScope, RemoteList::id, ::listIssue) { catalog.relatedLists(raw.value.work, it) }
    private val hints = raw.flatMapLatest { links?.hints(it.work) ?: flowOf(emptyList<LinkHint>()) }
    private val comments = combine(reviews.state, library.rules) { page, rules ->
        val (hidden, shown) = page.items.partition { item ->
            rules.review.any { it.isNotBlank() && item.text.contains(it, ignoreCase = true) }
        }
        page.copy(items = shown) to hidden
    }
    private val feed = combine(sheet.state, comments, lists.state, downloads, hints) { image, page, lists, downloads, hints ->
        DetailFeed(image, page.first, page.second, lists, downloads, hints)
    }.combine(catalog.sessionVersions) { feed, sessions -> feed.copy(sessions = sessions) }
    private val search = MagnetSearch(viewModelScope, findMagnets) { result ->
        magnets.update { it.copy(search = result, searching = result.pending.takeIf { it.isNotEmpty() }?.joinToString("、"),
            feedback = null, loginSite = null, result = null) }
    }
    private var submission: Job? = null
    private var linkRetry: Job? = null
    private var job: Job? = null
    private var generation = 0

    private val projected = raw.flatMapLatest { snapshot ->
        val current = snapshot.work
        combine(catalog.observeCards(listOf(current), hideBlocked = false), catalog.observeCards(current.related)) { works, related ->
            snapshot.copy(work = works.single().copy(related = related))
        }
    }

    private val translation = combine(raw, preferences.values, connections.translationVersion, visible) { result, prefs, version, visible ->
        val work = result.work
        val title = detailTitle(work.title, work.displayNumber ?: work.number).trim()
        if (!prefs.translate || !visible || result.loading || work.ratingOnly || title.isBlank() || title == work.id) null
        else TranslationRequest(title, version)
    }.distinctUntilChanged().flatMapLatest { item ->
        if (item == null) flowOf<Pair<TranslationRequest, TitleTranslation>?>(null)
        else translationRetry.onStart { emit(false) }.transformLatest { retry ->
            emit(item to TitleTranslation(loading = true))
            val result = try { TitleTranslation(text = connections.translate(item.title, item.version, retry)) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                val failure = error as? TranslationFailure ?: TranslationFailure(TranslationProblem.UNAVAILABLE)
                TitleTranslation(error = failure.message, configure = failure.problem.configure)
            }
            emit(item to result)
        }
    }

    private val followed = follow?.actors?.map { rows -> rows.mapTo(hashSetOf(), Actor::key) } ?: flowOf(null)
    private val actorHints = follow?.actorLinks?.map { it.hints } ?: flowOf(emptyList())
    private val actorLookup = MutableStateFlow<ActorLookup?>(null)
    private var lookupJob: Job? = null
    private val settings = combine(preferences.values, library.offlinePolicy(), ::Pair)

    val state = combine(projected, translation, settings, magnets, feed) { snapshot, title, settings, magnets, feed ->
        val (prefs, cloud) = settings
        val item = snapshot.work.copy(comments = feed.reviews.items)
        val numbers = normalizeNumber(item.number)?.let(::libraryNumberAliases).orEmpty()
        val hashes = (item.magnets.asSequence() + magnets.search.results.values.asSequence().flatten())
            .mapNotNull { CatalogParser.magnetHash(it.uri) }.toSet()
        val relevant = feed.copy(hints = feed.hints.filter { (item.flags and it.status.bit == 0) == it.removing },
            downloads = feed.downloads.filter { it.number in numbers || it.hash?.lowercase() in hashes })
        val currentTitle = title?.takeIf { (request, _) ->
            prefs.translate && visible.value && !snapshot.loading && request.version == connections.translationVersion.value &&
                request.title == detailTitle(item.title, item.displayNumber ?: item.number).trim()
        }?.second
        DetailUiState(item, snapshot.loading, snapshot.issue, currentTitle, prefs.showOriginalTitle, magnets, prefs.stillColumns, cloud.defaultCloud, relevant,
            cached = snapshot.stale, fileSelection115 = cloud.fileSelection115)
    }.combine(followed) { state, keys -> state.copy(followed = keys) }
        .combine(actorHints) { state, hints ->
            state.copy(actorHints = hints.filter { hint -> state.work.cast.any { it.key == hint.id } })
        }
        .combine(actorLookup) { state, lookup -> state.copy(actorLookup = lookup) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, DetailUiState(seed, loading = seed.source.online))

    init {
        viewModelScope.launch {
            try { library.recordVisit(seed) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error, "浏览记录保存失败。"))) }
        }
        reviews.reset(false, seed.comments)
        load(refresh = false)
        viewModelScope.launch {
            combine(raw, preferences.values, library.sheetPolicy) { data, prefs, policy ->
                val number = data.work.number?.takeIf {
                    !data.loading && data.issue == null && data.work.eligible && !it.startsWith("JAVDB-") && it.length <= 64
                }
                val sources = if (number == null) emptyList() else SheetSource.entries.filter {
                    it.name !in policy.disabled && it.name !in prefs.disabledSheets
                }
                DetailSheet.Target(number, sources, prefs.dataSaver || policy.manual || !data.work.source.online)
            }.distinctUntilChanged().collect { target -> sheet.configure(target, visible.value) }
        }
        viewModelScope.launch {
            val site = seed.source.sessionSite
            var previous = catalog.sessionVersions.value
            catalog.sessionVersions.collect { versions ->
                val cloud = magnets.value.loginSite
                if (cloud != null && versions[cloud] != previous[cloud]) {
                    // A fresh session permits a new explicit submission, never replay the old one.
                    magnets.update { it.copy(loginSite = null, feedback = null) }
                }
                if (versions[site] != previous[site]) {
                    if (raw.value.stale) {
                        // Another account's copy must leave the screen before anything else happens.
                        val retry = visible.value || raw.value.issue != null
                        generation++
                        job?.cancel()
                        job = null
                        raw.value = Load(seed, loading = true)
                        reviews.reset(false, seed.comments)
                        if (retry) load(refresh = true)
                    } else if (raw.value.loading || raw.value.issue?.loginSite == site) {
                        if (visible.value || raw.value.issue != null) load(refresh = true)
                    } else resetTabs(raw.value.work)
                }
                previous = versions
            }
        }
    }

    private fun resetTabs(work: Work) {
        val enabled = JavDbTabs.supports(work)
        reviews.reset(enabled, work.comments)
        lists.reset(enabled)
        if (visible.value) { reviews.resume(); lists.resume() }
    }

    override fun onCleared() { sheet.close() }

    fun onEvent(event: DetailUiEvent) {
        when (event) {
            is DetailUiEvent.RetryActorLink -> if (event.hint in state.value.actorHints) viewModelScope.launch {
                follow?.retryActorLink(event.hint)
            }
            is DetailUiEvent.ToggleActor -> {
                val current = state.value
                val keys = current.followed ?: return
                if (follow == null || event.actor !in current.work.cast || !CatalogParser.siteId.matches(event.actor.id)) return
                viewModelScope.launch {
                    try { follow.follow(event.actor, event.actor.key !in keys) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (error: Exception) { notify(Notice(operationError(error))) }
                }
            }
            is DetailUiEvent.ResolveActor -> {
                lookupJob?.cancel()
                val name = event.name
                actorLookup.value = name?.let(::ActorLookup)
                if (name != null) lookupJob = viewModelScope.launch {
                    try {
                        val rows = catalog.list(CatalogQuery(text = name, actorSearch = true)).actors
                        ensureActive()
                        actorLookup.value = ActorLookup(name, loading = false, actors = rows)
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (error: Exception) {
                        ensureActive()
                        actorLookup.value = ActorLookup(name, loading = false, issue = issue(error, "搜索演员失败。"))
                    }
                }
            }
            is DetailUiEvent.StillColumns -> viewModelScope.launch {
                try { preferences.update { it.copy(stillColumns = event.count) } }
                catch (cancel: CancellationException) { throw cancel }
                catch (error: Exception) { notify(Notice(operationError(error, "剧照排布保存失败。"))) }
            }
            is DetailUiEvent.ToggleFlag -> {
                val item = state.value.work
                val enabled = item.flags and event.status.bit == 0
                actions.edit(listOf(item), WorkEdit.Flag(event.status, enabled))
            }
            is DetailUiEvent.LoadSheet -> if (visible.value) sheet.request(event.source, event.refresh)
            is DetailUiEvent.SheetViewport -> sheet.viewport(event.nearby)
            is DetailUiEvent.SheetFailed -> sheet.failed(event.image)
            DetailUiEvent.NextReviews -> if (visible.value) reviews.next()
            DetailUiEvent.NextLists -> if (visible.value) lists.next()
            is DetailUiEvent.RetryLink -> if (visible.value && linkRetry?.isActive != true) linkRetry = viewModelScope.launch {
                try { links?.retry(state.value.work, event.status) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: io.github.teamper.jhs.parsers.ProtectedReview) { notify(Notice("原站有短评，请到 JavDB 手动处理。")) }
                catch (error: Exception) { notify(Notice(operationError(error))) }
            }
            is DetailUiEvent.Edit -> actions.edit(listOf(state.value.work), event.edit)
            is DetailUiEvent.Visible -> {
                visible.value = event.value
                if (event.value) { reviews.resume(); lists.resume(); sheet.resume() }
                if (!event.value) {
                    sheet.pause()
                    linkRetry?.cancel()
                    reviews.pause()
                    lists.pause()
                    search.cancel()
                    submission?.cancel()
                    magnets.update { it.copy(submitting = null) }
                    if (raw.value.loading) {
                        generation++
                        job?.cancel()
                        job = null
                    }
                } else if (raw.value.loading && job == null) load(refresh = false)
            }
            DetailUiEvent.RetryDetail -> load(refresh = true)
            DetailUiEvent.RetryTranslation -> if (visible.value && state.value.title?.error != null) translationRetry.tryEmit(true)
            DetailUiEvent.CancelMagnets -> search.cancel()
            is DetailUiEvent.FindMagnets, DetailUiEvent.RetryMagnets -> {
                val number = raw.value.work.searchNumber() ?: return
                if (!visible.value || magnets.value.busy) return
                if (event is DetailUiEvent.FindMagnets) search.start(number, event.source) else search.retry(number)
            }
            is DetailUiEvent.SubmitMagnet -> {
                val work = state.value.work
                val number = normalizeNumber(raw.value.work.number) ?: return
                if (!visible.value || magnets.value.busy || raw.value.loading || raw.value.stale || !work.eligible ||
                    event.site !in setOf("one115", "pan123") || normalizeNumber(work.number) !in libraryNumberAliases(number) ||
                    event.session != catalog.sessionVersions.value[event.site]) return
                if (event.magnet !in MagnetResults(raw.value.work.magnets, magnets.value.search).items) return
                if (state.value.feed.downloads.downloadPlan(work.number, event.site, event.magnet.uri)
                        ?.accepts(event.confirmation) != true) return
                submit(event, work)
            }
        }
    }

    private fun submit(event: DetailUiEvent.SubmitMagnet, work: Work) {
        magnets.update { it.copy(submitting = event, feedback = null, loginSite = null, result = null) }
        submission = viewModelScope.launch {
            try {
                if (event.session != catalog.sessionVersions.value[event.site]) return@launch
                var failure: DetailIssue? = null
                val outcome = try { submitMagnet(event.site, work, event.magnet, event.confirmation) }
                catch (cancel: CancellationException) {
                    ensureActive()
                    SubmissionResult("投递未确认，请在下载任务中核对。")
                }
                catch (error: Exception) {
                    failure = issue(error, "投递未确认，请在下载任务中核对。")
                    SubmissionResult(failure.message)
                }
                ensureActive()
                if (!visible.value || magnets.value.submitting !== event) return@launch
                magnets.update { it.copy(feedback = outcome.message.takeIf { outcome.receipt == null },
                    result = outcome.receipt, loginSite = failure?.loginSite) }
                notify(Notice(outcome.message))
            } finally {
                magnets.update { if (it.submitting === event) it.copy(submitting = null) else it }
            }
        }
    }

    private fun load(refresh: Boolean) {
        if (!seed.source.online) return
        job?.cancel()
        val token = ++generation
        raw.update { it.copy(loading = true, issue = null) }
        job = viewModelScope.launch {
            try {
                if (!refresh && !raw.value.stale) catalog.cachedDetail(seed)?.let { stored ->
                    if (token != generation) return@launch
                    raw.update { it.copy(work = stored, stale = true) }
                    // Only the comments that came with the copy. Paging starts once, after the fresh load.
                    reviews.reset(false, stored.comments)
                }
                val new = catalog.detail(seed, refresh)
                if (token == generation) {
                    if (new.searchNumber() != raw.value.work.searchNumber()) search.reset()
                    raw.value = Load(new)
                    resetTabs(new)
                }
            } catch (cancel: CancellationException) {
                // A login page can interrupt the refresh; the stored copy must not become ready.
                if (token == generation && raw.value.stale) raw.update { it.copy(issue = DetailIssue("刷新已中断，请重试。", null)) }
                throw cancel
            }
            catch (error: Exception) {
                if (token == generation) raw.update { it.copy(issue = issue(error, "详情读取失败。")) }
            } finally {
                if (token == generation) raw.update { it.copy(loading = false) }
            }
        }
    }

    private data class TranslationRequest(val title: String, val version: Int)
}

data class ActorCatalog(
    val profile: Actor,
    val works: List<Work> = emptyList(),
    val nextPage: Int? = null,
    val loading: Boolean = false,
    val issue: DetailIssue? = null,
    val refreshing: Boolean = false,
)

data class ActorDetailUiState(
    val catalog: ActorCatalog, val following: Boolean = false, val compact: Boolean = false,
    val autoPage: Boolean = true, val hint: ActorLinkHint? = null,
)

sealed interface ActorDetailUiEvent {
    data object ToggleFollow : ActorDetailUiEvent
    data class RetryLink(val hint: ActorLinkHint) : ActorDetailUiEvent
    data object Refresh : ActorDetailUiEvent
    data object Retry : ActorDetailUiEvent
    data object NextPage : ActorDetailUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class ActorDetailViewModel(
    private val seed: Actor,
    private val catalog: CatalogRepository,
    private val follow: FollowRepository,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    private val notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val raw = MutableStateFlow(ActorCatalog(seed))
    private val rawWorks = if (seed.source.online) raw.map { it.works }.distinctUntilChanged()
        else follow.updates.map { list -> list.filter { it.actor.key == seed.key }.map(FollowWork::work).distinctBy(Work::key) }
    private val projected = rawWorks.flatMapLatest { works -> catalog.observeCards(works) }
    private var job: Job? = null
    private var page = 1
    private var generation = 0
    val state = combine(raw, projected, follow.actors, preferences.values, follow.actorLinks) { raw, works, actors, prefs, links ->
        ActorDetailUiState(raw.copy(works = works), actors.any { it.key == seed.key }, prefs.compact, prefs.autoPage,
            links.hints.find { it.id == seed.key })
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ActorDetailUiState(raw.value))

    init {
        load()
        viewModelScope.launch {
            val site = seed.source.sessionSite
            var previous = catalog.sessionVersions.value[site]
            catalog.sessionVersions.collect { versions ->
                if (previous != versions[site] && (raw.value.loading || raw.value.issue?.loginSite == site)) load()
                previous = versions[site]
            }
        }
    }

    fun onEvent(event: ActorDetailUiEvent) {
        when (event) {
            is ActorDetailUiEvent.RetryLink -> if (event.hint == state.value.hint) viewModelScope.launch {
                follow.retryActorLink(event.hint)
            }
            ActorDetailUiEvent.ToggleFollow -> viewModelScope.launch {
                val current = state.value
                try {
                    follow.follow(current.catalog.profile, !current.following)
                    notify(Notice(if (current.following) "已取消关注" else "已关注 " + current.catalog.profile.name))
                } catch (cancel: CancellationException) { throw cancel }
                catch (error: Exception) { notify(Notice(operationError(error))) }
            }
            ActorDetailUiEvent.Refresh -> if (!raw.value.refreshing) { page = 1; load(refreshing = true) }
            ActorDetailUiEvent.Retry -> if (!raw.value.loading) load()
            ActorDetailUiEvent.NextPage -> {
                val item = raw.value
                if (item.loading || item.issue != null) return
                page = item.nextPage ?: return
                load()
            }
        }
    }

    private fun load(refreshing: Boolean = raw.value.refreshing) {
        if (!seed.source.online) return
        val requested = page
        job?.cancel()
        val token = ++generation
        raw.update { it.copy(loading = true, issue = null, refreshing = refreshing) }
        job = viewModelScope.launch {
            try {
                val remote = catalog.actor(seed, requested)
                if (token != generation) return@launch
                val works = if (requested == 1) remote.works else (raw.value.works + remote.works).distinctBy(Work::key)
                raw.value = ActorCatalog(remote.actor ?: seed, works, remote.nextPage)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (token == generation) raw.update { it.copy(issue = issue(error, "演员作品读取失败。")) }
            } finally {
                if (token == generation) raw.update { it.copy(loading = false, refreshing = false) }
            }
        }
    }
}
