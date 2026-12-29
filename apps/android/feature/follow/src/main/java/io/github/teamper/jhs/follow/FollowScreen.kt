package io.github.teamper.jhs.follow

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import io.github.teamper.jhs.data.LinkProblem
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

enum class FollowAction(val label: String, val days: Long? = null, val status: Status? = null) {
    SNOOZE_ONE("暂缓 1 天", days = 1), SNOOZE_THREE("暂缓 3 天", days = 3), SNOOZE_SEVEN("暂缓 7 天", days = 7),
    SKIP("跳过"), FAVORITE("收藏", status = Status.FAVORITE), DOWNLOAD("已下载", status = Status.DOWNLOADED),
}

@Composable
fun FollowedActorsScreen(actors: List<Actor>, padding: PaddingValues, open: (Actor) -> Unit, manage: () -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = padding, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("已关注 " + actors.size + " 人", Modifier.weight(1f), color = jhsPalette.secondary)
                TextAction("追新管理", manage, icon = Glyph.SETTINGS)
            }
        }
        if (actors.isEmpty()) item { StatePlaceholder(Glyph.PERSON, "在演员页点关注，即可在这里找到她") }
        items(actors, key = Actor::key) { actor ->
            ActorCard(actor, open = { open(actor) })
        }
    }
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
            if (actors.isEmpty() || online) TextAction("扫新", { event(FollowUiEvent.StartScan) }, enabled = online && !scanning)
            FilterButton(filters.activeCount, { filtersOpen = true })
        }
        if (!actorsView) FilterFlow {
            TextAction(review?.label ?: "全部状态", { filtersOpen = true })
            TextAction(if (groupByActor) "按演员" else "按日期", { setFilters(filters.copy(groupByActor = !groupByActor)) },
                icon = Glyph.LIST)
            if (pending.isNotEmpty()) TextAction("连续处理", { event(FollowUiEvent.OpenQueue) })
        }
    }) { listPadding ->
        LazyVerticalGrid(
            columns = GridCells.Fixed(if (compact) 1 else 2),
            contentPadding = listPadding, modifier = Modifier.fillMaxSize().testTag("follow-results"),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (state.links.available && (actorsView || actors.isEmpty() || state.links.hints.isNotEmpty() ||
                    state.linkProgress != null)) item(key = "javdb-actors", span = { GridItemSpan(maxLineSpan) }) {
                ActorLinkPanel(state, event)
            }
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
                StatePlaceholder(if (actorsView) Glyph.PERSON else Glyph.EMPTY, empty,
                    primary = if (actors.isNotEmpty() && filters.activeCount > 0) {
                        PlaceholderAction("清除条件") { setFilters(filters.cleared()) }
                    } else null)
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
            FilterFlow {
                for (item in ActorHeight.entries) FilterChoice(item.label, height == item) { setFilters(filters.copy(height = item)) }
            }
            Text("罩杯（可多选）", color = jhsPalette.secondary)
            FilterFlow {
                FilterChoice("不限", cups.isEmpty()) { setFilters(filters.copy(cups = emptySet())) }
                for (item in ('A'..'K').map(Char::toString)) FilterChoice(item, item in cups) {
                    setFilters(filters.copy(cups = if (item in cups) cups - item else cups + item))
                }
            }
            if (classes.isNotEmpty()) {
                Text("演员类别", color = jhsPalette.secondary)
                FilterFlow {
                    FilterChoice("不限", classification == null) { setFilters(filters.copy(classification = null)) }
                    for (item in classes) FilterChoice(item, item == classification) { setFilters(filters.copy(classification = item)) }
                }
            }
            if (!actorsView) {
                Text("处理状态", color = jhsPalette.secondary)
                FilterFlow {
                    FilterChoice("全部", review == null) { setFilters(filters.copy(disposition = null)) }
                    for (item in FollowDisposition.entries) FilterChoice(item.label, review == item) {
                        setFilters(filters.copy(disposition = item))
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextAction("清空条件", { setFilters(filters.cleared()) }, enabled = filters.activeCount > 0)
                TextAction("完成", { filtersOpen = false }, icon = Glyph.CHECK)
            }
        }
    }
    state.queue?.let { queue ->
        FollowQueue(queue, { event(FollowUiEvent.Process(it)) }, { event(FollowUiEvent.UndoQueue) },
            { event(FollowUiEvent.CloseQueue) }, open, more)
    }
}

@Composable
private fun ActorLinkPanel(state: FollowUiState, event: (FollowUiEvent) -> Unit) {
    val links = state.links
    val busy = state.linkProgress != null
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs)) {
            TextAction("从 JavDB 导入关注演员", { event(FollowUiEvent.ImportActors) },
                enabled = links.bound && !busy, icon = Glyph.DOWNLOAD)
            if (!links.bound) Text("请先在账号设置中连接 JavDB", color = jhsPalette.secondary)
            else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("同步关注到 JavDB", color = jhsPalette.text)
                        Text("仅同步此后在本机的关注和取消关注", color = jhsPalette.secondary,
                            style = MaterialTheme.typography.bodySmall)
                    }
                    JhsSwitch(links.enabled, { event(FollowUiEvent.EnableLink(it)) }, enabled = !busy)
                }
            }
            state.linkProgress?.let { Text(it, color = jhsPalette.secondary) }
            for (hint in links.hints) {
                val name = state.catalog.rows.actors.find { it.key == hint.id }?.name ?: hint.id
                val action = if (hint.following) "关注" else "取消关注"
                val issue = when (hint.problem) {
                    LinkProblem.LOGIN -> "请重新连接 JavDB"
                    LinkProblem.FAILED -> "同步失败"
                    else -> "结果待核实"
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("$action $name · $issue", Modifier.weight(1f), color = jhsPalette.warning)
                    TextAction("重试", { event(FollowUiEvent.RetryLink(hint)) }, enabled = !busy)
                }
            }
        }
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
                TextAction("取消扫新", cancel)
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
                            TextAction("重试扫新", { retry(failure.actor) }, enabled = !progress.running)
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
                if (state.undoId != null) TextAction("撤销", undo, enabled = !busy)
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
                TextAction("完成", close)
                return@Column
            }
            ChipRail {
                for (item in FollowAction.entries) TextAction(item.label, {
                    if (!busy) process(item)
                }, icon = item.status?.glyph(), enabled = !busy)
            }
            if (busy) LoadingProgress()
        }
    }
}
