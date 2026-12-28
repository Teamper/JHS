package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.target
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

@Composable
internal fun Modifier.detailCard(top: Boolean = true, bottom: Boolean = true): Modifier {
    val radius = 12.dp
    val shape = RoundedCornerShape(
        topStart = if (top) radius else 0.dp, topEnd = if (top) radius else 0.dp,
        bottomStart = if (bottom) radius else 0.dp, bottomEnd = if (bottom) radius else 0.dp,
    )
    val base = clip(shape).background(jhsPalette.surface)
    if (top && bottom) return base.border(.5.dp, jhsPalette.hairline, shape)
    // The header and independently decoded long-image tiles share a continuous outline.
    return base.background(jhsPalette.hairline)
        .padding(start = .5.dp, end = .5.dp, top = if (top) .5.dp else 0.dp, bottom = if (bottom) .5.dp else 0.dp)
        .clip(shape).background(jhsPalette.surface)
}

@Composable
internal fun InitialAvatar(name: String, modifier: Modifier) {
    val initial = name.trim().ifEmpty { "匿" }.let { it.substring(0, it.offsetByCodePoints(0, 1)) }
    Box(modifier.background(jhsPalette.accent.copy(alpha = .12f), CircleShape).clearAndSetSemantics {},
        contentAlignment = Alignment.Center) {
        Text(initial, style = MaterialTheme.typography.labelSmall, color = jhsPalette.accent, maxLines = 1)
    }
}

@Composable
internal fun DetailHeading(label: String, modifier: Modifier = Modifier) {
    Text(label, modifier.semantics { heading() }, color = jhsPalette.text, style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp)
}

