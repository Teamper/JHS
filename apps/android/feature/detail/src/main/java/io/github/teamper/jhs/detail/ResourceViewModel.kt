package io.github.teamper.jhs.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.DownloadPlan
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.cloud.SubtitleDestination
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.OfflinePolicy
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.combine
import io.github.teamper.jhs.data.MediaItem
import io.github.teamper.jhs.data.MediaLibraryLookup
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbCollection
import io.github.teamper.jhs.parsers.JavDbRepository
import io.github.teamper.jhs.parsers.MediaRepository
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.SubtitleFormat
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

data class ResourceRequest(val work: Work, val action: DetailAction, val fetchDetail: Boolean = false)

internal val DetailAction.isMagnetPanel get() = this == DetailAction.MAGNETS || this == DetailAction.CLOUD

data class ResourceUiState(
    val request: ResourceRequest,
    val work: Work = request.work,
    val ready: Boolean = !request.fetchDetail,
    val busy: Boolean = false,
    val message: String? = null,
    val loginSite: String? = null,
    val video: String? = null,
    val originalPlaying: Boolean = false,
    val gallery: List<Stills> = emptyList(),
    val magnetSearch: MagnetSearchState = MagnetSearchState(),
    val downloads: List<DownloadReceipt> = emptyList(),
    val downloadsReady: Boolean = true,
    val sessions: Map<String, Int> = emptyMap(),
    val result: DownloadReceipt? = null,
    val nativeIssue: DetailIssue? = null,
    val files: List<CloudFile> = emptyList(),
    val subtitles: List<Subtitle> = emptyList(),
    val subtitleTargets: List<SubtitleDestination> = emptyList(),
    val lists: List<JavDbCollection> = emptyList(),
    val hits: List<MediaItem> = emptyList(),
    val mediaVersion: Int? = null,
    val offline: OfflinePolicy = OfflinePolicy(),
) {
    internal val magnetResults by lazy { MagnetResults(work.magnets, magnetSearch) }
    val magnets get() = magnetResults.items
}

sealed interface ResourceEvent {
    data object Refresh : ResourceEvent
    data class PlaybackFailed(val url: String) : ResourceEvent
    data class FindMagnets(val source: String = ALL_MAGNET_SOURCES) : ResourceEvent
    data object RetryMagnets : ResourceEvent
    data object CancelMagnets : ResourceEvent
    data class Submit(val site: String, val magnet: Magnet, val confirmation: DownloadPlan? = null,
        val session: Int? = null) : ResourceEvent
    data class Review(val watched: Boolean, val score: Int?) : ResourceEvent
    data class Rename(val file: CloudFile, val name: String) : ResourceEvent
    data class SaveSubtitle(val item: Subtitle) : ResourceEvent
    data object MatchSubtitle : ResourceEvent
    data class UploadSubtitle(val item: Subtitle, val target: SubtitleDestination) : ResourceEvent
    data class ChangeList(val item: JavDbCollection) : ResourceEvent
}

sealed interface ResourceEffect {
    data class OpenSite(val url: String) : ResourceEffect
    data class ExportSubtitle(val name: String, val bytes: ByteArray) : ResourceEffect
}

