package io.github.teamper.jhs.discover

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first
import androidx.compose.material3.Text

private enum class DiscoverSheet { SOURCE, STATUS, SORT }

@Composable
fun DiscoverScreen(
    state: DiscoverUiState,
    event: (DiscoverUiEvent) -> Unit,
    padding: PaddingValues,
    selected: Set<String>,
    search: (Source) -> Unit,
    open: (Work) -> Unit,
    more: (Work) -> Unit,
    showActor: (Actor) -> Unit,
    login: (String) -> Unit,
) {
    val options = state.options
    val query = options.query
    val feed = state.feed
    var panel by rememberSaveable { mutableStateOf<DiscoverSheet?>(null) }
    val isLanding = query.source == Source.JAVDB && query.category == "all" && query.ranking == null &&
        query.tags.isEmpty() && options.filter == CatalogFilter.ALL && options.sort == DiscoverySort.DEFAULT
    val recent = state.recent.takeIf { isLanding }.orEmpty()
    val actorResults = query.ranking == "actors"
    val conditions = buildList {
        if (query.tags.isNotEmpty()) add("标签 " + query.tags.size)
        query.ranking?.let { add(ranks.getValue(it)); add(periods.getValue(query.period)) }
        if (query.category != "all") add("类别 " + categories.getValue(query.category))
    }
    val conditionLabel = if (conditions.isEmpty()) "来源筛选" else "来源 · " + conditions.joinToString(" · ")

    CatalogScaffold(padding, header = {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            for (source in Source.entries.filter(Source::online)) {
                Pill(source.label, { event(DiscoverUiEvent.SourceChanged(source)) }, query.source == source, modifier = Modifier.weight(1f))
            }
            Pill("搜索", { search(query.source) }, icon = Glyph.SEARCH)
        }
        FilterFlow {
            Pill(if (options.filter == CatalogFilter.ALL) "内置筛选" else "内置 · " + options.filter.label,
                { panel = DiscoverSheet.STATUS }, options.filter != CatalogFilter.ALL, icon = Glyph.FILTER)
            Pill(conditionLabel, {
                panel = DiscoverSheet.SOURCE
                if (query.ranking == null) event(DiscoverUiEvent.ReadFacets)
            }, conditions.isNotEmpty())
            if (!actorResults) Pill("排序 · " + options.sort.label, { panel = DiscoverSheet.SORT },
                options.sort != DiscoverySort.DEFAULT)
        }
    }) { content ->
        key(query, options.sort) {
            CatalogResults(state.works, feed, state.preferences.compact, selected, content, "discover-results",
                autoPage = state.preferences.autoPage && (actorResults || options.sort == DiscoverySort.DEFAULT),
                next = { event(DiscoverUiEvent.NextPage) }, retry = { event(DiscoverUiEvent.Retry) }, login = login,
                refresh = { event(DiscoverUiEvent.Refresh) },
                open = open, more = more, showActor = showActor,
                recent = recent)
        }
    }

    panel?.let { page ->
        GlassSheet({ panel = null }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (page) {
                    DiscoverSheet.STATUS -> {
                        SectionTitle("内置筛选")
                        for (filter in CatalogFilter.entries) SettingRow(filter.label, checked = filter == options.filter, onClick = {
                            event(DiscoverUiEvent.FilterChanged(filter))
                            panel = null
                        })
                        Pill("清空条件", { event(DiscoverUiEvent.FilterChanged(CatalogFilter.ALL)); panel = null }, icon = Glyph.CLOSE)
                    }
                    DiscoverSheet.SORT -> {
                        SectionTitle("排序")
                        for (sort in DiscoverySort.entries) SettingRow(sort.label, checked = sort == options.sort, onClick = {
                            event(DiscoverUiEvent.SortChanged(sort))
                            panel = null
                        })
                    }
                    DiscoverSheet.SOURCE -> {
                        SectionTitle("来源筛选")
                        if (query.source != Source.FC2) {
                            Text("目录类别", color = jhsPalette.secondary)
                            FilterFlow {
                                for ((id, label) in categories) Pill(label, { event(DiscoverUiEvent.CategoryChanged(id)) }, id == query.category)
                            }
                            Text("榜单", color = jhsPalette.secondary)
                            FilterFlow {
                                for ((id, label) in ranks) Pill(label, { event(DiscoverUiEvent.RankingChanged(id)) }, id == query.ranking)
                            }
                        }
                        if (query.ranking != null) FilterFlow {
                            for ((id, label) in periods) Pill(label, { event(DiscoverUiEvent.PeriodChanged(id)) }, id == query.period)
                        } else {
                            if (state.facets.loading) ListRowSkeleton()
                            state.facets.issue?.let { issue ->
                                Text(issue.message, color = jhsPalette.secondary)
                                FilterFlow {
                                    Pill("重试", { event(DiscoverUiEvent.ReadFacets) })
                                    issue.loginSite?.let { Pill("打开登录", { login(it) }) }
                                }
                            }
                            state.facets.entries.groupBy(Facet::group).entries.take(12).forEach { (label, group) ->
                                if (label.isNotBlank()) Text(label, color = jhsPalette.secondary)
                                FilterFlow {
                                    for (facet in group.take(45)) Pill(facet.label, { event(DiscoverUiEvent.TagToggled(facet)) },
                                        query.tags[facet.key] == facet.value)
                                }
                            }
                        }
                        FilterFlow {
                            Pill("清空条件", { event(DiscoverUiEvent.ResetFilters) }, icon = Glyph.CLOSE)
                            Pill("完成", { panel = null }, active = true, icon = Glyph.CHECK)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SearchScreen(
    source: Source, state: SearchUiState, event: (SearchUiEvent) -> Unit, padding: PaddingValues,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, login: (String) -> Unit,
) {
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(state.input.text, { event(SearchUiEvent.Input(it)) }, state.input.mode.hint,
                Modifier.weight(1f), search = true, onSearch = { event(SearchUiEvent.Submit) })
            Pill("搜索", { event(SearchUiEvent.Submit) }, active = state.input.text.isNotBlank())
        }
        FilterFlow {
            val modes = if (source == Source.FC2) listOf(SearchMode.WORK, SearchMode.ADVANCED) else SearchMode.entries
            for (mode in modes) Pill(mode.label, { event(SearchUiEvent.Mode(mode)) }, state.input.mode == mode)
        }
    }) { content ->
        if (state.submitted) CatalogResults(state.feed.works, state.feed, state.preferences.compact, selected, content, "search-results",
            autoPage = state.preferences.autoPage, next = { event(SearchUiEvent.NextPage) }, retry = { event(SearchUiEvent.Retry) },
            login = login, refresh = { event(SearchUiEvent.Refresh) }, open = open, more = more, showActor = showActor)
        else Column(Modifier.fillMaxSize().padding(content), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            if (state.history.isNotEmpty()) {
                SectionTitle("最近搜索")
                FilterFlow {
                    for (item in state.history) Pill(item, { event(SearchUiEvent.HistoryItem(item)) })
                    Pill("清空", { event(SearchUiEvent.ClearHistory) }, icon = Glyph.CLOSE)
                }
            }
        }
    }
}

@Composable
private fun CatalogResults(
    works: List<Work>, feed: CatalogFeed, compact: Boolean, selected: Set<String>, padding: PaddingValues, tag: String,
    autoPage: Boolean, next: () -> Unit, retry: () -> Unit, login: (String) -> Unit, refresh: () -> Unit,
    open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, recent: List<Work> = emptyList(),
) {
    val grid = rememberLazyGridState()
    if (autoPage && !feed.loading && feed.issue == null && feed.nextPage != null) {
        LaunchedEffect(grid, feed.nextPage) {
            snapshotFlow { grid.layoutInfo.visibleItemsInfo.any { it.key == "footer" } }.first { it }
            next()
        }
    }
    val initialLoad = feed.loading && works.isEmpty() && feed.actors.isEmpty()
    RefreshableList(feed.refreshing, refresh, Modifier.fillMaxSize(), padding.calculateTopPadding()) {
        WorkWall(works, compact, selected, padding, Modifier.testTag(tag), state = grid, loading = initialLoad, top = {
            Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                if (recent.isNotEmpty()) {
                    Text("继续浏览", color = jhsPalette.text, fontSize = 16.sp)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(recent, key = Work::key) { item ->
                            WorkCard(item, compact = false, selected = item.key in selected,
                                open = { open(item) }, more = { more(item) }, modifier = Modifier.width(128.dp))
                        }
                    }
                }
                for (actor in feed.actors) Group { SettingRow(actor.name, onClick = { showActor(actor) }) }
                if (works.isEmpty() && feed.actors.isEmpty() && !feed.loading && feed.issue == null) {
                    StatePlaceholder(Glyph.EMPTY, "没有符合条件的结果")
                }
            }
        }, end = {
            val issue = feed.issue
            val site = issue?.loginSite
            when {
                site != null -> StatePlaceholder(Glyph.LOCK, "来源需要验证", description = issue?.message,
                    primary = PlaceholderAction("打开登录") { login(site) }, secondary = PlaceholderAction("重试", retry))
                issue != null -> StatePlaceholder(Glyph.ERROR, "读取失败", description = issue.message,
                    primary = PlaceholderAction("重试", retry))
                feed.loading && !initialLoad && !feed.refreshing -> LoadingProgress()
                !feed.loading && feed.nextPage != null -> Pill("加载下一页", next, compact = true, modifier = Modifier.fillMaxWidth())
            }
        }, open = open, more = more)
    }
}

private val categories = linkedMapOf("all" to "全部", "censored" to "有码", "uncensored" to "无码",
    "western" to "欧美", "fc2" to "FC2", "anime" to "动画")
private val ranks = linkedMapOf("movies" to "作品榜", "playback" to "播放榜", "top" to "高分榜", "actors" to "演员榜", "fanza_award" to "FANZA")
private val periods = linkedMapOf("daily" to "日榜", "weekly" to "周榜", "monthly" to "月榜")
