package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.cloud.SubtitleDestination
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.DetailAction
import io.github.teamper.jhs.detail.GalleryViewer
import io.github.teamper.jhs.detail.VideoViewer
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbCollection
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.SubtitleFormat
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import top.yukonga.miuix.kmp.basic.Text

internal class PanelTask(private val scope: CoroutineScope) {
    var busy by mutableStateOf(false)
        private set
    var message by mutableStateOf<String?>(null)
    var catalogAccess by mutableStateOf<CatalogAccessRequired?>(null)
        private set
    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        catalogAccess = null
        scope.launch {
            try { action() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                catalogAccess = error as? CatalogAccessRequired
                message = operationError(error, "操作未完成，请重试。")
            }
            finally { busy = false }
        }
    }
}

@Composable
fun ResourcePanel(
    seed: Work, action: DetailAction, vm: JhsViewModel, login: (String, String?) -> Unit,
    external: (String, Boolean) -> Unit, saveSubtitle: (String, ByteArray) -> Unit, copy: (String) -> Unit, dismiss: () -> Unit,
    fetchDetail: Boolean = false, sessionRevision: Int = 0,
) {
    val scope = rememberCoroutineScope()
    var catalogWork by remember(seed.key, action, fetchDetail) { mutableStateOf(seed.takeUnless { fetchDetail }) }
    val work = catalogWork ?: seed
    val task = remember(work.key, action, scope) { PanelTask(scope) }
    var resultVideo by remember(work.key, action) { mutableStateOf<String?>(null) }
    var gallery by remember(work.key, action) { mutableStateOf(emptyList<Stills>()) }
    var magnets by remember(work.key, action) { mutableStateOf(work.magnets) }
    var magnetUri by remember(work.key, action) { mutableStateOf<String?>(null) }
    var subtitleOnly by remember(work.key, action) { mutableStateOf(false) }
    var files by remember(work.key, action) { mutableStateOf(emptyList<CloudFile>()) }
    var selectedFile by remember(work.key, action) { mutableStateOf<CloudFile?>(null) }
    var rename by remember(work.key, action) { mutableStateOf("") }
    var subtitles by remember(work.key, action) { mutableStateOf(emptyList<Subtitle>()) }
    var selectedSubtitle by remember(work.key, action) { mutableStateOf<Subtitle?>(null) }
    var targets by remember(work.key, action) { mutableStateOf<List<SubtitleDestination>?>(null) }
    var selectedTarget by remember(work.key, action) { mutableStateOf<SubtitleDestination?>(null) }
    var lists by remember(work.key, action) { mutableStateOf(emptyList<JavDbCollection>()) }
    var comments by remember(work.key, action) { mutableStateOf(emptyList<Comment>()) }
    var hits by remember(work.key, action) { mutableStateOf(emptyList<MediaHit>()) }
    var score by remember(work.key) { mutableIntStateOf(work.personalRating ?: 4) }
    val mediaClient = remember(vm) { vm.playbackClient }
    val number = work.number
    val fresh: () -> Unit = {
        task.run {
            val ready = catalogWork ?: vm.detail(seed).also {
                catalogWork = it
                magnets = it.magnets
            }
            when (action) {
                DetailAction.ORIGINAL -> resultVideo = vm.catalog.preview(ready)
                    ?.takeIf { SessionBoundary.https(it)?.let(ProviderParser::mediaAllowed) == true }
                    ?: error("原站暂无可播放的公开预告。")
                DetailAction.DMM -> resultVideo = vm.media.dmm(work)
                    ?.takeIf { SessionBoundary.https(it)?.let(ProviderParser::mediaAllowed) == true }
                    ?: error("DMM 暂无可播放的匹配预告。")
                DetailAction.STILLS -> {
                    gallery = ready.stills.filter { SessionBoundary.https(it.url)?.let(ProviderParser::mediaAllowed) == true }
                    if (gallery.isEmpty()) task.message = "暂无可用剧照。"
                }
                DetailAction.LONG -> {
                    gallery = vm.media.longImages(work)
                    if (gallery.isEmpty()) task.message = "暂无匹配长缩略图。"
                }
                DetailAction.FILES -> {
                    files = vm.cloud.search115(number ?: error("缺少番号。"))
                    if (files.isEmpty()) task.message = "115 暂无匹配文件。"
                }
                DetailAction.SUBTITLES -> {
                    subtitles = vm.media.subtitles(number ?: error("缺少番号。"))
                    if (subtitles.isEmpty()) task.message = "暂无匹配字幕。"
                }
                DetailAction.COLLECTIONS -> {
                    lists = vm.javdb.collections(work)
                    if (lists.isEmpty()) task.message = "原站暂无个人清单。"
                }
                DetailAction.COMMENTS -> {
                    val filters = vm.rules().review
                    comments = vm.javdb.comments(work).filter { comment -> filters.none { comment.text.contains(it, ignoreCase = true) } }
                    if (comments.isEmpty()) task.message = "暂无可显示的评论。"
                }
                DetailAction.MEDIA -> {
                    val sources = listOf("emby", "jellyfin").mapNotNull { kind -> vm.connections.serverConfig(kind)?.let { kind to it } }
                    require(sources.isNotEmpty()) { "请先在「我的」连接 Emby 或 Jellyfin。" }
                    hits = sources.flatMap { (kind, config) ->
                        vm.media.searchServer(config.first, config.second, number ?: error("缺少番号。"), kind == "jellyfin")
                    }
                    if (hits.isEmpty()) task.message = "媒体库暂无匹配作品。"
                }
                DetailAction.SITE -> {
                    val url = vm.catalog.external(work) ?: error("原站地址无效。")
                    external(url.toString(), false)
                    dismiss()
                }
                else -> Unit
            }
        }
    }
    LaunchedEffect(seed.key, action, fetchDetail) {
        if (fetchDetail || action !in setOf(DetailAction.MAGNETS, DetailAction.CLOUD, DetailAction.WANTED, DetailAction.WATCHED)) fresh()
    }
    LaunchedEffect(sessionRevision) { if (task.catalogAccess != null) fresh() }
    val video = resultVideo
    if (video != null) {
        VideoViewer(video, mediaClient, vm.catalog.external(work)?.toString(), dismiss)
        return
    }
    if (gallery.isNotEmpty()) {
        GalleryViewer(gallery, dismiss)
        return
    }
    GlassSheet(dismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(action.label)
            if (task.busy) Text("正在处理…", color = jhsPalette.secondary)
            task.message?.let { Text(it, color = jhsPalette.secondary) }
            task.catalogAccess?.let { access ->
                Pill("打开官方登录或验证", { login(access.site, null) }, compact = true)
            }
            if (catalogWork == null) {
                if (task.message != null && !task.busy) Pill("重试", fresh, compact = true)
                return@Column
            }
            when (action) {
                DetailAction.CLOUD, DetailAction.MAGNETS -> {
                    val selectedMagnet = magnets.firstOrNull { it.uri == magnetUri }
                    Pill("仅看带字幕", {
                        subtitleOnly = !subtitleOnly
                        if (subtitleOnly && selectedMagnet?.subtitle != true) magnetUri = null
                    }, active = subtitleOnly, compact = true, icon = Glyph.SUBTITLES)
                    if (number != null) ChipRail {
                        for (source in listOf("BTSOW", "Sukebei", "U9A9", "U3C3")) {
                            Pill(source, { task.run {
                                val new = vm.media.magnets(source, number)
                                magnets = (magnets + new).groupBy(Magnet::uri).values.map { entries ->
                                    val first = entries.first()
                                    first.copy(subtitle = entries.any(Magnet::subtitle),
                                        metadata = entries.firstOrNull { it.metadata.isNotBlank() }?.metadata.orEmpty())
                                }
                                if (new.isEmpty()) task.message = "该来源暂无匹配条目。"
                            } }, compact = true)
                        }
                    }
                    val filtered = magnets.filter { !subtitleOnly || it.subtitle }.take(50)
                    if (filtered.isEmpty()) Text(if (subtitleOnly) "暂无带字幕的磁力" else "暂无磁力，请选择来源",
                        color = jhsPalette.secondary)
                    Group {
                        for (magnet in filtered) {
                            SettingRow(magnet.title.ifBlank { "磁力链接" }, onClick = { magnetUri = magnet.uri },
                                icon = if (magnet.subtitle) Glyph.SUBTITLES else null, checked = magnetUri == magnet.uri,
                                detail = magnet.metadata.takeIf(String::isNotBlank))
                        }
                    }
                    selectedMagnet?.let { magnet ->
                        ChipRail {
                            Pill("复制", { copy(magnet.uri) }, compact = true, icon = Glyph.COPY)
                            for ((site, name) in listOf("one115" to "115", "pan123" to "123")) {
                                Pill("投递 $name", { task.run { task.message = vm.cloud.submit(site, work, magnet) } },
                                    compact = true, enabled = !task.busy, icon = Glyph.CLOUD)
                            }
                        }
                    }
                }
                DetailAction.WANTED, DetailAction.WATCHED -> {
                    if (action == DetailAction.WATCHED) ChipRail {
                        for (stars in 1..5) Pill(stars.toString(), { score = stars }, score == stars, compact = true, icon = Glyph.STAR)
                    }
                    Pill("确认原站操作", { task.run { task.message = vm.javdb.review(work, action == DetailAction.WATCHED, score) } }, active = true)
                }
                DetailAction.FILES -> {
                    for (file in files.take(50)) {
                        SettingRow(file.title, onClick = { selectedFile = file; rename = file.title })
                    }
                    selectedFile?.let { file ->
                        SearchField(rename, { rename = it.take(256) }, "新文件名")
                        ChipRail {
                            Pill("确认改名", { task.run {
                                vm.cloud.rename115(file, rename); selectedFile = null
                                files = vm.cloud.search115(number.orEmpty()); task.message = "文件已改名"
                            } }, compact = true)
                            vm.cloud.play115(file)?.let { url ->
                                Pill("网页登录播放", { login("one115", url) }, compact = true)
                                Pill("外部打开", { external(url, false) }, compact = true)
                            }
                        }
                    }
                    if (!task.busy) Pill("刷新", fresh, compact = true)
                }
                DetailAction.SUBTITLES -> {
                    subtitles.forEach { item ->
                        SettingRow(item.title, icon = Glyph.SUBTITLES, checked = selectedSubtitle == item, onClick = {
                            if (!task.busy) selectedSubtitle = item
                        })
                    }
                    selectedSubtitle?.let { item ->
                        ChipRail {
                            Pill("保存到本地", { task.run {
                                val asset = vm.media.download(item)
                                val name = runCatching { SubtitleFormat.filename(number ?: "JHS", asset.extension) }
                                    .getOrDefault("JHS.${asset.extension}")
                                saveSubtitle(name, asset.bytes)
                            } }, compact = true, enabled = !task.busy, icon = Glyph.DOWNLOAD)
                            if (work.eligible) Pill("匹配 115 视频", { task.run {
                                selectedTarget = null
                                targets = null
                                targets = vm.cloud.subtitleTargets(work)
                                if (targets.isNullOrEmpty()) task.message = "115 暂无带目录信息的匹配视频。"
                            } }, compact = true, enabled = !task.busy, icon = Glyph.CLOUD)
                        }
                        targets?.takeIf { it.isNotEmpty() }?.let { matches ->
                            Group("选择同目录视频") {
                                matches.forEach { target ->
                                    SettingRow(target.file.title, checked = selectedTarget === target, onClick = {
                                        if (!task.busy) selectedTarget = target
                                    })
                                }
                            }
                        }
                        selectedTarget?.let { target ->
                            Pill("上传到 115", { task.run {
                                task.message = vm.cloud.uploadSubtitle(work, target, vm.media.download(item))
                            } }, active = true, enabled = !task.busy, icon = Glyph.CLOUD)
                        }
                    }
                    if (subtitles.isEmpty() && !task.busy) Pill("查询", fresh, compact = true)
                }
                DetailAction.COLLECTIONS -> {
                    lists.forEach { item -> SettingRow(item.name, if (item.checked) "已加入" else null, {
                        if (!item.disabled) task.run {
                            lists = vm.javdb.updateCollection(work, item)
                            val latest = lists.firstOrNull { it.id == item.id }
                            task.message = if (latest != null && latest.checked != item.checked) "原站清单已更新" else "原站结果待核实"
                        }
                    }) }
                    if (lists.isEmpty() && !task.busy) Pill("刷新", fresh, compact = true)
                }
                DetailAction.COMMENTS -> comments.take(60).forEach { comment ->
                    Group {
                        Text(comment.author.ifBlank { "评论" }, Modifier.padding(horizontal = 13.dp, vertical = 8.dp), color = jhsPalette.text)
                        Text(comment.text, Modifier.padding(horizontal = 13.dp, vertical = 8.dp), color = jhsPalette.secondary)
                    }
                }
                DetailAction.MEDIA -> hits.forEach { item -> SettingRow(item.title, onClick = { external(item.url, true) }) }
                DetailAction.SITE -> Unit
                else -> if (!task.busy) Pill("重试", fresh, compact = true)
            }
        }
    }
}
