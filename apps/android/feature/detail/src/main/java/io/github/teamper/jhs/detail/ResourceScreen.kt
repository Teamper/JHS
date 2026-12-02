package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.cloud.SubtitleDestination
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
) {
    val ui by model.state.collectAsStateWithLifecycle()
    val latestDismiss by rememberUpdatedState(dismiss)
    val latestExport by rememberUpdatedState(saveSubtitle)
    val latestExternal by rememberUpdatedState(external)
    DisposableEffect(model, request) {
        model.open(request)
        onDispose { model.close() }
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
    val state = ui?.takeIf { it.request == request } ?: return
    val action = state.request.action
    val work = state.work
    val video = state.video
    if (video != null) {
        VideoViewer(video, model.playbackClient, model.external(work), dismiss)
        return
    }
    if (state.gallery.isNotEmpty()) {
        GalleryViewer(state.gallery, dismiss)
        return
    }

    GlassSheet(dismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(action.label)
            if (!state.ready) {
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
                DetailAction.CLOUD, DetailAction.MAGNETS -> MagnetOptions(state, model::onEvent, copy)
                DetailAction.WANTED, DetailAction.WATCHED -> {
                    var score by remember(work.key) { mutableIntStateOf(work.personalRating ?: 4) }
                    if (action == DetailAction.WATCHED) ChipRail {
                        for (stars in 1..5) Pill(stars.toString(), { score = stars }, score == stars, compact = true, icon = Glyph.STAR)
                    }
                    Pill("确认原站操作", { model.onEvent(ResourceEvent.Review(action == DetailAction.WATCHED, score)) },
                        active = true, enabled = !state.busy)
                }
                DetailAction.FILES -> FileOptions(state, model, login, external)
                DetailAction.SUBTITLES -> SubtitleOptions(state, model::onEvent)
                DetailAction.COLLECTIONS -> {
                    for (item in state.lists) SettingRow(item.name, if (item.checked) "已加入" else null,
                        onClick = if (item.disabled || state.busy) null else ({ model.onEvent(ResourceEvent.ChangeList(item)) }))
                    if (state.lists.isEmpty() && !state.busy) Pill("刷新", { model.onEvent(ResourceEvent.Refresh) }, compact = true)
                }
                DetailAction.COMMENTS -> state.comments.take(60).forEach { comment ->
                    Group {
                        Text(comment.author.ifBlank { "评论" }, Modifier.padding(horizontal = 13.dp, vertical = 8.dp), color = jhsPalette.text)
                        Text(comment.text, Modifier.padding(horizontal = 13.dp, vertical = 8.dp), color = jhsPalette.secondary)
                    }
                }
                DetailAction.MEDIA -> state.hits.forEach { item -> SettingRow(item.title, onClick = { external(item.url, true) }) }
                else -> if (!state.busy) Pill("重试", { model.onEvent(ResourceEvent.Refresh) }, compact = true)
            }
        }
    }
}

@Composable
private fun MagnetOptions(state: ResourceUiState, event: (ResourceEvent) -> Unit, copy: (String) -> Unit) {
    var uri by remember(state.work.key) { mutableStateOf<String?>(null) }
    var subtitles by remember(state.work.key) { mutableStateOf(false) }
    val selected = state.magnets.firstOrNull { it.uri == uri }
    Pill("仅看带字幕", {
        subtitles = !subtitles
        if (subtitles && selected?.subtitle != true) uri = null
    }, active = subtitles, compact = true, icon = Glyph.SUBTITLES)
    if (state.work.number != null) ChipRail {
        for (source in listOf("BTSOW", "Sukebei", "U9A9", "U3C3")) {
            Pill(source, { event(ResourceEvent.FindMagnets(source)) }, enabled = !state.busy, compact = true)
        }
    }
    val filtered = state.magnets.filter { !subtitles || it.subtitle }.take(50)
    if (filtered.isEmpty()) Text(if (subtitles) "暂无带字幕的磁力" else "暂无磁力，请选择来源", color = jhsPalette.secondary)
    Group {
        for (item in filtered) SettingRow(item.title.ifBlank { "磁力链接" }, onClick = { uri = item.uri },
            icon = Glyph.SUBTITLES.takeIf { item.subtitle }, checked = uri == item.uri, detail = item.metadata.takeIf(String::isNotBlank))
    }
    selected?.let { item ->
        ChipRail {
            Pill("复制", { copy(item.uri) }, compact = true, icon = Glyph.COPY)
            for ((site, name) in listOf("one115" to "115", "pan123" to "123")) {
                Pill("投递 " + name, { event(ResourceEvent.Submit(site, item)) }, compact = true, enabled = !state.busy, icon = Glyph.CLOUD)
            }
        }
    }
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
