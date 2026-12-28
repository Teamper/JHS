package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.teamper.jhs.data.MediaItem
import io.github.teamper.jhs.cloud.SubtitleDestination
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.CloudFile
import io.github.teamper.jhs.model.Subtitle
import kotlinx.coroutines.flow.collect
import androidx.compose.material3.Text

@Composable
fun ResourceScreen(
    request: ResourceRequest,
    model: ResourceViewModel,
    login: (String, String?) -> Unit,
    external: (String, Boolean) -> Unit,
    saveSubtitle: (String, ByteArray) -> Unit,
    copy: (String) -> Unit,
    dismiss: () -> Unit,
    viewTask: (DownloadReceipt) -> Unit = {},
) {
    val ui by model.state.collectAsStateWithLifecycle()
    val latestDismiss by rememberUpdatedState(dismiss)
    val latestExport by rememberUpdatedState(saveSubtitle)
    val latestExternal by rememberUpdatedState(external)
    val activity = LocalContext.current.findActivity()
    DisposableEffect(model, request, activity) {
        onDispose {
            if (activity?.isChangingConfigurations != true && model.state.value?.request === request) model.close()
        }
    }
    LaunchedEffect(model) {
        model.effects.collect { effect ->
            when (effect) {
                is ResourceEffect.OpenSite -> {
                    latestExternal(effect.url, false)
                    latestDismiss()
                }
                is ResourceEffect.ExportSubtitle -> latestExport(effect.name, effect.bytes)
            }
        }
    }
    val state = ui?.takeIf { it.request === request } ?: return
    val action = state.request.action
    val work = state.work
    if (action == DetailAction.MEDIA) {
        MediaLibraryPanel(state, model, external)
        return
    }
    if (action.isMagnetPanel) {
        QuickOfflineSheet(state, { if (model.state.value?.request === request) model.onEvent(it) },
            copy, { login(it, null) }, { if (model.state.value?.request === request) dismiss() }, viewTask)
        return
    }
    val video = state.video
    if (video != null) {
        val source = model.external(work)
        VideoViewer(video, model.playbackClient, source, dismiss, openOriginal = source?.let { { external(it, false) } },
            onPlaybackFailure = if (state.originalPlaying) ({ model.onEvent(ResourceEvent.PlaybackFailed(video)) }) else null)
        return
    }
    if (state.gallery.isNotEmpty()) {
        GalleryViewer(state.gallery, dismiss)
        return
    }

    GlassSheet(dismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(action.label)
            if (!state.ready && !action.isMagnetPanel) {
                val retry = PlaceholderAction("重试") { model.onEvent(ResourceEvent.Refresh) }
                val site = state.loginSite
                when {
                    state.busy -> ListRowSkeleton()
                    site != null -> StatePlaceholder(Glyph.LOCK, "来源需要验证", description = state.message,
                        primary = PlaceholderAction("打开官方登录或验证") { login(site, null) }, secondary = retry)
                    else -> StatePlaceholder(Glyph.ERROR, "资源读取失败", description = state.message, primary = retry)
                }
                return@Column
            }
            if (state.busy) LoadingProgress()
            state.message?.let { Text(it, color = jhsPalette.secondary) }
            state.loginSite?.let { site -> Pill("打开官方登录或验证", { login(site, null) }, compact = true) }
            when (action) {
                DetailAction.WANTED, DetailAction.WATCHED -> {
                    var score by remember(work.key) { mutableStateOf(work.personalRating) }
                    if (action == DetailAction.WATCHED) ChipRail {
                        for (stars in 1..5) TextAction(stars.toString(), { score = stars },
                            color = if (score == stars) jhsPalette.accent else jhsPalette.secondary, icon = Glyph.STAR)
                    }
                    PrimaryActionButton("确认原站操作", { model.onEvent(ResourceEvent.Review(action == DetailAction.WATCHED, score)) },
                        enabled = !state.busy && (action != DetailAction.WATCHED || score != null))
                }
                DetailAction.FILES -> FileOptions(state, model, login, external)
                DetailAction.SUBTITLES -> SubtitleOptions(state, model::onEvent)
                DetailAction.COLLECTIONS -> {
                    for (item in state.lists) SettingRow(item.name, if (item.checked) "已加入" else null,
                        onClick = if (item.disabled || state.busy) null else ({ model.onEvent(ResourceEvent.ChangeList(item)) }))
                    if (state.lists.isEmpty() && !state.busy) Pill("刷新", { model.onEvent(ResourceEvent.Refresh) }, compact = true)
                }
                else -> if (!state.busy) Pill("重试", { model.onEvent(ResourceEvent.Refresh) }, compact = true)
            }
        }
    }
}

