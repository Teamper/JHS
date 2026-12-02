package io.github.teamper.jhs.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.SubtitleDestination
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.ConnectionSettings
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.feature.common.operationError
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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

data class ResourceRequest(val work: Work, val action: DetailAction, val fetchDetail: Boolean = false)

data class ResourceUiState(
    val request: ResourceRequest,
    val work: Work = request.work,
    val ready: Boolean = !request.fetchDetail,
    val busy: Boolean = false,
    val message: String? = null,
    val loginSite: String? = null,
    val video: String? = null,
    val gallery: List<Stills> = emptyList(),
    val magnets: List<Magnet> = work.magnets,
    val files: List<CloudFile> = emptyList(),
    val subtitles: List<Subtitle> = emptyList(),
    val subtitleTargets: List<SubtitleDestination> = emptyList(),
    val lists: List<JavDbCollection> = emptyList(),
    val comments: List<Comment> = emptyList(),
    val hits: List<MediaHit> = emptyList(),
)

sealed interface ResourceEvent {
    data object Refresh : ResourceEvent
    data class FindMagnets(val source: String) : ResourceEvent
    data class Submit(val site: String, val magnet: Magnet) : ResourceEvent
    data class Review(val watched: Boolean, val score: Int) : ResourceEvent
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
    private val library: LibraryRepository,
    private val connections: ConnectionSettings,
    private val media: MediaRepository,
    private val cloud: CloudRepository,
    private val javdb: JavDbRepository,
    val playbackClient: OkHttpClient,
) : ViewModel() {
    private val current = MutableStateFlow<ResourceUiState?>(null)
    val state = current.asStateFlow()
    private val outputs = Channel<ResourceEffect>(Channel.BUFFERED)
    val effects = outputs.receiveAsFlow()
    private var task: Job? = null
    private var generation = 0

    init {
        viewModelScope.launch {
            var prior = catalog.sessionVersions.value
            catalog.sessionVersions.collect { versions ->
                val active = current.value
                val site = active?.request?.work?.source?.sessionSite
                if (site != null && versions[site] != prior[site] && (active.loginSite == site || active.busy)) {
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
        current.value = ResourceUiState(request)
        if (request.fetchDetail || request.action !in setOf(DetailAction.MAGNETS, DetailAction.CLOUD, DetailAction.WANTED, DetailAction.WATCHED)) {
            refresh()
        }
    }

    fun close() {
        generation++
        task?.cancel()
        current.value = null
        while (outputs.tryReceive().isSuccess) Unit
    }

    fun external(work: Work) = catalog.external(work)?.toString()
    fun play(file: CloudFile) = cloud.play115(file)

    fun onEvent(event: ResourceEvent) {
        when (event) {
            ResourceEvent.Refresh -> refresh()
            is ResourceEvent.FindMagnets -> run { state ->
                val new = media.magnets(event.source, requireNumber(state.work))
                state.copy(magnets = mergeMagnets(state.magnets, new), message = emptyMessage(new, "该来源暂无匹配条目。"))
            }
            is ResourceEvent.Submit -> run { state -> state.copy(message = cloud.submit(event.site, state.work, event.magnet)) }
            is ResourceEvent.Review -> run { state -> state.copy(message = javdb.review(state.work, event.watched, event.score)) }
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

    private fun refresh() = run { current ->
        val work = if (current.ready) current.work else catalog.detail(current.request.work)
        val ready = current.copy(work = work, ready = true, magnets = if (current.ready) current.magnets else work.magnets)
        when (ready.request.action) {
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
            DetailAction.LONG -> {
                val images = media.longImages(work)
                ready.copy(gallery = images, message = emptyMessage(images, "暂无匹配长缩略图。"))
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
            DetailAction.COMMENTS -> {
                val filters = library.rules.first().review
                val comments = javdb.comments(work).filter { comment -> filters.none { comment.text.contains(it, ignoreCase = true) } }
                ready.copy(comments = comments, message = emptyMessage(comments, "暂无可显示的评论。"))
            }
            DetailAction.MEDIA -> {
                val configured = listOf("emby", "jellyfin").mapNotNull { kind -> connections.serverConfig(kind)?.let { kind to it } }
                if (configured.isEmpty()) return@run ready.copy(message = "请先在「我的」连接 Emby 或 Jellyfin。")
                val hits = configured.flatMap { (kind, settings) ->
                    media.searchServer(settings.first, settings.second, requireNumber(work), kind == "jellyfin")
                }
                ready.copy(hits = hits, message = emptyMessage(hits, "媒体库暂无匹配作品。"))
            }
            DetailAction.SITE -> {
                val url = external(work) ?: return@run ready.copy(message = "原站地址无效。")
                outputs.send(ResourceEffect.OpenSite(url))
                ready
            }
            else -> ready
        }
    }

    private fun run(action: suspend (ResourceUiState) -> ResourceUiState) {
        val source = current.value ?: return
        if (source.busy) return
        val token = ++generation
        val busy = source.copy(busy = true, message = null, loginSite = null)
        current.value = busy
        task = viewModelScope.launch {
            try {
                val result = action(busy)
                if (token == generation) current.value = result.copy(busy = false)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (token == generation) current.value = busy.copy(busy = false,
                    message = operationError(error, "操作未完成，请重试。"), loginSite = (error as? CatalogAccessRequired)?.site)
            }
        }
    }

    private fun requireNumber(work: Work) = work.number ?: error("缺少番号。")
    private fun allowed(url: String?) = url?.takeIf { SessionBoundary.https(it)?.let(ProviderParser::mediaAllowed) == true }
    private fun emptyMessage(values: List<*>, message: String) = message.takeIf { values.isEmpty() }
}

internal fun mergeMagnets(old: List<Magnet>, additions: List<Magnet>): List<Magnet> =
    (old + additions).groupBy(Magnet::uri).values.map { entries ->
        entries.first().copy(subtitle = entries.any(Magnet::subtitle),
            metadata = entries.firstOrNull { it.metadata.isNotBlank() }?.metadata.orEmpty())
    }
