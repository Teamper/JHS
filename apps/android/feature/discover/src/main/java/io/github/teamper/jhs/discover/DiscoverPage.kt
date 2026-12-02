package io.github.teamper.jhs.discover

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.testTag
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import top.yukonga.miuix.kmp.basic.Text

private enum class SearchMode(val label: String, val shortLabel: String, val hint: String) {
    WORK("番号 / 标题", "作品", "番号或标题"),
    ACTOR("演员", "演员", "演员姓名"),
    ADVANCED("进阶搜索", "进阶", "标题关键词"),
}

private enum class SearchPanel { MODE, FILTERS, STATUS, SORT }

@Composable
fun DiscoverPage(
    padding: PaddingValues, compact: Boolean, autoPage: Boolean,
    recent: List<Work>, selected: Set<String>,
    fetch: suspend (CatalogQuery, Boolean) -> CatalogPage,
    project: (List<Work>) -> Flow<List<Work>>,
    open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, onVisible: (List<Work>) -> Unit,
    openSession: (Source) -> Unit, sessionRevisions: Map<String, Int> = emptyMap(),
    foreground: Boolean = true, tabSelected: Boolean = true,
) {
    var text by rememberSaveable { mutableStateOf("") }
    var savedSource by rememberSaveable { mutableStateOf(Source.JAVDB) }
    val source = if (savedSource.online) savedSource else Source.JAVDB
    var mode by rememberSaveable { mutableStateOf(SearchMode.WORK) }
    var category by rememberSaveable { mutableStateOf("all") }
    var ranking by rememberSaveable { mutableStateOf<String?>(null) }
    var period by rememberSaveable { mutableStateOf("weekly") }
    var filter by rememberSaveable { mutableStateOf("全部") }
    var panel by rememberSaveable { mutableStateOf<SearchPanel?>(null) }
    var tagEntries by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    val tagValues = remember(tagEntries) { tagEntries.associate { it.substringBefore(':') to it.substringAfter(':') } }
    var sort by rememberSaveable { mutableStateOf(DiscoverySort.DEFAULT) }
    val actorResults = mode == SearchMode.ACTOR || ranking == "actors"
    val advanced = mode == SearchMode.ADVANCED
    val tagsAvailable = ranking == null && mode != SearchMode.ACTOR && (advanced || text.isBlank())
    val activeTags = if (tagsAvailable) tagValues else emptyMap()
    val browsing = ranking == null && text.isBlank() && !advanced
    val baseQuery = CatalogQuery(source, text, mode == SearchMode.ACTOR, category, ranking, period, activeTags)
    val gridState = key(baseQuery, advanced) { rememberLazyGridState() }
    var page by remember(baseQuery, advanced) { mutableIntStateOf(1) }
    var refresh by remember { mutableIntStateOf(0) }
    var error by remember(baseQuery, advanced) { mutableStateOf<Exception?>(null) }
    var busy by remember(baseQuery, advanced) { mutableStateOf(true) }
    var result by remember(baseQuery, advanced) { mutableStateOf(CatalogPage()) }
    var projectedWorks by remember(baseQuery, advanced) { mutableStateOf(emptyList<Work>()) }
    var projectedSource by remember(baseQuery, advanced) { mutableStateOf<List<Work>?>(null) }
    val query = baseQuery.copy(page = page)
    val facetQuery = CatalogQuery(source = source, category = category, facets = true)
    var facets by remember(facetQuery) { mutableStateOf(emptyList<Facet>()) }
    var facetError by remember(facetQuery) { mutableStateOf<Exception?>(null) }
    var facetRefresh by remember(facetQuery) { mutableIntStateOf(0) }
    val sessionRevision = sessionRevisions[source.sessionSite] ?: 0
    var appliedSession by remember(source.sessionSite) { mutableIntStateOf(sessionRevision) }

    LaunchedEffect(source.sessionSite, sessionRevision) {
        if (appliedSession != sessionRevision && (busy || (error as? CatalogAccessRequired)?.site == source.sessionSite)) refresh++
        if ((facetError as? CatalogAccessRequired)?.site == source.sessionSite) facetRefresh++
        appliedSession = sessionRevision
    }
    LaunchedEffect(query, advanced, refresh) {
        if (query.actorSearch && query.text.isBlank()) {
            busy = false
            return@LaunchedEffect
        }
        busy = true
        error = null
        try {
            if (query.page == 1) delay(260)
            val new = fetch(query, advanced)
            result = if (query.page == 1) new else new.copy(
                works = (result.works + new.works).distinctBy(Work::key),
                actors = (result.actors + new.actors).distinctBy(Actor::key),
            )
        } catch (cancel: CancellationException) { throw cancel }
        catch (problem: Exception) { error = problem }
        finally { busy = false }
    }
    LaunchedEffect(panel, tagsAvailable, facetQuery, facetRefresh) {
        if (panel != SearchPanel.FILTERS || !tagsAvailable || facets.isNotEmpty()) return@LaunchedEffect
        facetError = null
        try { facets = fetch(facetQuery, false).facets }
        catch (cancel: CancellationException) { throw cancel }
        catch (problem: Exception) { facetError = problem }
    }
    LaunchedEffect(result.works, project) {
        val rows = result.works
        project(rows).collect {
            projectedWorks = it
            projectedSource = rows
        }
    }
    val next = result.nextPage
    if (!busy && error == null && projectedSource == result.works && next != null &&
        foreground && (actorResults || sort == DiscoverySort.DEFAULT) && autoPage) {
        LaunchedEffect(baseQuery, next) {
            snapshotFlow { gridState.layoutInfo.visibleItemsInfo.any { it.key == "footer" } }.first { it }
            page = next
        }
    }
    val filteredWorks = projectedWorks.filter {
        when (filter) {
            "待鉴定" -> it.personalRating == null && it.flags == 0
            "仅收藏" -> it.flags and Status.FAVORITE.bit != 0
            "隐藏已看已下载" -> it.flags and (Status.WATCHED.bit or Status.DOWNLOADED.bit) == 0
            else -> true
        }
    }

    val works = remember(filteredWorks, sort) { sort.applyTo(filteredWorks) }

    var recentAtEntry by remember { mutableStateOf(recent) }
    LaunchedEffect(tabSelected) { if (tabSelected) recentAtEntry = recent }
    val latestRecent = remember(recent) { recent.associateBy(Work::key) }
    val recentWorks = recentAtEntry.map { latestRecent[it.key] ?: it }
    val showRecent = recentWorks.isNotEmpty() && browsing && source == Source.JAVDB && category == "all" &&
        activeTags.isEmpty() && filter == "全部" && mode == SearchMode.WORK && sort == DiscoverySort.DEFAULT
    SideEffect { onVisible(if (showRecent) (works + recentWorks).distinctBy(Work::key) else works) }
    val scopeLabels = buildList {
        if (activeTags.isNotEmpty()) add("标签 ${activeTags.size}")
        ranking?.let { add(ranks.getValue(it)); add(periods.getValue(period)) }
        if (browsing && source == Source.JAVDB && category != "all") add("类别 ${categories.getValue(category)}")
    }
    fun clearSourceFilters() {
        category = "all"
        ranking = null
        period = "weekly"
        tagEntries = arrayListOf()
    }
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(text, {
                text = it.take(120)
                ranking = null
                if (text.isNotBlank()) category = "all"
            }, mode.hint, Modifier.weight(1f), search = true)
            Pill(mode.shortLabel, { panel = SearchPanel.MODE })
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (item in Source.entries.filter(Source::online)) {
                Pill(item.label, {
                    if (source != item) {
                        savedSource = item
                        mode = SearchMode.WORK
                        clearSourceFilters()
                    }
                }, source == item, modifier = Modifier.weight(1f))
            }
        }
        FilterFlow {
            Pill(if (filter == "全部") "内置筛选" else "内置 · $filter", { panel = SearchPanel.STATUS },
                filter != "全部", icon = Glyph.FILTER)
            Pill(if (scopeLabels.isEmpty()) "来源筛选" else "来源 · ${scopeLabels.joinToString(" · ")}",
                { panel = SearchPanel.FILTERS }, scopeLabels.isNotEmpty())
            if (!actorResults) Pill("排序 · ${sort.label}", { panel = SearchPanel.SORT }, sort != DiscoverySort.DEFAULT)
        }
    }) { listPadding ->
        key(baseQuery, advanced) {
            WorkWall(
                works, compact, selected, listPadding, Modifier.testTag("discover-results"), state = gridState,
                top = {
                    Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        if (showRecent) {
                            Text("继续浏览", color = jhsPalette.text, fontSize = 16.sp, modifier = Modifier.padding(top = 2.dp))
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(recentWorks, key = Work::key) { item ->
                                    WorkCard(item, compact = false, selected = item.key in selected,
                                        open = { open(item) }, more = { more(item) }, modifier = Modifier.width(128.dp))
                                }
                            }
                        }
                        result.actors.forEach { actor ->
                            Group { SettingRow(actor.name, onClick = { showActor(actor) }) }
                        }
                        if (works.isEmpty() && result.actors.isEmpty() && !busy && error == null) {
                            val empty = if (mode == SearchMode.ACTOR && text.isBlank()) "输入姓名搜索演员" else "没有符合条件的结果"
                            Text(empty, Modifier.padding(vertical = 12.dp), color = jhsPalette.secondary)
                        }
                    }
                },
                end = {
                    val next = result.nextPage
                    when {
                        error != null -> Column(Modifier.padding(vertical = 17.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(if (error is CatalogAccessRequired) "请在官方来源完成登录或验证。" else "来源暂不可用。", color = jhsPalette.secondary)
                            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                Pill("重试", { refresh++ }, compact = true)
                                if (error is CatalogAccessRequired) {
                                    Pill("打开登录", { openSession(source) }, active = true, compact = true)
                                }
                            }
                        }
                        busy -> Text("正在加载…", Modifier.padding(14.dp), color = jhsPalette.secondary)
                        next != null -> {
                            Pill("加载下一页", { page = next }, compact = true, modifier = Modifier.fillMaxWidth())
                        }
                    }
                },
                open = open, more = more,
            )
        }
    }

    panel?.let { selectedPanel ->
        GlassSheet({ panel = null }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (selectedPanel) {
                    SearchPanel.MODE -> {
                        SectionTitle("搜索范围")
                        val modes = if (source == Source.FC2) listOf(SearchMode.WORK, SearchMode.ADVANCED) else SearchMode.entries
                        for (item in modes) SettingRow(item.label, checked = item == mode, onClick = {
                            mode = item; ranking = null; category = "all"; panel = null
                        })
                    }
                    SearchPanel.STATUS -> {
                        SectionTitle("内置筛选")
                        for (item in localFilters) SettingRow(item, checked = item == filter, onClick = {
                            filter = item
                            panel = null
                        })
                        Pill("清空条件", { filter = "全部"; panel = null }, icon = Glyph.CLOSE)
                    }
                    SearchPanel.SORT -> {
                        SectionTitle("排序")
                        for (item in DiscoverySort.entries) SettingRow(item.label, checked = item == sort, onClick = {
                            if (sort != item) {
                                gridState.requestScrollToItem(0)
                                sort = item
                            }
                            panel = null
                        })
                    }
                    SearchPanel.FILTERS -> {
                        SectionTitle("来源筛选")
                        if (source != Source.FC2) {
                            Text("目录类别", color = jhsPalette.secondary)
                            FilterFlow {
                                for ((key, label) in categories) Pill(label, {
                                    text = ""; mode = SearchMode.WORK; ranking = null; category = key; tagEntries = arrayListOf()
                                }, browsing && key == category)
                            }
                            Text("榜单", color = jhsPalette.secondary)
                            FilterFlow {
                                for ((key, label) in ranks) Pill(label, {
                                    text = ""; mode = SearchMode.WORK; category = "all"; tagEntries = arrayListOf()
                                    ranking = key.takeUnless { ranking == key }
                                }, ranking == key)
                            }
                        }
                        if (ranking != null) FilterFlow {
                            for ((key, label) in periods) Pill(label, { period = key }, period == key)
                        }
                        if (tagsAvailable) {
                            facetError?.let {
                                Text(if (it is CatalogAccessRequired) "请在官方来源完成登录或验证。" else "标签暂不可用。", color = jhsPalette.secondary)
                                FilterFlow {
                                    Pill("重试", { facetRefresh++ })
                                    if (it is CatalogAccessRequired) Pill("打开登录", { openSession(source) })
                                }
                            }
                            facets.ifEmpty { result.facets }.groupBy(Facet::group).entries.take(12).forEach { (label, group) ->
                                if (label.isNotBlank()) Text(label, color = jhsPalette.secondary)
                                FilterFlow {
                                    for (item in group.take(45)) Pill(item.label, {
                                        val changed = if (tagValues[item.key] == item.value) tagValues - item.key
                                            else tagValues + (item.key to item.value)
                                        tagEntries = ArrayList(changed.map { (key, value) -> "$key:$value" })
                                    }, tagValues[item.key] == item.value)
                                }
                            }
                        }
                        FilterFlow {
                            Pill("清空条件", ::clearSourceFilters, icon = Glyph.CLOSE)
                            Pill("完成", { panel = null }, active = true, icon = Glyph.CHECK)
                        }
                    }
                }
            }
        }
    }
}

private val categories = linkedMapOf("all" to "全部", "censored" to "有码", "uncensored" to "无码",
    "western" to "欧美", "fc2" to "FC2", "anime" to "动画")
private val ranks = linkedMapOf("movies" to "作品榜", "playback" to "播放榜", "top" to "高分榜", "actors" to "演员榜", "fanza_award" to "FANZA")
private val periods = linkedMapOf("daily" to "日榜", "weekly" to "周榜", "monthly" to "月榜")
private val localFilters = listOf("全部", "待鉴定", "仅收藏", "隐藏已看已下载")