class ResourceViewModel(
    private val catalog: CatalogRepository,
    private val mediaLibrary: MediaLibraryLookup,
    private val media: MediaRepository,
    private val cloud: CloudRepository,
    private val javdb: JavDbRepository,
    val playbackClient: OkHttpClient,
    private val offline: Flow<OfflinePolicy> = flowOf(OfflinePolicy()),
) : ViewModel() {
    private val current = MutableStateFlow<ResourceUiState?>(null)
    val state = current.asStateFlow()
    private val outputs = Channel<ResourceEffect>(Channel.BUFFERED)
    val effects = outputs.receiveAsFlow()
    private var task: Job? = null
    private var mediaWatch: Job? = null
    private var receipts: Job? = null
    private var submitting = false
    private var generation = 0
    private val search = MagnetSearch(viewModelScope, media::magnets) { result ->
        current.value = current.value?.copy(magnetSearch = result)
    }

    init {
        viewModelScope.launch {
            var prior = catalog.sessionVersions.value
            catalog.sessionVersions.collect { versions ->
                val active = current.value?.let {
                    if (it.request.action.isMagnetPanel) it.copy(sessions = versions) else it
                }
                current.value = active
                val login = active?.loginSite ?: active?.nativeIssue?.loginSite
                val site = login ?: active?.request?.work?.source?.sessionSite
                // Refreshing the catalog session must never cancel or replay a cloud submission.
                if (!submitting && active != null && active.request.action != DetailAction.MEDIA &&
                    site != null && versions[site] != prior[site] && (login == site || active.busy)) {
                    task?.cancel()
                    current.value = active.copy(busy = false)
                    refresh()
                }
                prior = versions
            }
        }
    }

    fun open(request: ResourceRequest) {
        if (current.value?.request == request) return
        close()
        val revision = if (request.action == DetailAction.MEDIA) mediaLibrary.version.value else null
        current.value = ResourceUiState(request, downloadsReady = !request.action.isMagnetPanel, mediaVersion = revision,
            sessions = if (request.action.isMagnetPanel) catalog.sessionVersions.value else emptyMap())
        if (revision != null) mediaWatch = viewModelScope.launch {
            mediaLibrary.version.first { it != revision }
            if (current.value?.request === request) close()
        }
        if (request.action.isMagnetPanel) receipts = viewModelScope.launch {
            combine(cloud.downloads, offline, ::Pair).collect { (rows, policy) ->
                ensureActive()
                val active = current.value ?: return@collect
                if (active.request === request) current.value = active.copy(downloads = rows, downloadsReady = true, offline = policy)
            }
        }
        if (request.fetchDetail || request.action !in setOf(DetailAction.MAGNETS, DetailAction.CLOUD, DetailAction.WANTED, DetailAction.WATCHED)) {
            refresh()
        }
    }

    fun close() {
        generation++
        mediaWatch?.cancel()
        mediaWatch = null
        task?.cancel()
        receipts?.cancel()
        receipts = null
        submitting = false
        current.value = null
        search.reset()
        while (outputs.tryReceive().isSuccess) Unit
    }

    fun external(work: Work) = catalog.external(work)?.toString()
    fun play(file: CloudFile) = cloud.play115(file)

    // Consume once, on the main thread, immediately before opening the system browser.
    internal fun takeMediaUrl(state: ResourceUiState, item: MediaItem): String? {
        if (current.value !== state || state.busy || state.request.action != DetailAction.MEDIA ||
            state.mediaVersion != mediaLibrary.version.value || item !in state.hits) return null
        close()
        return item.url
    }

    fun onEvent(event: ResourceEvent) {
        when (event) {
            ResourceEvent.Refresh -> refresh()
            is ResourceEvent.PlaybackFailed -> {
                val playing = current.value ?: return
                if (playing.originalPlaying && playing.video == event.url && !playing.busy) {
                    current.value = playing.copy(video = null, originalPlaying = false)
                    refresh(skipOriginal = true)
                }
            }
            ResourceEvent.CancelMagnets -> {
                search.cancel()
                // Leaving the foreground retires this consumer. A durable draft can still be verified.
                if (submitting) {
                    generation++
                    task?.cancel()
                    submitting = false
                    current.value = current.value?.copy(busy = false, message = "投递未确认，请在下载任务中核对。")
                }
            }
            is ResourceEvent.FindMagnets, ResourceEvent.RetryMagnets -> {
                val active = current.value ?: return
                if (!active.request.action.isMagnetPanel || active.busy && active.ready) return
                val number = active.work.searchNumber() ?: return
                if (event is ResourceEvent.FindMagnets) search.start(number, event.source) else search.retry(number)
            }
            is ResourceEvent.Submit -> {
                val active = current.value ?: return
                if (!active.canConfirm(event) || event.session != catalog.sessionVersions.value[event.site]) return
                run(submitTo = event.site) { state ->
                    if (event.session != catalog.sessionVersions.value[event.site])
                        return@run state.copy(message = "账号已切换，请重新选择资源。")
                    val outcome = cloud.submit(event.site, state.work, event.magnet, event.confirmation)
                    state.copy(message = outcome.message, result = outcome.receipt)
                }
            }
            is ResourceEvent.Review -> run { state -> state.copy(message =
                if (javdb.review(state.work, event.watched, event.score)) "原站状态已更新" else "原站结果待核实") }
            is ResourceEvent.Rename -> run { state ->
                cloud.rename115(event.file, event.name)
                state.copy(files = cloud.search115(requireNumber(state.work)), message = "文件已改名")
            }
            is ResourceEvent.SaveSubtitle -> run { state ->
                val asset = media.download(event.item)
                val name = runCatching { SubtitleFormat.filename(state.work.number ?: "JHS", asset.extension) }
                    .getOrDefault("JHS." + asset.extension)
                outputs.send(ResourceEffect.ExportSubtitle(name, asset.bytes))
                state
            }
            ResourceEvent.MatchSubtitle -> run { state ->
                val matches = cloud.subtitleTargets(state.work)
                state.copy(subtitleTargets = matches, message = emptyMessage(matches, "115 暂无带目录信息的匹配视频。"))
            }
            is ResourceEvent.UploadSubtitle -> run { state ->
                state.copy(message = cloud.uploadSubtitle(state.work, event.target, media.download(event.item)))
            }
            is ResourceEvent.ChangeList -> run { state ->
                val lists = javdb.updateCollection(state.work, event.item)
                val latest = lists.firstOrNull { it.id == event.item.id }
                state.copy(lists = lists, message = if (latest != null && latest.checked != event.item.checked)
                    "原站清单已更新" else "原站结果待核实")
            }
        }
    }

    private fun refresh(skipOriginal: Boolean = false) = run { current ->
        if (current.request.action.isMagnetPanel) {
            if (current.ready && current.nativeIssue == null) return@run current
            // The four public searches may already be returning while the native detail is loading.
            val work = try { catalog.detail(current.request.work, refresh = current.nativeIssue != null) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                return@run requireNotNull(this.current.value).copy(ready = true, nativeIssue = issue(error, "站内磁力读取失败。"))
            }
            currentCoroutineContext().ensureActive()
            if (work.searchNumber() != current.work.searchNumber()) search.reset()
            return@run requireNotNull(this.current.value).copy(work = work, ready = true, nativeIssue = null)
        }
        val work = if (current.ready) current.work else catalog.detail(current.request.work)
        val ready = current.copy(work = work, ready = true)
        when (ready.request.action) {
            DetailAction.PREVIEW -> {
                val preview = resolvePreview(
                    original = { if (skipOriginal || !work.source.online) null else allowed(catalog.preview(work)) },
                    fallback = { allowed(media.dmm(work)) },
                )
                ready.copy(video = preview.url, originalPlaying = preview.original,
                    message = "原站与 DMM 暂无可播放的预告。".takeIf { preview.url == null })
            }
            DetailAction.ORIGINAL -> {
                val url = allowed(catalog.preview(work))
                ready.copy(video = url, message = "原站暂无可播放的公开预告。".takeIf { url == null })
            }
            DetailAction.DMM -> {
                val url = allowed(media.dmm(work))
                ready.copy(video = url, message = "DMM 暂无可播放的匹配预告。".takeIf { url == null })
            }
            DetailAction.STILLS -> {
                val images = work.stills.filter { allowed(it.url) != null }
                ready.copy(gallery = images, message = emptyMessage(images, "暂无可用剧照。"))
            }
            DetailAction.FILES -> {
                val files = cloud.search115(requireNumber(work))
                ready.copy(files = files, message = emptyMessage(files, "115 暂无匹配文件。"))
            }
            DetailAction.SUBTITLES -> {
                val subtitles = media.subtitles(requireNumber(work))
                ready.copy(subtitles = subtitles, message = emptyMessage(subtitles, "暂无匹配字幕。"))
            }
            DetailAction.COLLECTIONS -> {
                val lists = javdb.collections(work)
                ready.copy(lists = lists, message = emptyMessage(lists, "原站暂无个人清单。"))
            }
            DetailAction.MEDIA -> {
                val revision = requireNotNull(ready.mediaVersion)
                val result = mediaLibrary.resolve(work.searchNumber(), revision)
                currentCoroutineContext().ensureActive()
                if (mediaLibrary.version.value != revision) throw CancellationException("媒体库配置已更新")
                ready.copy(hits = result.hits, message = result.message)
            }
            DetailAction.SITE -> {
                val url = external(work) ?: return@run ready.copy(message = "原站地址无效。")
                outputs.send(ResourceEffect.OpenSite(url))
                ready
            }
            else -> ready
        }
    }

    private fun run(submitTo: String? = null, action: suspend (ResourceUiState) -> ResourceUiState) {
        val source = current.value ?: return
        if (source.busy) return
        val token = ++generation
        submitting = submitTo != null
        val progress = submitTo?.let { "正在投递到 " + (if (it == "one115") "115" else "123") + " 云盘…" }
        val busy = source.copy(busy = true, message = progress, loginSite = null, result = null, hits = emptyList())
        current.value = busy
        fun finish(result: ResourceUiState) {
            val latest = current.value ?: return
            if (token == generation) current.value = result.copy(busy = false,
                downloads = latest.downloads, downloadsReady = latest.downloadsReady, sessions = latest.sessions, offline = latest.offline)
        }
        task = viewModelScope.launch {
            try {
                val result = action(busy)
                finish(result)
            } catch (cancel: CancellationException) {
                if (submitTo == null) throw cancel
                ensureActive()
                finish(busy.copy(message = "投递未确认，请在下载任务中核对。"))
            } catch (error: Exception) {
                val problem = issue(error, "操作未完成，请重试。")
                finish(busy.copy(message = problem.message, loginSite = problem.loginSite))
            } finally {
                if (token == generation) submitting = false
            }
        }
    }

    private fun requireNumber(work: Work) = work.number ?: error("缺少番号。")
    private fun allowed(url: String?) = url?.takeIf { SessionBoundary.https(it)?.let(ProviderParser::mediaAllowed) == true }
    private fun emptyMessage(values: List<*>, message: String) = message.takeIf { values.isEmpty() }
}

internal fun ResourceUiState.canConfirm(choice: ResourceEvent.Submit) =
    request.action.isMagnetPanel && ready && downloadsReady && !busy && work.eligible && !magnetSearch.searching &&
        choice.session == sessions[choice.site] && choice.magnet in magnets &&
        downloads.downloadPlan(work.number, choice.site, choice.magnet.uri)
            ?.accepts(choice.confirmation) == true

internal data class PreviewSource(val url: String?, val original: Boolean)

internal suspend fun resolvePreview(original: suspend () -> String?, fallback: suspend () -> String?): PreviewSource {
    val url = try { original() }
    catch (cancel: CancellationException) { throw cancel }
    catch (_: Exception) { null }
    return if (url == null) PreviewSource(fallback(), false) else PreviewSource(url, true)
}
