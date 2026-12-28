package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.Verification
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.DownloadState
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
fun CloudTasksScreen(model: CloudTasksViewModel, padding: PaddingValues) {
    val state by model.state.collectAsStateWithLifecycle()
    val progress by model.status.collectAsStateWithLifecycle()
    var filter by rememberSaveable { mutableStateOf(TaskFilter.ALL) }
    var add by remember { mutableStateOf(false) }
    val list = rememberLazyListState()
    val focused = state.target != null
    val rows = remember(state.downloads, filter) {
        state.downloads.filter { filter.includes(it.state) }.sortedBy { it.state == DownloadState.COMPLETED }
    }
    val pending = if (filter.includes(DownloadState.PENDING)) state.receipts else emptyList()
    LifecycleResumeEffect(model) { onPauseOrDispose { add = false; model.pause() } }
    LaunchedEffect(state.target, progress.message) {
        if (progress.message != null || focused) list.scrollToItem(0)
    }
    LazyColumn(Modifier.fillMaxSize().testTag("download-tasks"), state = list, contentPadding = padding,
        verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        item {
            if (progress.busy || !state.ready) LoadingProgress()
            progress.message?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium) }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                SectionTitle(if (focused) "本次任务" else "本机下载", Modifier.weight(1f))
                if (focused) TextAction("全部任务", { filter = TaskFilter.ALL; model.show(null) }, enabled = !progress.busy)
                else TextAction("115 ED2K 离线", { add = true }, enabled = state.ready && !progress.busy)
            }
            if (!focused) FilterFlow {
                for (mode in TaskFilter.entries) Pill(mode.label, { filter = mode }, active = filter == mode, compact = true,
                    enabled = !progress.busy)
                if (filter != TaskFilter.ALL) TextAction("清除筛选", { filter = TaskFilter.ALL }, enabled = !progress.busy)
            }
        }
        if (!state.ready) return@LazyColumn
        if (focused) {
            item {
                val item = state.focused
                if (item == null) StatePlaceholder(Glyph.HISTORY, "未找到本次任务", description = Verification.STALE.message)
                else DownloadCard(item, model, progress.busy, true)
            }
            return@LazyColumn
        }
        if (rows.isEmpty() && pending.isEmpty()) item {
            Text(if (filter == TaskFilter.ALL) "暂无下载回执" else "没有符合筛选的任务", color = jhsPalette.secondary)
        }
        items(pending, key = { it.key }) { entry ->
            SettingsCard(entry.title) {
                Text("待核实 · " + submittedTime(entry.time), color = jhsPalette.secondary)
                if (entry.canVerify) TextAction("核实", { model.verifyUpload(entry) }, enabled = !progress.busy)
                else Text(Verification.LEGACY.message, color = jhsPalette.secondary)
            }
        }
        items(rows, key = { it.key }) { item -> DownloadCard(item, model, progress.busy, false) }
        if (filter != TaskFilter.ALL) return@LazyColumn
        item {
            SectionTitle("远端任务")
            ChipRail {
                for ((site, name) in accountNames.filterKeys { it != "javdb" }) {
                    TextAction(name, { model.open(site, 1) }, enabled = !progress.busy,
                        color = if (state.site == site) jhsPalette.accent else jhsPalette.secondary)
                }
                TextAction("刷新", { model.open() }, enabled = !progress.busy)
            }
        }
        items(state.tasks) { task ->
            SettingsCard(task.title.ifBlank { "云盘任务" }) {
                FilterFlow {
                    StatusBadge(accountNames.getValue(state.site))
                    StatusBadge(task.progress.label, jhsPalette.accent)
                }
            }
        }
        item {
            ChipRail {
                if (state.page > 1) TextAction("上一页", { model.open(page = state.page - 1) }, enabled = !progress.busy)
                if (state.tasks.isNotEmpty() && state.page < 1_000)
                    TextAction("下一页", { model.open(page = state.page + 1) }, enabled = !progress.busy)
            }
        }
    }
    if (add) {
        val session = remember(model) { model.session115 }
        Ed2kSubmissionSheet(state.downloads, { add = false }, { add = false; model.show(it) }) { number, link, plan ->
            if (add) {
                add = false
                model.submitEd2k(number, link, plan, session)
            }
        }
    }
    state.retry?.let { item ->
        GlassSheet(model::dismissRetry) {
            SectionTitle("确认重试 " + item.number + "？")
            Text(accountNames.getValue(item.site) + " · " + submittedTime(item.submittedAt), color = jhsPalette.secondary)
            val current = state.current(item)
            Text(if (current) "只向原账号重新提交这条失败资源。继续前会再次核对云盘任务。" else Verification.STALE.message,
                color = jhsPalette.secondary)
            FilterFlow {
                TextAction("取消", model::dismissRetry)
                PrimaryActionButton("确认重试", { model.retry(item) }, enabled = current && !progress.busy)
            }
        }
    }
}

private val taskTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")
private fun submittedTime(at: Long) = if (at > 0) taskTime.format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))
    else "提交时间未知"

@Composable
private fun DownloadCard(item: DownloadReceipt, model: CloudTasksViewModel, busy: Boolean, focused: Boolean) {
    SettingsCard {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(item.number, Modifier.weight(1f), color = jhsPalette.text, style = MaterialTheme.typography.titleMedium)
            StatusBadge(item.state.label, when (item.state) {
                DownloadState.FAILED -> jhsPalette.danger
                DownloadState.PENDING -> jhsPalette.warning
                else -> jhsPalette.accent
            })
        }
        val kind = if (item.resourceType == "ed2k") "ED2K" else "磁力"
        Text(accountNames.getValue(item.site) + " · " + kind + " · " + submittedTime(item.submittedAt),
            color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        item.rename?.let { Text(it.label, style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary) }
        val hint = when {
            item.state.active && !item.canVerify -> Verification.LEGACY.message
            item.state == DownloadState.PENDING -> "投递结果尚未确认，请先核实，暂勿重复投递。"
            item.state == DownloadState.FAILED && !item.canRetry -> "缺少可重试的本机凭据，请到对应云盘核对。"
            item.canRetry -> "仅原云盘账号可重试。"
            else -> null
        }
        if (hint != null) Text(hint, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        if (!focused || item.queued || item.canRetry) FilterFlow {
            if (!focused) TextAction("查看任务", { model.show(item) }, enabled = !busy)
            if (item.queued) TextAction("核实", { model.verify(item) }, enabled = !busy)
            if (item.canRetry) TextAction("重试", { model.prepareRetry(item) }, enabled = !busy)
        }
    }
}
