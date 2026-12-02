package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.session.SessionBoundary

enum class DetailAction(val label: String) {
    ORIGINAL("原站预告"), DMM("DMM 高清预告"), STILLS("剧照"), LONG("长缩略图"), MAGNETS("磁力来源"),
    CLOUD("115 / 123"), FILES("115 文件"), SUBTITLES("字幕"), WANTED("JavDB 想看"), WATCHED("JavDB 看过"),
    COLLECTIONS("JavDB 清单"), COMMENTS("评论"), MEDIA("Emby / Jellyfin"), SITE("打开原站");

    val needsCatalogDetail: Boolean get() = this == ORIGINAL || this == STILLS || this == MAGNETS || this == CLOUD
}

data class TitleTranslation(val text: String? = null, val loading: Boolean = false, val error: String? = null)

private enum class DetailGallery { COVER, STILLS }

@Composable
fun DetailPage(
    work: Work, loading: Boolean, issue: String?,
    padding: PaddingValues, copy: (String) -> Unit,
    flag: (Status) -> Unit, rate: () -> Unit, selected: Set<String>, more: (Work) -> Unit,
    action: (DetailAction) -> Unit, open: (Work) -> Unit, showActor: (Actor) -> Unit,
    translation: TitleTranslation? = null, showOriginal: Boolean = true, retryTranslation: () -> Unit = {},
    retryDetail: () -> Unit = {}, openSession: (() -> Unit)? = null,
    magnetPreview: MagnetPreview = MagnetPreview(),
    findMagnets: (String) -> Unit = {},
    submitMagnet: (String, Magnet) -> Unit = { _, _ -> },
) {
    var gallery by rememberSaveable(work.key) { mutableStateOf<DetailGallery?>(null) }
    var initialPage by rememberSaveable(work.key) { mutableIntStateOf(0) }
    val covers = remember(work.cover, work.coverAlternates) {
        (listOfNotNull(work.cover) + work.coverAlternates).filter(::safeImage).distinct().map { Stills(it) }
    }
    val stills = remember(work.stills) { work.stills.filter { safeImage(it.url) } }
    val ready = !loading && issue == null
    val sides = Modifier.padding(horizontal = JhsSpace.md)
    LazyColumn(Modifier.fillMaxSize().testTag("work-detail"), contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + JhsSpace.sm),
        verticalArrangement = Arrangement.spacedBy(JhsSpace.lg)) {
        item {
            DetailHero(work, translation, showOriginal, retryTranslation, copy,
                openCover = if (covers.isEmpty()) null else ({ initialPage = 0; gallery = DetailGallery.COVER }))
        }
        if (work.eligible) item { WorkStateCard(work, flag, rate, sides) }
        if (loading) item { DetailSkeleton(sides) }
        if (issue != null) item {
            val retry = PlaceholderAction("重试详情", retryDetail)
            if (openSession != null) StatePlaceholder(Glyph.LOCK, "详情需要验证", sides, issue,
                PlaceholderAction("打开官方登录或验证", openSession), retry)
            else StatePlaceholder(Glyph.ERROR, "读取详情失败", sides, issue, retry)
        }
        item {
            Column(sides, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                SectionTitle("预告与剧照")
                FilterFlow {
                    for (entry in listOf(DetailAction.ORIGINAL, DetailAction.DMM, DetailAction.STILLS, DetailAction.LONG)) {
                        if (!work.source.online && entry.needsCatalogDetail) continue
                        Pill(entry.label, { action(entry) }, compact = true,
                            enabled = !entry.needsCatalogDetail || ready,
                            icon = Glyph.PLAY.takeIf { entry == DetailAction.ORIGINAL || entry == DetailAction.DMM })
                    }
                }
                if (ready && stills.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                    itemsIndexed(stills, key = { _, image -> image.url }) { index, image ->
                        val label = "查看剧照 " + (index + 1)
                        Artwork(image.thumbnail ?: image.url, Modifier.width(112.dp).aspectRatio(1.6f)
                            .clip(MaterialTheme.shapes.medium).semantics { contentDescription = label }.clickable(role = Role.Button) {
                                initialPage = index
                                gallery = DetailGallery.STILLS
                            }, alternates = listOf(image.url), showStatus = false, fade = true)
                    }
                }
            }
        }
        if (work.cast.isNotEmpty()) item {
            Column(sides, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                SectionTitle("演员")
                LazyRow(horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                    items(work.cast, key = Actor::key) { actor ->
                        Surface(onClick = { showActor(actor) }, shape = MaterialTheme.shapes.large, color = jhsPalette.surface) {
                            Row(Modifier.widthIn(max = 180.dp).padding(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                                ActorAvatar(actor, Modifier.size(36.dp))
                                Text(actor.name, maxLines = 1, overflow = TextOverflow.Ellipsis, color = jhsPalette.text)
                            }
                        }
                    }
                }
            }
        }
        if (ready && (work.number != null || work.magnets.isNotEmpty())) item(key = "magnets") {
            MagnetSection(mergeMagnets(work.magnets, magnetPreview.matches), work.number != null, magnetPreview.busy,
                copy, findMagnets, submitMagnet, sides)
        }
        if (ready && work.comments.isNotEmpty()) item(key = "comments") { CommentsSection(work.comments, sides) }
        item {
            Column(sides, verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                ToolGroup("资源工具", listOf(DetailAction.FILES, DetailAction.SUBTITLES, DetailAction.MEDIA), action)
                if (work.source.online && work.source.sessionSite == "javdb") {
                    ToolGroup("JavDB", listOf(DetailAction.WANTED, DetailAction.WATCHED, DetailAction.COLLECTIONS), action)
                }
                if (work.fields.isNotEmpty() || work.url != null) {
                    SectionTitle("作品资料")
                    for ((label, value) in work.fields.take(15)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                            Text(label.trimEnd(':', '：'), Modifier.widthIn(min = 60.dp), color = jhsPalette.secondary)
                            Text(value, Modifier.weight(1f), color = jhsPalette.text)
                        }
                    }
                    if (work.url != null) Pill(DetailAction.SITE.label, { action(DetailAction.SITE) }, icon = Glyph.CHEVRON, compact = true)
                }
            }
        }
        if (work.related.isNotEmpty()) {
            item { SectionTitle("相关作品", sides) }
            items(work.related, key = Work::key) { item ->
                WorkCard(item, compact = true, selected = item.key in selected, open = { open(item) }, more = { more(item) }, modifier = sides)
            }
        }
    }
    val photos = when (gallery) {
        DetailGallery.COVER -> covers
        DetailGallery.STILLS -> stills
        null -> emptyList()
    }
    if (photos.isNotEmpty()) GalleryViewer(photos, { gallery = null }, initialPage = initialPage, cacheOnly = !work.source.online)
}