@Composable
internal fun RelatedListRow(entry: RemoteList, modifier: Modifier, open: () -> Unit) {
    val colors = jhsPalette
    Row(modifier.fillMaxWidth().detailCard().testTag("detail-list-" + entry.id)
        .clickable(role = Role.Button, onClickLabel = "查看清单作品", onClick = open)
        .heightIn(min = 54.dp).padding(horizontal = 12.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(32.dp).background(colors.accent.copy(alpha = .09f), CircleShape), contentAlignment = Alignment.Center) {
            JhsIcon(Glyph.LIST, Modifier.size(17.dp), colors.accent)
        }
        Text(entry.name, Modifier.weight(1f), color = colors.text, style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        entry.count?.let { Text("$it 部", color = colors.secondary, style = MaterialTheme.typography.labelSmall) }
        JhsIcon(Glyph.CHEVRON, Modifier.size(14.dp))
    }
}

@Composable
internal fun EmptyReviews() {
    Row(Modifier.fillMaxWidth().padding(top = JhsSpace.xs).detailCard().heightIn(min = 54.dp).padding(horizontal = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        JhsIcon(Glyph.EMPTY, Modifier.size(17.dp))
        Text("还没有短评", color = jhsPalette.secondary, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
internal fun MagnetFeedback(preview: MagnetPreview, login: (String) -> Unit, downloads: List<DownloadReceipt>,
    viewTask: (DownloadReceipt) -> Unit) {
    preview.result?.let { SubmissionLink(it, downloads, viewTask) }
    val text = when {
        preview.submitting != null -> "正在投递到 " + (if (preview.submitting.site == "one115") "115" else "123") + " 云盘…"
        else -> preview.feedback ?: return
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp).semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (preview.busy) CircularProgressIndicator(Modifier.size(15.dp), color = jhsPalette.accent, strokeWidth = 1.5.dp)
        Text(text, Modifier.weight(1f), color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        preview.loginSite?.let { TextAction("连接云盘", { login(it) }) }
    }
}

@Composable
internal fun SubmissionLink(receipt: DownloadReceipt, downloads: List<DownloadReceipt>, viewTask: (DownloadReceipt) -> Unit) {
    val current = receipt.target.resolve(downloads) ?: receipt
    val replaced = downloads.any { it.key == receipt.key && it.target != receipt.target }
    Row(Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
        val state = if (replaced) "回执已更新" else current.state.label
        Text(cloudLabel(current.site) + " 云盘 · " + state, Modifier.weight(1f),
            color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium)
        TextAction("查看本次任务", { viewTask(current) })
    }
}

private val receiptTime = DateTimeFormatter.ofPattern("MM-dd HH:mm")

@Composable
internal fun MagnetReceipts(rows: List<DownloadReceipt>, viewTask: (DownloadReceipt) -> Unit) {
    for (row in rows) key(row.target) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            Column(Modifier.weight(1f)) {
                Text(cloudLabel(row.site) + " 云盘 · " + row.state.label,
                    color = if (row.state == DownloadState.FAILED) jhsPalette.danger else jhsPalette.text,
                    style = MaterialTheme.typography.labelLarge)
                val time = if (row.submittedAt > 0) " · " + receiptTime.format(Instant.ofEpochMilli(row.submittedAt)
                    .atZone(ZoneId.systemDefault())) else ""
                Text(row.number + time, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            }
            TextAction(if (row.state == DownloadState.FAILED) "查看失败任务" else "查看任务", { viewTask(row) })
        }
    }
}

internal class MagnetCommands(val find: (String) -> Unit, val retry: () -> Unit, val cancel: () -> Unit)

@Composable
private fun SearchSources(search: MagnetSearchState, count: Int, enabled: Boolean, commands: MagnetCommands) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().detailCard().padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs),
        verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            if (search.searching) {
                CircularProgressIndicator(Modifier.size(16.dp), color = jhsPalette.accent, strokeWidth = 1.5.dp)
                Text("正在搜索 " + search.pending.joinToString("、"), Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
                TextAction("取消", commands.cancel)
            } else {
                Pill("聚合搜索", { commands.find(ALL_MAGNET_SOURCES) }, active = true, enabled = enabled,
                    icon = Glyph.SEARCH, modifier = Modifier.testTag("magnet-search-all"))
                TextAction(if (expanded) "收起来源" else "选择来源", { expanded = !expanded },
                    icon = if (expanded) Glyph.UP else Glyph.DOWN)
            }
        }
        if (expanded && !search.searching) FilterFlow {
            for (source in externalMagnetSources) TextAction(source, { commands.find(source) }, enabled = enabled)
        }
        Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            val summary = when {
                !search.started -> if (count == 0) "暂无磁力，可同时搜索 ${externalMagnetSources.size} 个外部来源"
                    else "站内 $count 条，可继续搜索 ${externalMagnetSources.size} 个外部来源"
                count > 0 -> "共 $count 条 · 按清晰度、字幕、做种数排序"
                search.searching -> null
                search.results.isEmpty() -> null
                else -> "已查询的来源暂无匹配磁力"
            }
            if (summary != null) Text(summary, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            if (search.results.isNotEmpty()) {
                val completed = externalMagnetSources.mapNotNull { source ->
                    search.results[source]?.let { "$source ${it.size}" }
                }
                Text(completed.joinToString(" · "), color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            }
            if (search.retryable.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    if (search.failed.isNotEmpty()) Text(search.failed.joinToString("、") + " 搜索失败",
                        color = jhsPalette.warning, style = MaterialTheme.typography.bodySmall)
                    if (search.cancelled.isNotEmpty()) Text(search.cancelled.joinToString("、") + " 已取消",
                        color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
                }
                TextAction("重试", commands.retry, enabled = enabled && !search.searching, icon = Glyph.REFRESH)
            }
        }
    }
}

@Composable
internal fun MagnetSection(
    results: MagnetResults, preview: MagnetPreview, ready: Boolean, searchable: Boolean, commands: MagnetCommands,
    login: (String) -> Unit, defaultCloud: String?, downloads: List<DownloadReceipt>,
    submit: (String, Magnet) -> Unit, more: (Magnet?) -> Unit, tasks: () -> Unit,
    viewTask: (DownloadReceipt) -> Unit, modifier: Modifier,
) {
    val busy = preview.busy || !ready
    val magnets = results.items
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            DetailHeading("推荐下载", Modifier.weight(1f))
            TextAction("下载任务", tasks, icon = Glyph.DOWNLOAD, style = MaterialTheme.typography.labelSmall)
        }
        MagnetFeedback(preview, login, downloads, viewTask)
        if (searchable) SearchSources(preview.search, magnets.size, preview.submitting == null, commands)
        else if (magnets.isEmpty()) Text("暂无可用磁力", color = jhsPalette.secondary, style = MaterialTheme.typography.labelLarge)
        for (magnet in magnets.take(3)) {
            val rows = remember(downloads, magnet.uri) { downloads.receiptsFor(magnet) }
            val submitting = preview.submitting?.magnet?.uri == magnet.uri
            Column(Modifier.fillMaxWidth().detailCard().padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = JhsSpace.xs), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                        MagnetDescription(magnet, results)
                    }
                    if (rows.isEmpty()) {
                        val button = when {
                            submitting -> "投递中"
                            defaultCloud != null -> "投递 " + cloudLabel(defaultCloud)
                            else -> "选择云盘"
                        }
                        TextAction(button, {
                            if (defaultCloud != null) submit(defaultCloud, magnet) else more(magnet)
                        }, enabled = !busy, style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.sp))
                    }
                }
                MagnetReceipts(rows, viewTask)
            }
        }
        if (magnets.isNotEmpty()) TextAction("更多资源 ›", { more(null) })
    }
}

private val size = Regex("""(?i)\d+(?:\.\d+)?\s*[KMGT]i?B""")
private val published = Regex("""\d{4}[-/]\d{2}[-/]\d{2}""")

