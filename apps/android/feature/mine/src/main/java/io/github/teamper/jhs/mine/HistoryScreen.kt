package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.DownloadState
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.eligibleNumber
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive

@Composable
fun HistoryScreen(model: HistoryViewModel, padding: PaddingValues, open: (Work) -> Unit, exactSearch: (String) -> Unit) {
    val rows by model.state.collectAsStateWithLifecycle()
    val query by model.query.collectAsStateWithLifecycle()
    val filter by model.filter.collectAsStateWithLifecycle()
    val progress by model.status.collectAsStateWithLifecycle()
    val scroll = rememberSaveable(query, filter, saver = LazyListState.Saver) { LazyListState() }
    val focus = LocalFocusManager.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val life by lifecycle.currentStateFlow.collectAsState()
    val browsing = filter == HistoryFilter.BROWSE
    var selected by remember { mutableStateOf<HistoryItem?>(null) }
    var clearing by remember { mutableStateOf(false) }
    var lookup by remember(query, filter) { mutableStateOf<String?>(null) }
    var searchNumber by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember(query, filter) { mutableStateOf<String?>(null) }
    LaunchedEffect(lookup, life) {
        val number = lookup ?: return@LaunchedEffect
        if (life != Lifecycle.State.RESUMED) {
            lookup = null
            return@LaunchedEffect
        }
        val work = try { model.historyWork(number) }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) {
            error = "片库读取失败，请重试。"
            lookup = null
            return@LaunchedEffect
        }
        ensureActive()
        lookup = null
        if (lifecycle.currentState != Lifecycle.State.RESUMED) return@LaunchedEffect
        when {
            work != null -> open(work)
            eligibleNumber(number) -> searchNumber = number
            else -> error = "记录缺少有效番号。"
        }
    }
    Column(Modifier.fillMaxSize().padding(padding).imePadding(), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        SearchField(query, model::search, if (browsing) "搜索番号、标题或来源" else "搜索番号、操作、云盘或状态",
            Modifier.testTag("history-search"), search = true)
        ChipRail {
            for (mode in HistoryFilter.entries) {
                Pill(mode.label, { model.filter(mode) }, active = filter == mode, compact = true)
            }
        }
        if (progress.busy || rows == null || lookup != null) LoadingProgress()
        (error ?: progress.message)?.let { Text(it, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall) }
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("history-results"), state = scroll,
            verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            if (browsing) item("privacy") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("最近浏览仅保存在本机", Modifier.weight(1f), color = jhsPalette.secondary,
                        style = MaterialTheme.typography.bodySmall)
                    if (!rows.isNullOrEmpty()) TextAction("清空浏览记录", { clearing = true },
                        enabled = !progress.busy, color = jhsPalette.danger)
                }
            }
            if (rows?.isEmpty() == true) item {
                val active = query.isNotBlank() || (!browsing && filter != HistoryFilter.ALL)
                StatePlaceholder(Glyph.HISTORY, when {
                    active -> "没有匹配的记录"
                    browsing -> "暂无浏览记录"
                    else -> "暂无操作或离线历史"
                })
                if (active) TextAction("清除筛选", { model.search(""); if (!browsing) model.filter(HistoryFilter.ALL) })
            }
            items(rows.orEmpty(), key = HistoryItem::key) { row ->
                val visit = row.visit
                if (visit != null && browsing) Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) {
                        SettingRow(visit.title, detail = listOfNotNull(visit.number, visit.source.label).joinToString(" · "),
                            onClick = { focus.clearFocus(); open(visit) })
                    }
                    TextAction("移除", { model.removeVisit(visit) }, enabled = !progress.busy, color = jhsPalette.danger)
                } else if (visit == null && !browsing) HistoryCard(row, !progress.busy && lookup == null, inspect = {
                    focus.clearFocus()
                    error = null
                    lookup = it
                }) {
                    if (row.action == HistoryAction.VERIFY) model.perform(row) else selected = row
                }
            }
        }
    }
    if (clearing) GlassSheet({ clearing = false }) {
        SectionTitle("清空本机浏览记录？")
        Text("搜索页的「继续浏览」也会清空。片库、操作记录和离线历史将保留。", color = jhsPalette.secondary)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextAction("取消", { clearing = false })
            TextAction("确认清空", { clearing = false; model.clearVisits() }, enabled = !progress.busy, color = jhsPalette.danger)
        }
    }
    searchNumber?.let { number ->
        GlassSheet({ searchNumber = null }) {
            SectionTitle(number)
            Text("片库中没有唯一匹配的作品。精确搜索会将此番号发送到在线目录。", color = jhsPalette.secondary)
            Row(Modifier.fillMaxWidth().padding(top = JhsSpace.sm), horizontalArrangement = Arrangement.SpaceBetween) {
                TextAction("取消", { searchNumber = null })
                PrimaryActionButton("精确搜索", { searchNumber = null; exactSearch(number) })
            }
        }
    }
    selected?.let { item ->
        val retry = item.action == HistoryAction.RETRY
        GlassSheet({ selected = null }) {
            SectionTitle(if (retry) "重试离线任务" else "撤销此操作")
            Text(item.title, color = jhsPalette.text)
            if (item.numbers.isNotEmpty()) {
                val more = if (item.numbers.size > 3) " 等 ${item.numbers.size} 部" else ""
                Text(item.numbers.take(3).joinToString("、") + more, color = jhsPalette.text)
            }
            if (retry) Text("将核对原账号和任务状态，仅在确认失败后重新投递。", color = jhsPalette.secondary)
            Row(Modifier.fillMaxWidth().padding(top = JhsSpace.sm), horizontalArrangement = Arrangement.SpaceBetween) {
                TextAction("取消", { selected = null })
                PrimaryActionButton(if (retry) "确认重试" else "确认撤销", {
                    selected = null
                    model.perform(item)
                }, enabled = !progress.busy)
            }
        }
    }
}

@Composable
private fun HistoryCard(row: HistoryItem, enabled: Boolean, inspect: (String) -> Unit, action: () -> Unit) {
    SettingsCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            Text(row.title, Modifier.weight(1f), color = jhsPalette.text, style = MaterialTheme.typography.titleMedium)
            val tone = when (row.download) {
                DownloadState.FAILED -> jhsPalette.danger
                DownloadState.PENDING -> jhsPalette.warning
                DownloadState.COMPLETED -> jhsPalette.success
                else -> jhsPalette.secondary
            }
            StatusBadge(row.status, tone)
        }
        HistoryNumbers(row.numbers, enabled, inspect)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (row.at > 0) syncTime(row.at) else "时间未知", Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
            row.action?.let { TextAction(it.label, action, enabled = enabled) }
            if (row.action == null && row.download != null && row.download != DownloadState.COMPLETED) {
                Text("仅供查看", style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
            }
        }
    }
}

@Composable
private fun HistoryNumbers(numbers: List<String>, enabled: Boolean, inspect: (String) -> Unit) {
    if (numbers.isEmpty()) return
    var count by rememberSaveable(numbers) { mutableIntStateOf(3) }
    FilterFlow {
        for (number in numbers.take(count)) {
            TextAction(number, { inspect(number) }, enabled = enabled)
        }
        if (numbers.size > count) {
            val remaining = numbers.size - count
            val label = if (remaining > 30) "再展开 30 部（余 $remaining 部）" else "展开其余 $remaining 部"
            TextAction(label, { count += 30 }, icon = Glyph.DOWN)
        } else if (count > 3) TextAction("收起", { count = 3 }, icon = Glyph.UP)
    }
}