@Composable
private fun DetailHero(
    work: Work, translation: TitleTranslation?, showOriginal: Boolean, retry: () -> Unit, copy: (String) -> Unit,
    openCover: (() -> Unit)?,
) {
    val colors = jhsPalette
    val translated = translation?.text?.takeIf { it != work.title }
    var original by rememberSaveable(work.key, showOriginal) { mutableStateOf(showOriginal) }
    Box(Modifier.fillMaxWidth().heightIn(min = 312.dp), contentAlignment = Alignment.BottomCenter) {
        Artwork(work.cover, Modifier.matchParentSize().blur(26.dp), alternates = work.coverAlternates,
            showStatus = false, cacheOnly = !work.source.online)
        Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(
            colors.canvas.copy(alpha = .26f), colors.canvas.copy(alpha = .90f), colors.canvas,
        ))))
        Column(Modifier.fillMaxWidth().statusBarsPadding().padding(start = JhsSpace.md, end = JhsSpace.md, top = 56.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            val coverShape = RoundedCornerShape(20.dp)
            val target = if (openCover == null) Modifier else Modifier.semantics { contentDescription = "查看封面" }
                .clickable(role = Role.Button, onClick = openCover)
            Artwork(work.cover, Modifier.widthIn(max = 328.dp).fillMaxWidth(.82f).aspectRatio(1.48f).clip(coverShape).then(target),
                alternates = work.coverAlternates, cacheOnly = !work.source.online, fade = true)
            Text(translated ?: work.title, color = colors.text, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
            if (translated != null) {
                if (original) Text(work.title, color = colors.secondary, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                Pill(if (original) "收起原文" else "显示原文", { original = !original }, compact = true)
            }
            if (translation?.loading == true) ListRowSkeleton(Modifier.widthIn(max = 210.dp))
            translation?.error?.let {
                Text(it, color = colors.secondary, style = MaterialTheme.typography.bodyMedium)
                Pill("重试翻译", retry, compact = true)
            }
            FilterFlow {
                work.number?.let { Pill(it, { copy(it) }, active = true, compact = true, icon = Glyph.COPY) }
                work.releaseDate?.let { StatusBadge(it) }
                work.publicRating?.let { StatusBadge("站评 $it", colors.accent) }
            }
        }
    }
}

@Composable
private fun WorkStateCard(work: Work, flag: (Status) -> Unit, rate: () -> Unit, modifier: Modifier) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            for (status in Status.entries) {
                val enabled = work.flags and status.bit != 0
                val ink = if (enabled) jhsPalette.accent else jhsPalette.secondary
                Column(Modifier.weight(1f).clip(MaterialTheme.shapes.medium).background(jhsPalette.surface)
                    .toggleable(enabled, role = Role.Checkbox, onValueChange = { flag(status) }).padding(vertical = JhsSpace.xs),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                    JhsIcon(status.glyph(), color = ink)
                    Text(status.label, color = ink, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        Surface(onClick = rate, color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
            Column(Modifier.fillMaxWidth().padding(JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                    JhsIcon(Glyph.STAR, color = jhsPalette.accent)
                    Text("个人评分与备注", Modifier.weight(1f), color = jhsPalette.text, style = MaterialTheme.typography.titleMedium)
                    work.personalRating?.let { StatusBadge("$it / 5", jhsPalette.accent) }
                    JhsIcon(Glyph.CHEVRON, Modifier.size(16.dp))
                }
                if (work.note.isNotBlank()) Text(work.note, color = jhsPalette.secondary, maxLines = 4, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun ToolGroup(title: String, entries: List<DetailAction>, action: (DetailAction) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        SectionTitle(title)
        FilterFlow { for (entry in entries) Pill(entry.label, { action(entry) }, compact = true) }
    }
}

@Composable
private fun MagnetSection(
    magnets: List<Magnet>, canSearch: Boolean, busy: Boolean, copy: (String) -> Unit, find: (String) -> Unit,
    submit: (String, Magnet) -> Unit, modifier: Modifier,
) {
    var subtitleOnly by rememberSaveable { mutableStateOf(false) }
    var all by rememberSaveable { mutableStateOf(false) }
    val filtered = if (subtitleOnly) magnets.filter(Magnet::subtitle) else magnets
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("磁力与云盘")
            Pill("仅看字幕", { subtitleOnly = !subtitleOnly }, subtitleOnly, compact = true, icon = Glyph.SUBTITLES)
        }
        if (canSearch) ChipRail {
            for (source in externalMagnetSources) Pill(source, { find(source) }, compact = true, enabled = !busy)
        }
        if (busy) LoadingProgress()
        if (filtered.isEmpty()) Text(if (subtitleOnly) "暂无带字幕的磁力" else "暂无磁力", color = jhsPalette.secondary)
        for (magnet in filtered.take(4)) MagnetCard(magnet, busy, copy, submit)
        if (filtered.size > 4) Pill("查看全部 ${filtered.size} 条", { all = true }, icon = Glyph.EXPAND, compact = true)
    }
    if (all) GlassSheet({ all = false }) {
        SectionTitle("磁力与云盘")
        Spacer(Modifier.height(JhsSpace.xs))
        ResourceCards {
            for (magnet in filtered) MagnetCard(magnet, busy, copy, submit)
        }
    }
}

@Composable
internal fun MagnetCard(magnet: Magnet, busy: Boolean, copy: (String) -> Unit, submit: (String, Magnet) -> Unit) {
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            Text(magnet.title.ifBlank { "磁力链接" }, color = jhsPalette.text, style = MaterialTheme.typography.titleMedium,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
            FilterFlow {
                if (magnet.subtitle) StatusBadge("字幕", jhsPalette.success)
                for (tag in magnet.metadata.split("|", "·").map(String::trim).filter(String::isNotBlank).distinct().take(6)) {
                    StatusBadge(tag)
                }
            }
            FilterFlow {
                Pill("复制", { copy(magnet.uri) }, compact = true, icon = Glyph.COPY)
                Pill("投递 115", { submit("one115", magnet) }, compact = true, enabled = !busy)
                Pill("投递 123", { submit("pan123", magnet) }, compact = true, enabled = !busy)
            }
        }
    }
}

@Composable
private fun CommentsSection(comments: List<Comment>, modifier: Modifier) {
    var all by rememberSaveable { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        SectionTitle("热评")
        for (comment in comments.take(3)) CommentCard(comment, preview = true)
        Pill("查看全部评论", { all = true }, compact = true, icon = Glyph.EXPAND)
    }
    if (all) GlassSheet({ all = false }) {
        SectionTitle("评论")
        Spacer(Modifier.height(JhsSpace.xs))
        ResourceCards {
            for (comment in comments) CommentCard(comment)
        }
    }
}

@Composable
internal fun CommentCard(comment: Comment, preview: Boolean = false) {
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                Text(comment.author.ifBlank { "评论" }, Modifier.weight(1f), color = jhsPalette.text,
                    style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (comment.date.isNotBlank()) Text(comment.date, color = jhsPalette.secondary, style = MaterialTheme.typography.labelSmall)
            }
            Text(comment.text, color = jhsPalette.secondary, maxLines = if (preview) 4 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
internal fun ResourceCards(content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(JhsSpace.xs), content = content)
}

internal val externalMagnetSources = listOf("BTSOW", "Sukebei", "U9A9", "U3C3")

private fun safeImage(raw: String) = SessionBoundary.https(raw)?.let(ProviderParser::mediaAllowed) == true