@Composable
private fun MagnetDescription(item: Magnet, results: MagnetResults) {
    Text(item.title.ifBlank { "磁力链接" }, color = jhsPalette.text, style = MaterialTheme.typography.bodyMedium,
        fontSize = 14.sp, lineHeight = 19.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    val info = listOfNotNull(item.quality().takeIf { it > 0 }?.let { "${it}p" }, "字幕".takeIf { item.subtitle },
        size.find(item.metadata)?.value, item.seeders?.let { "$it 做种" }, published.find(item.metadata)?.value)
    val metadata = info.joinToString(" · ").ifBlank { item.metadata }
    if (metadata.isNotBlank()) Text(metadata, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall,
        maxLines = 2, overflow = TextOverflow.Ellipsis)
    Text(results.sources(item), color = jhsPalette.accent, style = MaterialTheme.typography.labelSmall)
}

@Composable
internal fun MagnetOptions(
    results: MagnetResults, search: MagnetSearchState, searchable: Boolean, submitting: Boolean, canSubmit: Boolean,
    copy: (String) -> Unit, commands: MagnetCommands, downloads: List<DownloadReceipt>, viewTask: (DownloadReceipt) -> Unit,
    chosen: Magnet? = null, submit: (String, Magnet) -> Unit,
) {
    var subtitles by rememberSaveable { mutableStateOf(false) }
    var limit by rememberSaveable(subtitles) { mutableIntStateOf(20) }
    val magnets = chosen?.let(::listOf) ?: results.items
    val busy = search.searching || submitting
    if (chosen == null && searchable) SearchSources(search, magnets.size, !submitting, commands)
    if (chosen == null && magnets.isNotEmpty()) {
        TextAction(if (subtitles) "显示全部" else "仅看带字幕", { subtitles = !subtitles }, icon = Glyph.SUBTITLES)
    }
    val filtered = magnets.filter { !subtitles || it.subtitle }
    if (filtered.isEmpty() && !busy && (subtitles || !searchable)) {
        Text(if (subtitles) "暂无带字幕的磁力" else "暂无可用磁力", color = jhsPalette.secondary)
    }
    for (item in filtered.take(limit)) key(item.uri) {
        Column(Modifier.fillMaxWidth().padding(top = JhsSpace.xs).detailCard().padding(horizontal = JhsSpace.sm).padding(top = JhsSpace.sm),
            verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            MagnetDescription(item, results)
            val rows = remember(downloads, item.uri) { downloads.receiptsFor(item) }
            MagnetReceipts(rows, viewTask)
            FilterFlow {
                TextAction("复制", { copy(item.uri) }, icon = Glyph.COPY)
                for (site in listOf("one115", "pan123")) if (rows.none { it.site == site }) {
                    TextAction("投递 " + cloudLabel(site), { submit(site, item) }, enabled = !busy && canSubmit)
                }
            }
        }
    }
    if (limit < filtered.size) TextAction("显示更多（剩余 ${filtered.size - limit} 条）", { limit += 20 })
}

@Composable
internal fun CommentRow(comment: Comment, modifier: Modifier) {
    val author = comment.author.ifBlank { "匿名用户" }
    Column(modifier.fillMaxWidth().padding(top = JhsSpace.xs).detailCard().padding(JhsSpace.sm),
        verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
            InitialAvatar(author, Modifier.size(30.dp))
            Column(Modifier.weight(1f)) {
                Text(author, color = jhsPalette.text, style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (comment.date.isNotBlank()) Text(comment.date, color = jhsPalette.secondary, style = MaterialTheme.typography.labelSmall)
            }
            comment.stars?.takeIf { it > 0 }?.let {
                Text("★".repeat(it.coerceAtMost(5)), color = jhsPalette.warning, style = MaterialTheme.typography.labelSmall)
            }
            comment.likes?.let { Text("赞 $it", color = jhsPalette.secondary, style = MaterialTheme.typography.labelSmall) }
        }
        Text(comment.text, color = jhsPalette.text, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
internal fun PageFooter(data: PageState<*>, label: String, modifier: Modifier, login: (String) -> Unit, load: () -> Unit) {
    val site = data.issue?.loginSite
    when {
        data.loading && data.items.isEmpty() -> ListRowSkeleton(modifier)
        data.loading -> LoadingProgress(modifier)
        data.issue != null -> Row(modifier.fillMaxWidth().padding(top = JhsSpace.xs).detailCard().padding(horizontal = JhsSpace.sm),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            JhsIcon(if (site == null) Glyph.REFRESH else Glyph.LOCK, Modifier.size(16.dp))
            Text(data.issue.message, Modifier.weight(1f),
                color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            if (site != null) TextAction("登录", { login(site) })
            TextAction("重试", load)
        }
        data.next != null -> TextAction(label, load, modifier.fillMaxWidth())
    }
}

