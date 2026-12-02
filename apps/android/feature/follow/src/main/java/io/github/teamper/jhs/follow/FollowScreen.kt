package io.github.teamper.jhs.follow

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import top.yukonga.miuix.kmp.basic.Text

enum class FollowAction(val label: String, val days: Long? = null, val status: Status? = null) {
    SNOOZE_ONE("暂缓 1 天", days = 1), SNOOZE_THREE("暂缓 3 天", days = 3), SNOOZE_SEVEN("暂缓 7 天", days = 7),
    SKIP("跳过"), FAVORITE("收藏", status = Status.FAVORITE), DOWNLOAD("已下载", status = Status.DOWNLOADED),
}

@Composable
fun FollowScreen(
    state: FollowUiState, event: (FollowUiEvent) -> Unit, padding: PaddingValues,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit,
) {
    val filters = state.filters
    val actors = state.rows.actors
    val matchedActors = state.actors
    val matched = state.updates
    val compact = state.compact
    val actorsView = filters.actorsView
    val groupByActor = filters.groupByActor
    val classification = filters.classification
    val height = filters.height
    val cups = filters.cups
    val review = filters.disposition
    val scanning = state.progress.running
    val pending = state.pending
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    val classes = actors.mapNotNull(Actor::classification).distinct().sorted()
    val groups = matched.groupBy { if (groupByActor) it.actor.name else it.work.releaseDate ?: "其他日期" }
    val activeFilters = classification != null || height != ActorHeight.ANY || cups.isNotEmpty() || review != FollowDisposition.PENDING
    fun setFilters(value: FollowFilters) = event(FollowUiEvent.Filters(value))

    CatalogScaffold(padding, header = {
        FilterFlow {
            Pill("新作", { setFilters(filters.copy(actorsView = false)) }, !actorsView)
            Pill("演员", { setFilters(filters.copy(actorsView = true)) }, actorsView, icon = Glyph.PERSON)
            val online = actors.any { it.source.online }
            if (scanning) Pill("取消扫新", { event(FollowUiEvent.CancelScan) })
            else if (actors.isEmpty() || online) Pill("扫新", { event(FollowUiEvent.StartScan) }, enabled = online)
            Pill("筛选", { filtersOpen = true }, activeFilters, icon = Glyph.FILTER)
        }
        if (!actorsView) FilterFlow {
            Pill(review?.label ?: "全部状态", { filtersOpen = true })
            Pill(if (groupByActor) "按演员" else "按日期", { setFilters(filters.copy(groupByActor = !groupByActor)) }, icon = Glyph.LIST)
            if (pending.isNotEmpty()) Pill("连续处理", { event(FollowUiEvent.OpenQueue) })
        }
    }) { listPadding ->
        LazyVerticalGrid(
            columns = if (compact) GridCells.Fixed(1) else GridCells.Adaptive(158.dp),
            contentPadding = listPadding, modifier = Modifier.fillMaxSize().testTag("follow-results"),
            horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            for (actor in actors) {
                val failure = state.progress.failures[actor.key]?.reason ?: continue
                item(key = "scan:${actor.key}", span = { GridItemSpan(maxLineSpan) }) {
                    Group {
                        SettingRow(actor.name, detail = failure)
                        Pill("重试扫新", { event(FollowUiEvent.RetryActor(actor)) }, enabled = !scanning, compact = true)
                    }
                }
            }
            val empty = when {
                actors.isEmpty() -> "在作品详情或演员页关注演员"
                actorsView && matchedActors.isEmpty() -> "暂无匹配演员"
                !actorsView && matched.isEmpty() -> "暂无匹配新作"
                else -> null
            }
            if (empty != null) item(span = { GridItemSpan(maxLineSpan) }) {
                Text(empty, Modifier.padding(10.dp), color = jhsPalette.secondary)
            }
            if (actorsView) {
                items(matchedActors, key = Actor::key, span = { GridItemSpan(maxLineSpan) }) { actor ->
                    Group {
                        Row(Modifier.fillMaxWidth().clickable { showActor(actor) }.padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
                            Artwork(actor.cover, Modifier.size(54.dp).clip(RoundedCornerShape(13.dp)), showStatus = false, cacheOnly = !actor.source.online)
                            Column(Modifier.weight(1f)) {
                                Text(actor.name, color = jhsPalette.text, fontSize = 17.sp)
                                actor.classification?.let { Text(it, color = jhsPalette.secondary, fontSize = 13.sp) }
                            }
                            JhsIcon(Glyph.CHEVRON, Modifier.size(16.dp))
                        }
                    }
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
        FollowQueue(queue, { event(FollowUiEvent.Process(it)) }, { event(FollowUiEvent.CloseQueue) }, open, more)
    }
}

@Composable
private fun FollowQueue(
    state: FollowQueueState, process: (FollowAction) -> Unit, close: () -> Unit, open: (Work) -> Unit, more: (Work) -> Unit,
) {
    val works = state.works
    val index = state.index
    val busy = state.loading
    val message = state.issue ?: state.message
    val current = works.getOrNull(index)
    GlassSheet(close) {
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            SectionTitle("剩余 ${works.size - index} 部")
            message?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = jhsPalette.secondary) }
            AnimatedContent(current, transitionSpec = {
                (fadeIn() + slideInHorizontally { it / 6 }) togetherWith fadeOut()
            }, label = "follow-queue") { item ->
                if (item == null) Text("已处理完毕", color = jhsPalette.text)
                else WorkCard(item, true, false, {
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
            if (busy) Text("正在保存…", color = jhsPalette.secondary)
        }
    }
}
