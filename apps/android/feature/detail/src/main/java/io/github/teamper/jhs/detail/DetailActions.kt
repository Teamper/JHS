package io.github.teamper.jhs.detail

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.target
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser

internal val detailDockHeight = 54.dp
internal val detailDockMargin = 10.dp

internal fun List<DownloadReceipt>.receiptsFor(magnet: Magnet): List<DownloadReceipt> {
    val hash = CatalogParser.magnetHash(magnet.uri) ?: return emptyList()
    return filter { it.resourceType == "magnet" && it.hash.equals(hash, true) }.sortedByDescending { it.submittedAt }
}

// Feed rows may also include other resources with this number. A prior submission pins one attempt,
// even if a later retry has replaced it. Without a chosen attempt, let the user resolve ambiguity.
internal fun List<DownloadReceipt>.dockReceipts(magnets: List<Magnet>, result: DownloadReceipt?): List<DownloadReceipt> {
    if (result != null) return listOf(result.target.resolve(this) ?: result)
    if (magnets.isEmpty()) return this
    val hashes = magnets.mapNotNullTo(hashSetOf()) { CatalogParser.magnetHash(it.uri) }
    return filter { it.resourceType == "magnet" && it.hash?.lowercase() in hashes }
}

internal fun cloudLabel(site: String) = if (site == "one115") "115" else "123"

internal fun downloadLabel(preview: MagnetPreview, receipt: DownloadReceipt?) = when {
    preview.submitting != null -> "投递中"
    preview.searching != null -> "搜索中"
    preview.loginSite != null -> if (preview.loginSite == "one115") "连接 115" else "连接 123"
    receipt?.state == DownloadState.FAILED -> "任务失败"
    else -> receipt?.state?.label ?: "离线下载"
}

