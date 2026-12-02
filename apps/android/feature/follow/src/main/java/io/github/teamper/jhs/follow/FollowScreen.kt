package io.github.teamper.jhs.follow

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.data.ScanProgress
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

enum class FollowAction(val label: String, val days: Long? = null, val status: Status? = null) {
    SNOOZE_ONE("暂缓 1 天", days = 1), SNOOZE_THREE("暂缓 3 天", days = 3), SNOOZE_SEVEN("暂缓 7 天", days = 7),
    SKIP("跳过"), FAVORITE("收藏", status = Status.FAVORITE), DOWNLOAD("已下载", status = Status.DOWNLOADED),
}

@Composable
fun FollowScreen(
    state: FollowUiState, event: (FollowUiEvent) -> Unit, padding: PaddingValues,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit,
) {
    val catalog = state.catalog
    val filters = catalog.filters
    val actors = catalog.rows.actors
    val matchedActors = catalog.actors
    val matched = catalog.updates
    val compact = state.compact
    val actorsView = filters.actorsView
    val groupByActor = filters.groupByActor
    val classification = filters.classification
    val height = filters.height
    val cups = filters.cups
    val review = filters.disposition
    val scanning = state.progress.running
    val pending = catalog.pending
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    val classes = remember(actors) { actors.mapNotNull(Actor::classification).distinct().sorted() }
    val groups = remember(matched, groupByActor) {
        matched.groupBy { if (groupByActor) it.actor.name else it.work.releaseDate ?: "其他日期" }
    }
    val activeFilters = listOf(classification != null, height != ActorHeight.ANY,
        cups.isNotEmpty(), !actorsView && review != FollowDisposition.PENDING).count { it }
    val pendingCounts = remember(catalog.rows.updates) {
        catalog.rows.updates.filter { it.disposition == FollowDisposition.PENDING }.groupingBy { it.actor.key }.eachCount()
    }
    fun setFilters(value: FollowFilters) = event(FollowUiEvent.Filters(value))

    CatalogScaffold(padding, header = {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs),
            verticalAlignment = Alignment.CenterVertically) {
            SegmentedTabs(listOf(false, true), actorsView, { if (it) "演员" else "新作" },
                { setFilters(filters.copy(actorsView = it)) }, Modifier.weight(1f))
            val online = actors.any { it.source.online }
            if (actors.isEmpty() || online) Pill("扫新", { event(FollowUiEvent.StartScan) }, enabled = online && !scanning, compact = true)
            FilterButton(activeFilters, { filtersOpen = true })
        }
        if (!actorsView) FilterFlow {
            Pill(review?.label ?: "全部状态", { filtersOpen = true }, compact = true)
            Pill(if (groupByActor) "按演员" else "按日期", { setFilters(filters.copy(groupByActor = !groupByActor)) },
                compact = true, icon = Glyph.LIST)
            if (pending.isNotEmpty()) Pill("连续处理", { event(FollowUiEvent.OpenQueue) }, active = true, compact = true)
        }
    }) { listPadding ->
        LazyVerticalGrid(
            columns = if (compact) GridCells.Fixed(1) else GridCells.Adaptive(158.dp),
            contentPadding = listPadding, modifier = Modifier.fillMaxSize().testTag("follow-results"),
            horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            if (state.progress.total > 0) item(key = "scan-progress", span = { GridItemSpan(maxLineSpan) }) {
                AnimatedVisibility(scanning) { ScanBanner(state.progress) { event(FollowUiEvent.CancelScan) } }
            }
            if (state.progress.failures.isNotEmpty()) item(key = "scan-failures", span = { GridItemSpan(maxLineSpan) }) {
                ScanFailures(state.progress) { event(FollowUiEvent.RetryActor(it)) }
            }
            val empty = when {
                actors.isEmpty() -> "在作品详情或演员页关注演员"
                actorsView && matchedActors.isEmpty() -> "暂无匹配演员"
                !actorsView && matched.isEmpty() -> "暂无匹配新作"
                else -> null
            }
            if (empty != null) item(span = { GridItemSpan(maxLineSpan) }) {
                StatePlaceholder(if (actorsView) Glyph.PERSON else Glyph.EMPTY, empty)
            }
            if (actorsView) {
                items(matchedActors, key = Actor::key, span = { GridItemSpan(maxLineSpan) }) { actor ->
                    ActorCard(actor, { showActor(actor) }, pendingCounts[actor.key] ?: 0)
                }
            } else for ((name, group) in groups) {
                item(key = "group:$name", span = { GridItemSpan(maxLineSpan) }) {
                    Text(name, Modifier.padding(horizontal = 6.dp), color = jhsPalette.secondary)
                }
                items(group.distinctBy { it.work.key }, key = { "$name:${it.work.key}" }) { item ->
                    WorkCard(item.work, compact, item.work.key in selected, { open(item.work) }, { more(item.work) })
                }
            }
        }
    }
    if (filtersOpen) GlassSheet({ filtersOpen = false }) {
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            SectionTitle("追新筛选")
            Text("身高", color = jhsPalette.secondary)
            FilterFlow { for (item in ActorHeight.entries) Pill(item.label, { setFilters(filters.copy(height = item)) }, height == item) }
            Text("罩杯（可多选）", color = jhsPalette.secondary)
            FilterFlow {
                Pill("不限", { setFilters(filters.copy(cups = emptySet())) }, cups.isEmpty())
                for (item in ('A'..'K').map(Char::toString)) Pill(item, {
                    setFilters(filters.copy(cups = if (item in cups) cups - item else cups + item))
                }, item in cups)
            }
            if (classes.isNotEmpty()) {
                Text("演员类别", color = jhsPalette.secondary)
                FilterFlow {
                    Pill("不限", { setFilters(filters.copy(classification = null)) }, classification == null)
                    for (item in classes) Pill(item, { setFilters(filters.copy(classification = item)) }, item == classification)
                }
            }
            if (!actorsView) {
                Text("处理状态", color = jhsPalette.secondary)
                FilterFlow {
                    Pill("全部", { setFilters(filters.copy(disposition = null)) }, review == null)
                    for (item in FollowDisposition.entries) Pill(item.label, { setFilters(filters.copy(disposition = item)) }, review == item)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("清空条件", { setFilters(FollowFilters(actorsView = actorsView, groupByActor = groupByActor)) })
                Pill("完成", { filtersOpen = false }, active = true, icon = Glyph.CHECK)
            }
        }
    }
    state.queue?.let { queue ->
        FollowQueue(queue, { event(FollowUiEvent.Process(it)) }, { event(FollowUiEvent.UndoQueue) },
            { event(FollowUiEvent.CloseQueue) }, open, more)
    }
}

