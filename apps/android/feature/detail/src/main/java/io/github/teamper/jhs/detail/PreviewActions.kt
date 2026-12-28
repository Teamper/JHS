package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.target
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** Cards usually know only the work. When they include resources, require the exact resource as well. */
internal fun Work.previewTasks(rows: List<DownloadReceipt>): List<DownloadReceipt> {
    val code = normalizeNumber(searchNumber()) ?: return emptyList()
    val numbers = libraryNumberAliases(code)
    val hashes = magnets.mapNotNullTo(mutableSetOf()) { CatalogParser.magnetHash(it.uri) }
    return rows.filter { row ->
        (row.site == "one115" || row.site == "pan123") && row.number in numbers &&
            (magnets.isEmpty() || row.resourceType == "magnet" && row.hash?.lowercase() in hashes)
    }
}

@Composable
internal fun PreviewActions(
    work: Work, tasks: List<DownloadReceipt>, available: Boolean, enabled: Boolean,
    favorite: suspend (Boolean) -> Unit, resource: (DetailAction) -> Unit, viewTasks: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val saved = work.flags and Status.FAVORITE.bit != 0
    var pending by remember(work.key) { mutableStateOf<Boolean?>(null) }
    val otherVersions = available || tasks.isNotEmpty()
    LiquidGlassSurface(Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp)
        .testTag("preview-actions"), kind = GlassKind.BAR) {
        Row(Modifier.fillMaxWidth().padding(3.dp), verticalAlignment = Alignment.CenterVertically) {
            StatusToggle(Status.FAVORITE, pending ?: saved, {
                if (pending == null) {
                    pending = !saved
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        try { favorite(!saved) } finally { pending = null }
                    }
                }
            }, Modifier.weight(1f).testTag("preview-favorite"), enabled && work.eligible && pending == null)
            if (available) PreviewButton("打开已有视频", Glyph.PLAY, enabled, "preview-media", primary = true) {
                resource(DetailAction.MEDIA)
            }
            if (tasks.isNotEmpty()) {
                val label = tasks.singleOrNull()?.state?.label ?: "${tasks.size} 项任务"
                PreviewButton(label, Glyph.HISTORY, enabled, "preview-tasks", description = "查看下载任务，$label", click = viewTasks)
            }
            PreviewButton(if (otherVersions) "其他版本" else "选资源下载", Glyph.DOWNLOAD,
                enabled && work.eligible, "preview-download", primary = !available) { resource(DetailAction.MAGNETS) }
        }
    }
}

@Composable
private fun RowScope.PreviewButton(label: String, icon: Glyph, enabled: Boolean, tag: String,
    primary: Boolean = false, description: String? = null, click: () -> Unit) {
    val colors = jhsPalette
    val ink = when {
        !enabled -> colors.secondary
        primary -> colors.onAccent
        else -> colors.accent
    }
    val fill = if (primary && enabled) Modifier.background(colors.accent, CircleShape) else Modifier
    Column(Modifier.weight(1.3f).heightIn(min = 48.dp).clip(CircleShape).then(fill).testTag(tag)
        .semantics { if (description != null) contentDescription = description }
        .clickable(enabled, role = Role.Button, onClick = click).padding(vertical = 3.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        JhsIcon(icon, Modifier.size(19.dp), ink)
        Text(label, color = ink, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
internal fun PreviewTaskSheet(tasks: List<DownloadReceipt>, close: () -> Unit, open: (DownloadReceipt) -> Unit) {
    val date = remember { DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT) }
    GlassSheet(close) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("选择下载任务", Modifier.weight(1f))
            TextAction("关闭", close)
        }
        if (tasks.isEmpty()) Text("任务已更新，请返回重新查看。", color = jhsPalette.secondary)
        for (task in tasks) key(task.target) {
            val cloud = if (task.site == "one115") "115" else "123"
            val type = if (task.resourceType == "ed2k") "ED2K" else "磁力"
            val hint = task.hash?.takeLast(6)?.let { " · …$it" }.orEmpty()
            val time = task.submittedAt.takeIf { it > 0 }?.let { date.format(Date(it)) }
            SettingRow("$cloud 云盘 · $type$hint", task.state.label, { open(task) }, icon = Glyph.DOWNLOAD,
                detail = listOfNotNull(task.number, time).joinToString(" · "))
        }
    }
}