@Composable
internal fun DetailActions(work: Work, flag: (Status) -> Unit, ready: Boolean, preview: MagnetPreview,
    receipts: List<DownloadReceipt>, replaced: Boolean, label: String, tasks: () -> Unit, download: () -> Unit) {
    val colors = jhsPalette
    val receipt = receipts.singleOrNull()
    Row(Modifier.widthIn(max = 560.dp).fillMaxWidth().navigationBarsPadding()
        .padding(start = 12.dp, end = 12.dp, bottom = detailDockMargin).testTag("detail-actions"),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        LiquidGlassSurface(Modifier.weight(1f), kind = GlassKind.BAR) {
            Row(Modifier.fillMaxWidth().heightIn(min = detailDockHeight).padding(horizontal = 4.dp, vertical = 3.dp)) {
                for (status in listOf(Status.FAVORITE, Status.WATCHED, Status.DOWNLOADED)) {
                    DockStatus(status, work.flags and status.bit != 0, work.eligible, Modifier.weight(1f)) { flag(status) }
                }
            }
        }
        val enabled = ready && !preview.busy
        val ink = if (ready) colors.onAccent else colors.secondary
        val fill by animateColorAsState(if (ready) colors.accent else colors.recessed, label = "download")
        if (receipts.isNotEmpty()) {
            val status = if (replaced) "回执已更新" else receipt?.state?.label ?: "${receipts.size} 项"
            LiquidGlassSurface(Modifier.width(54.dp), kind = GlassKind.BAR) {
                Column(Modifier.fillMaxWidth().heightIn(min = detailDockHeight).testTag("detail-tasks")
                    .clickable(role = Role.Button, onClickLabel = "查看任务", onClick = tasks),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    JhsIcon(Glyph.HISTORY, Modifier.size(18.dp), colors.accent)
                    Text(status, color = colors.text, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
            }
        }
        Row(Modifier.weight(.64f).heightIn(min = detailDockHeight).testTag("detail-download")
            .shadow(6.dp, CircleShape, ambientColor = fill, spotColor = fill)
            .clip(CircleShape).background(fill)
            .background(Brush.verticalGradient(listOf(Color.White.copy(alpha = .09f), Color.Transparent)))
            .border(.75.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = .42f), Color.White.copy(alpha = .06f))), CircleShape)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .clickable(enabled, role = Role.Button, onClick = download).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally)) {
            if (preview.busy) CircularProgressIndicator(Modifier.size(16.dp), color = ink, strokeWidth = 1.75.dp)
            else if (receipts.isEmpty()) JhsIcon(Glyph.DOWNLOAD, Modifier.size(18.dp), ink)
            Text(if (preview.busy || preview.loginSite != null) downloadLabel(preview, null) else label,
                color = ink, style = MaterialTheme.typography.labelLarge, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                fontSize = 14.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun DockStatus(status: Status, checked: Boolean, enabled: Boolean, modifier: Modifier, toggle: () -> Unit) {
    val colors = jhsPalette
    val ink by animateColorAsState(
        if (checked) lerp(colors.accent, colors.text, .28f) else lerp(colors.secondary, colors.text, .65f),
        label = "status-ink",
    )
    val glow by animateColorAsState(lerp(colors.surface, colors.accent, .14f).copy(alpha = if (checked) .88f else 0f),
        label = "status-highlight")
    Column(modifier.heightIn(min = 48.dp).clip(CircleShape).background(glow).testTag("detail-" + status.key)
        .toggleable(checked, enabled, role = Role.Checkbox, onValueChange = { toggle() }),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Box(contentAlignment = Alignment.Center) {
            JhsIcon(status.glyph(), Modifier.size(20.dp), ink)
            if (checked) JhsIcon(Glyph.CHECK, Modifier.offset(x = 14.dp, y = (-4).dp).size(11.dp), ink)
        }
        Text(status.label, color = ink, style = MaterialTheme.typography.labelSmall, fontSize = 11.sp,
            lineHeight = 14.sp, fontWeight = if (checked) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
    }
}

@Composable
internal fun DetailMenu(
    work: Work, ready: Boolean, dismiss: () -> Unit, copy: (String) -> Unit, rate: () -> Unit, membership: () -> Unit,
    share: () -> Unit, select: () -> Unit, flag: (Status) -> Unit, action: (DetailAction) -> Unit,
    findMagnets: (String) -> Unit, searching: Boolean,
) {
    fun runAndClose(block: () -> Unit): () -> Unit = { dismiss(); block() }
    val available = inMediaLibrary(work, true)
    GlassSheet(dismiss) {
        SectionTitle(work.displayNumber ?: work.number ?: "作品操作")
        if (available) SettingRow("打开已有视频", icon = Glyph.PLAY,
            onClick = runAndClose { action(DetailAction.MEDIA) })
        if (work.eligible) {
            SettingRow("加入清单", onClick = runAndClose(membership), icon = Glyph.LIST)
            SettingRow("个人评分与备注", work.personalRating?.let { "$it / 5" }, runAndClose(rate),
                icon = Glyph.STAR, detail = work.note.takeIf(String::isNotBlank))
            val blocked = work.flags and Status.BLOCKED.bit != 0
            SettingRow(if (blocked) "取消屏蔽" else "屏蔽", onClick = runAndClose { flag(Status.BLOCKED) }, icon = Glyph.BLOCK)
        }
        (work.displayNumber ?: work.number)?.let { SettingRow("复制番号", onClick = runAndClose { copy(it) }, icon = Glyph.COPY) }
        SettingRow("分享作品", onClick = runAndClose(share))
        if (work.url != null) SettingRow(DetailAction.SITE.label, onClick = runAndClose { action(DetailAction.SITE) })
        if (work.source.online) {
            SectionTitle("JavDB", Modifier.padding(top = JhsSpace.sm))
            for (entry in listOf(DetailAction.WANTED, DetailAction.WATCHED, DetailAction.COLLECTIONS, DetailAction.COMMENTS)) {
                SettingRow(entry.label, onClick = runAndClose { action(entry) })
            }
        }
        SectionTitle("资源工具", Modifier.padding(top = JhsSpace.sm))
        for (entry in listOf(DetailAction.ORIGINAL, DetailAction.DMM, DetailAction.LONG, DetailAction.MAGNETS,
            DetailAction.FILES, DetailAction.SUBTITLES, DetailAction.MEDIA)) {
            if (!work.source.online && entry == DetailAction.ORIGINAL) continue
            if (available && entry == DetailAction.MEDIA) continue
            SettingRow(entry.label, onClick = if (!ready && entry.needsCatalogDetail) null else runAndClose { action(entry) })
        }
        if (work.searchNumber() != null) {
            SectionTitle("搜索磁力", Modifier.padding(top = JhsSpace.sm))
            FilterFlow {
                TextAction("聚合搜索", runAndClose { findMagnets(ALL_MAGNET_SOURCES) }, enabled = !searching, icon = Glyph.SEARCH)
                for (source in externalMagnetSources) TextAction(source, runAndClose { findMagnets(source) }, enabled = !searching)
            }
        }
        if (work.eligible) {
            SettingRow("多选", onClick = runAndClose(select))
        }
    }
}