@Composable
private fun ScanBanner(progress: ScanProgress, cancel: () -> Unit) {
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("已扫描 ${progress.completed} / ${progress.total}",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium)
                    progress.currentActorName?.let { Text(it, color = jhsPalette.secondary) }
                }
                Pill("取消扫新", cancel, compact = true)
            }
            LinearProgressIndicator(progress = { progress.completed.toFloat() / progress.total.coerceAtLeast(1) },
                modifier = Modifier.fillMaxWidth(), color = jhsPalette.accent, trackColor = jhsPalette.recessed)
        }
    }
}

@Composable
private fun ScanFailures(progress: ScanProgress, retry: (Actor) -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xxs)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("扫新失败 · ${progress.failures.size}", Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium, color = jhsPalette.warning)
                GlyphButton(Glyph.EXPAND, if (expanded) "收起失败演员" else "展开失败演员", { expanded = !expanded })
            }
            AnimatedVisibility(expanded) {
                Column(verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                    for (failure in progress.failures.values) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                            Column(Modifier.weight(1f)) {
                                Text(failure.actor.name, style = MaterialTheme.typography.titleMedium)
                                Text(failure.reason, color = jhsPalette.secondary)
                            }
                            Pill("重试扫新", { retry(failure.actor) }, enabled = !progress.running, compact = true)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FollowQueue(
    state: FollowQueueState, process: (FollowAction) -> Unit, undo: () -> Unit, close: () -> Unit, open: (Work) -> Unit, more: (Work) -> Unit,
) {
    val works = state.works
    val index = state.index
    val busy = state.loading
    val message = state.issue ?: state.message
    val current = works.getOrNull(index)
    GlassSheet(close) {
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            SectionTitle("剩余 ${works.size - index} 部")
            LinearProgressIndicator(progress = { index.toFloat() / works.size.coerceAtLeast(1) },
                modifier = Modifier.fillMaxWidth(), color = jhsPalette.accent, trackColor = jhsPalette.recessed)
            if (message != null || state.undoId != null) Row(verticalAlignment = Alignment.CenterVertically) {
                Text(message.orEmpty(), Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, color = jhsPalette.secondary)
                if (state.undoId != null) Pill("撤销", undo, compact = true, enabled = !busy)
            }
            AnimatedContent(current, transitionSpec = {
                (fadeIn() + slideInHorizontally { it / 6 }) togetherWith fadeOut()
            }, label = "follow-queue") { item ->
                if (item == null) Text("已处理完毕", color = jhsPalette.text)
                else WorkCard(item, false, false, {
                    if (!busy && item == works.getOrNull(index)) { close(); open(item) }
                }, {
                    if (!busy && item == works.getOrNull(index)) { close(); more(item) }
                })
            }
            if (current == null) {
                Pill("完成", close, active = true)
                return@Column
            }
            ChipRail {
                for (item in FollowAction.entries) Pill(item.label, {
                    if (!busy) process(item)
                }, compact = true, icon = item.status?.glyph(), enabled = !busy)
            }
            if (busy) LoadingProgress()
        }
    }
}
