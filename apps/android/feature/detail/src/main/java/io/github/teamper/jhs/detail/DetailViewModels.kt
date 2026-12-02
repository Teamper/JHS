package io.github.teamper.jhs.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.ConnectionSettings
import io.github.teamper.jhs.data.FollowRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DetailIssue(val message: String, val loginSite: String?)
private fun issue(error: Exception, fallback: String) =
    DetailIssue(operationError(error, fallback), (error as? CatalogAccessRequired)?.site)

data class DetailUiState(
    val work: Work,
    val loading: Boolean = false,
    val issue: DetailIssue? = null,
    val title: TitleTranslation? = null,
    val showOriginalTitle: Boolean = true,
    val magnets: MagnetPreview = MagnetPreview(),
)

data class MagnetPreview(val matches: List<Magnet> = emptyList(), val busy: Boolean = false)

sealed interface DetailUiEvent {
    data class ToggleFlag(val status: Status) : DetailUiEvent
    data class Edit(val edit: WorkEdit) : DetailUiEvent
    data object RetryDetail : DetailUiEvent
    data object RetryTranslation : DetailUiEvent
    data class Visible(val value: Boolean) : DetailUiEvent
    data class FindMagnets(val source: String) : DetailUiEvent
    data class SubmitMagnet(val site: String, val magnet: Magnet) : DetailUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class DetailViewModel(
    private val seed: Work,
    private val catalog: CatalogRepository,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    connections: ConnectionSettings,
    private val notify: (Notice) -> Unit,
    private val findMagnets: suspend (String, String) -> List<Magnet>,
    private val submitMagnet: suspend (String, Work, Magnet) -> String,
) : ViewModel() {
    private data class Load(val work: Work, val loading: Boolean = false, val issue: DetailIssue? = null)
    val actions = WorkActions(viewModelScope, library, notify)
    private val raw = MutableStateFlow(Load(seed, loading = seed.source.online))
    private val translationRetry = MutableStateFlow(0)
    private val visible = MutableStateFlow(false)
    private val magnets = MutableStateFlow(MagnetPreview())
    private var job: Job? = null
    private var generation = 0

    private val projected = raw.map { it.work }.distinctUntilChanged().flatMapLatest { current ->
        combine(catalog.observeCards(listOf(current), hideBlocked = false), catalog.observeCards(current.related), library.rules) { works, related, rules ->
            val item = works.single()
            item.copy(related = related, comments = item.comments.filter { comment ->
                rules.review.none { comment.text.contains(it, ignoreCase = true) }
            })
        }
    }

    private val translation = combine(raw, preferences.values, connections.translationVersion, translationRetry, visible) { result, prefs, version, retry, visible ->
        TranslationRequest(result.work.title, version, retry, prefs.translate && visible && !result.loading)
    }.distinctUntilChanged().flatMapLatest { item ->
        if (!item.enabled || item.title.isBlank()) flowOf(null)
        else flow<TitleTranslation?> {
            emit(TitleTranslation(loading = true))
            try { emit(TitleTranslation(text = connections.translate(item.title, item.version, retry = item.retry > 0))) }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { emit(TitleTranslation(error = "翻译暂时失败，请重试或检查服务配置。")) }
        }
    }

    val state = combine(raw, projected, translation, preferences.values, magnets) { raw, work, title, prefs, magnets ->
        DetailUiState(work, raw.loading, raw.issue, title, prefs.showOriginalTitle, magnets)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, DetailUiState(seed, loading = seed.source.online))

    init {
        viewModelScope.launch {
            try { library.recordVisit(seed) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error, "浏览记录保存失败。"))) }
        }
        load(refresh = false)
        viewModelScope.launch {
            val site = seed.source.sessionSite
            var previous = catalog.sessionVersions.value[site]
            catalog.sessionVersions.collect { versions ->
                if (versions[site] != previous && (raw.value.loading || raw.value.issue?.loginSite == site)) load(refresh = true)
                previous = versions[site]
            }
        }
    }

    fun onEvent(event: DetailUiEvent) {
        when (event) {
            is DetailUiEvent.ToggleFlag -> {
                val item = state.value.work
                actions.edit(listOf(item), WorkEdit.Flag(event.status, item.flags and event.status.bit == 0))
            }
            is DetailUiEvent.Edit -> actions.edit(listOf(state.value.work), event.edit)
            is DetailUiEvent.Visible -> visible.value = event.value
            DetailUiEvent.RetryDetail -> load(refresh = true)
            DetailUiEvent.RetryTranslation -> translationRetry.update { it + 1 }
            is DetailUiEvent.FindMagnets -> {
                val number = state.value.work.number ?: return
                magnetAction {
                    val matches = findMagnets(event.source, number)
                    magnets.update { it.copy(matches = mergeMagnets(it.matches, matches)) }
                    if (matches.isEmpty()) notify(Notice("该来源暂无匹配条目。"))
                }
            }
            is DetailUiEvent.SubmitMagnet -> {
                val work = state.value.work
                magnetAction { notify(Notice(submitMagnet(event.site, work, event.magnet))) }
            }
        }
    }

    private fun magnetAction(action: suspend () -> Unit) {
        if (magnets.value.busy) return
        magnets.update { it.copy(busy = true) }
        viewModelScope.launch {
            try { action() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error, "磁力操作失败，请重试。"))) }
            finally { magnets.update { it.copy(busy = false) } }
        }
    }

    private fun load(refresh: Boolean) {
        if (!seed.source.online) return
        job?.cancel()
        val token = ++generation
        raw.update { it.copy(loading = true, issue = null) }
        job = viewModelScope.launch {
            try {
                val new = catalog.detail(seed, refresh)
                if (token == generation) raw.value = Load(new)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (token == generation) raw.update { it.copy(issue = issue(error, "详情读取失败。")) }
            } finally {
                if (token == generation) raw.update { it.copy(loading = false) }
            }
        }
    }

    private data class TranslationRequest(val title: String, val version: Int, val retry: Int, val enabled: Boolean)
}

data class ActorCatalog(
    val profile: Actor,
    val works: List<Work> = emptyList(),
    val nextPage: Int? = null,
    val loading: Boolean = false,
    val issue: DetailIssue? = null,
    val refreshing: Boolean = false,
)

data class ActorDetailUiState(val catalog: ActorCatalog, val following: Boolean = false, val compact: Boolean = false, val autoPage: Boolean = true)

sealed interface ActorDetailUiEvent {
    data object ToggleFollow : ActorDetailUiEvent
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
    val state = combine(raw, projected, follow.actors, preferences.values) { raw, works, actors, prefs ->
        ActorDetailUiState(raw.copy(works = works), actors.any { it.key == seed.key }, prefs.compact, prefs.autoPage)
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