@Composable
private fun MediaLibraryPanel(state: ResourceUiState, model: ResourceViewModel, external: (String, Boolean) -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val lifecycleState by lifecycle.currentStateAsState()
    fun close() {
        if (model.state.value?.request === state.request) model.close()
    }
    fun open(item: MediaItem) {
        if (lifecycle.currentState == Lifecycle.State.RESUMED) model.takeMediaUrl(state, item)?.let { external(it, true) }
    }
    LifecycleResumeEffect(model, state.request) { onPauseOrDispose { close() } }
    if (lifecycleState != Lifecycle.State.RESUMED) {
        LaunchedEffect(state.request) { close() }
        return
    }
    val direct = state.directMediaItem()
    if (direct != null) {
        LaunchedEffect(direct) { open(direct) }
        return
    }
    GlassSheet(::close) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            SectionTitle(if (state.hits.isEmpty()) "Emby / Jellyfin" else "选择已有视频", Modifier.weight(1f))
            TextAction("关闭", ::close)
        }
        if (state.busy) LoadingProgress()
        state.message?.let { Text(it, color = jhsPalette.secondary) }
        state.hits.forEachIndexed { index, item ->
            SettingRow(item.title, detail = item.provider + " · 版本 " + (index + 1), icon = Glyph.PLAY,
                onClick = { open(item) })
        }
        if (!state.busy) TextAction("重新查询", {
            if (model.state.value === state) model.onEvent(ResourceEvent.Refresh)
        }, icon = Glyph.REFRESH)
    }
}

// A failing server might also hold another version. Keep the successful rows available for explicit selection.
internal fun ResourceUiState.directMediaItem() = hits.singleOrNull()?.takeIf {
    request.action == DetailAction.MEDIA && !busy && message == null
}

@Composable
private fun FileOptions(state: ResourceUiState, model: ResourceViewModel, login: (String, String?) -> Unit, external: (String, Boolean) -> Unit) {
    var selected by remember(state.work.key) { mutableStateOf<CloudFile?>(null) }
    var name by remember(state.work.key) { mutableStateOf("") }
    LaunchedEffect(state.files) { if (selected !in state.files) selected = null }
    for (file in state.files.take(50)) SettingRow(file.title, onClick = { selected = file; name = file.title })
    selected?.let { file ->
        FormField(name, { name = it.take(256) }, "新文件名", validate = { value ->
            "请输入文件名。".takeIf { value.isBlank() }
        })
        ChipRail {
            Pill("确认改名", { model.onEvent(ResourceEvent.Rename(file, name)) }, compact = true, enabled = !state.busy)
            model.play(file)?.let { url ->
                Pill("网页登录播放", { login("one115", url) }, compact = true)
                Pill("外部打开", { external(url, false) }, compact = true)
            }
        }
    }
    if (!state.busy) Pill("刷新", { model.onEvent(ResourceEvent.Refresh) }, compact = true)
}

@Composable
private fun SubtitleOptions(state: ResourceUiState, event: (ResourceEvent) -> Unit) {
    var subtitle by remember(state.work.key) { mutableStateOf<Subtitle?>(null) }
    var target by remember(state.work.key, state.subtitleTargets) { mutableStateOf<SubtitleDestination?>(null) }
    for (item in state.subtitles) SettingRow(item.title, icon = Glyph.SUBTITLES, checked = subtitle == item,
        onClick = { if (!state.busy) subtitle = item })
    subtitle?.let { item ->
        ChipRail {
            Pill("保存到本地", { event(ResourceEvent.SaveSubtitle(item)) }, compact = true, enabled = !state.busy, icon = Glyph.DOWNLOAD)
            if (state.work.eligible) Pill("匹配 115 视频", { target = null; event(ResourceEvent.MatchSubtitle) }, compact = true,
                enabled = !state.busy, icon = Glyph.CLOUD)
        }
        if (state.subtitleTargets.isNotEmpty()) Group("选择同目录视频") {
            for (file in state.subtitleTargets) SettingRow(file.file.title, checked = target === file,
                onClick = { if (!state.busy) target = file })
        }
        target?.let { result ->
            Pill("上传到 115", { event(ResourceEvent.UploadSubtitle(item, result)) }, active = true,
                enabled = !state.busy, icon = Glyph.CLOUD)
        }
    }
    if (state.subtitles.isEmpty() && !state.busy) Pill("查询", { event(ResourceEvent.Refresh) }, compact = true)
}
