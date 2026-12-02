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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import top.yukonga.miuix.kmp.basic.Text
import java.util.Locale

enum class FollowAction(val label: String, val days: Long? = null, val status: Status? = null) {
    SNOOZE_ONE("暂缓 1 天", days = 1), SNOOZE_THREE("暂缓 3 天", days = 3), SNOOZE_SEVEN("暂缓 7 天", days = 7),
    SKIP("跳过"), FAVORITE("收藏", status = Status.FAVORITE), DOWNLOAD("已下载", status = Status.DOWNLOADED),
}

private enum class HeightPreset(val label: String, val range: IntRange?) {
    ANY("不限", null), UNDER_155("154 cm 以下", 0..154), MID("155–164 cm", 155..164),
    TALL("165–174 cm", 165..174), OVER_174("175 cm 以上", 175..Int.MAX_VALUE),
}

@Composable
fun FollowPage(
    padding: PaddingValues, compact: Boolean, actors: List<Actor>, updates: List<FollowWork>, scanning: Boolean, scan: () -> Unit,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit,
    process: suspend (Work, FollowAction) -> Unit, onVisible: (List<Work>) -> Unit,
    scanFailures: Map<String, String> = emptyMap(), retryScan: (Actor) -> Unit = {}, cancelScan: () -> Unit = {},
) {
    var actorsView by rememberSaveable { mutableStateOf(false) }
    var groupByActor by rememberSaveable { mutableStateOf(true) }
    var classification by rememberSaveable { mutableStateOf<String?>(null) }
    var height by rememberSaveable { mutableStateOf(HeightPreset.ANY) }
    var cups by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    var review by rememberSaveable { mutableStateOf<FollowDisposition?>(FollowDisposition.PENDING) }
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    var queue by remember { mutableStateOf<List<Work>?>(null) }
    val classes = actors.mapNotNull(Actor::classification).distinct().sorted()
    val matchedActors = actors.filter {
        (classification == null || it.classification == classification) &&
            (height.range?.let { range -> it.heightCm?.let(range::contains) == true } ?: true) &&
            (cups.isEmpty() || it.cup?.uppercase(Locale.ROOT)?.take(1)?.let { cup -> cup in cups } == true)
    }
    val actorKeys = matchedActors.map(Actor::key).toSet()
    val scoped = updates.filter { it.actor.key in actorKeys }
    val matched = scoped.filter { review == null || it.disposition == review }
    val groups = matched.groupBy { if (groupByActor) it.actor.name else it.work.releaseDate ?: "其他日期" }
    val pending = scoped.filter { it.disposition == FollowDisposition.PENDING && it.work.eligible }
        .map(FollowWork::work).distinctBy(Work::number)
    val activeFilters = classification != null || height != HeightPreset.ANY || cups.isNotEmpty() || review != FollowDisposition.PENDING
    SideEffect { onVisible(if (actorsView) emptyList() else matched.map(FollowWork::work).distinctBy(Work::key)) }

    CatalogScaffold(padding, header = {
        FilterFlow {
            Pill("新作", { actorsView = false }, !actorsView)
            Pill("演员", { actorsView = true }, actorsView, icon = Glyph.PERSON)
            val online = actors.any { it.source.online }
            if (scanning) Pill("取消扫新", cancelScan)
            else if (actors.isEmpty() || online) Pill("扫新", scan, enabled = online)
            Pill("筛选", { filtersOpen = true }, activeFilters, icon = Glyph.FILTER)
        }
        if (!actorsView) FilterFlow {
            Pill(review?.label ?: "全部状态", { filtersOpen = true })
            Pill(if (groupByActor) "按演员" else "按日期", { groupByActor = !groupByActor }, icon = Glyph.LIST)
            if (pending.isNotEmpty()) Pill("连续处理", { queue = pending })
        }
    }) { listPadding ->
        LazyVerticalGrid(
            columns = if (compact) GridCells.Fixed(1) else GridCells.Adaptive(158.dp),
            contentPadding = listPadding, modifier = Modifier.fillMaxSize().testTag("follow-results"),
            horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            for (actor in actors) {
                val failure = scanFailures[actor.key] ?: continue
                item(key = "scan:${actor.key}", span = { GridItemSpan(maxLineSpan) }) {
                    Group {
                        SettingRow(actor.name, detail = failure)
                        Pill("重试扫新", { retryScan(actor) }, enabled = !scanning, compact = true)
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
            FilterFlow { for (item in HeightPreset.entries) Pill(item.label, { height = item }, height == item) }
            Text("罩杯（可多选）", color = jhsPalette.secondary)
            FilterFlow {
                Pill("不限", { cups = arrayListOf() }, cups.isEmpty())
                for (item in ('A'..'K').map(Char::toString)) Pill(item, {
                    cups = ArrayList(if (item in cups) cups - item else cups + item)
                }, item in cups)
            }
            if (classes.isNotEmpty()) {
                Text("演员类别", color = jhsPalette.secondary)
                FilterFlow {
                    Pill("不限", { classification = null }, classification == null)
                    for (item in classes) Pill(item, { classification = item }, item == classification)
                }
            }
            if (!actorsView) {
                Text("处理状态", color = jhsPalette.secondary)
                FilterFlow {
                    Pill("全部", { review = null }, review == null)
                    for (item in FollowDisposition.entries) Pill(item.label, { review = item }, review == item)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("清空条件", { height = HeightPreset.ANY; cups = arrayListOf(); classification = null; review = FollowDisposition.PENDING })
                Pill("完成", { filtersOpen = false }, active = true, icon = Glyph.CHECK)
            }
        }
    }
    queue?.let { works ->
        FollowQueue(works, process, { queue = null }, open, more)
    }
}

@Composable
private fun FollowQueue(
    works: List<Work>, process: suspend (Work, FollowAction) -> Unit, close: () -> Unit,
    open: (Work) -> Unit, more: (Work) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var index by remember(works) { mutableIntStateOf(0) }
    var busy by remember(works) { mutableStateOf(false) }
    var message by remember(works) { mutableStateOf<String?>(null) }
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
                    if (!busy && current == works.getOrNull(index)) {
                        busy = true
                        scope.launch {
                            try {
                                process(current, item)
                                message = "${current.number ?: current.title} · ${item.label}"
                                index++
                            } catch (cancel: CancellationException) {
                                throw cancel
                            } catch (_: Exception) {
                                message = "处理失败，请重试。"
                            } finally { busy = false }
                        }
                    }
                }, compact = true, icon = item.status?.glyph(), enabled = !busy)
            }
            if (busy) Text("正在保存…", color = jhsPalette.secondary)
        }
    }
}
