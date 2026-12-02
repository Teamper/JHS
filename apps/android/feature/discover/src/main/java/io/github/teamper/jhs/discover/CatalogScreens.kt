package io.github.teamper.jhs.discover

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberTopAppBarState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first

private enum class DiscoverSheet { SOURCE, SORT }
private val discoverySources = Source.entries.filter(Source::online)

@OptIn(ExperimentalMaterial3Api::class)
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
    val filterCount = query.tags.size + listOf(query.ranking != null, query.category != "all",
        options.filter != CatalogFilter.ALL, query.ranking != null && query.period != "weekly").count { it }
    val direction = LocalLayoutDirection.current
    val behavior = TopAppBarDefaults.enterAlwaysScrollBehavior(rememberTopAppBarState())
    val colors = jhsPalette
    Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).nestedScroll(behavior.nestedScrollConnection)) {
        TopAppBar(
            title = {
                SegmentedTabs(discoverySources, query.source, Source::label,
                    { event(DiscoverUiEvent.SourceChanged(it)) }, Modifier.widthIn(max = 240.dp).fillMaxWidth())
            },
            actions = {
                GlyphButton(Glyph.SEARCH, "搜索", { search(query.source) })
                FilterButton(filterCount, {
                    panel = DiscoverSheet.SOURCE
                    if (query.ranking == null) event(DiscoverUiEvent.ReadFacets)
                }, "来源筛选")
                if (!actorResults) GlyphButton(Glyph.SORT, "排序 · " + options.sort.label, { panel = DiscoverSheet.SORT })
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.canvas, scrolledContainerColor = colors.elevated),
            windowInsets = WindowInsets(0, 0, 0, 0),
            scrollBehavior = behavior,
            modifier = Modifier.testTag("discover-toolbar"),
        )
        Box(Modifier.weight(1f)) {
            key(query, options.sort) {
                val content = PaddingValues(padding.calculateStartPadding(direction), JhsSpace.xs,
                    padding.calculateEndPadding(direction), padding.calculateBottomPadding())
                CatalogResults(state.works, feed, state.preferences.compact, selected, content, "discover-results",
                    autoPage = state.preferences.autoPage && (actorResults || options.sort == DiscoverySort.DEFAULT),
                    next = { event(DiscoverUiEvent.NextPage) }, retry = { event(DiscoverUiEvent.Retry) }, login = login,
                    refresh = { event(DiscoverUiEvent.Refresh) }, open = open, more = more, showActor = showActor, recent = recent)
            }
        }
    }

    panel?.let { page ->
        GlassSheet({ panel = null }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (page) {
                    DiscoverSheet.SORT -> {
                        SectionTitle("排序")
                        for (sort in DiscoverySort.entries) SettingRow(sort.label, checked = sort == options.sort, onClick = {
                            event(DiscoverUiEvent.SortChanged(sort))
                            panel = null
                        })
                    }
                    DiscoverSheet.SOURCE -> {
                        SectionTitle("来源筛选")
                        Text("片库状态", color = jhsPalette.secondary)
                        FilterFlow {
                            for (filter in CatalogFilter.entries) Pill(filter.label, {
                                event(DiscoverUiEvent.FilterChanged(filter))
                                panel = null
                            }, active = filter == options.filter, compact = true)
                        }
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
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val modes = if (source == Source.FC2) listOf(SearchMode.WORK, SearchMode.ADVANCED) else SearchMode.entries
    LaunchedEffect(Unit) {
        if (!state.submitted) {
            focus.requestFocus()
            keyboard?.show()
        }
    }
    val submit = {
        keyboard?.hide()
        event(SearchUiEvent.Submit)
    }
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(state.input.text, { event(SearchUiEvent.Input(it)) }, state.input.mode.hint,
                Modifier.weight(1f).focusRequester(focus).testTag("catalog-search"), search = true, onSearch = submit)
            Pill("搜索", submit, active = true, enabled = state.input.text.isNotBlank())
        }
        SegmentedTabs(modes, state.input.mode, SearchMode::label, { event(SearchUiEvent.Mode(it)) }, Modifier.fillMaxWidth())
    }) { content ->
        if (state.submitted) CatalogResults(state.feed.works, state.feed, state.preferences.compact, selected, content, "search-results",
            autoPage = state.preferences.autoPage, next = { event(SearchUiEvent.NextPage) }, retry = { event(SearchUiEvent.Retry) },
            login = login, refresh = { event(SearchUiEvent.Refresh) }, open = open, more = more, showActor = showActor)
        else Column(Modifier.fillMaxSize().padding(content).imePadding(), verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            if (state.history.isNotEmpty()) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    SectionTitle("最近搜索")
                    Pill("清空", { event(SearchUiEvent.ClearHistory) }, compact = true)
                }
                FilterFlow {
                    for (item in state.history) HistoryChip(item, {
                        keyboard?.hide()
                        event(SearchUiEvent.HistoryItem(item))
                    }, { event(SearchUiEvent.Forget(item)) })
                }
            }
        }
    }
}

@Composable
private fun HistoryChip(label: String, use: () -> Unit, remove: () -> Unit) {
    Row(Modifier.widthIn(max = 240.dp).clip(MaterialTheme.shapes.extraLarge).background(jhsPalette.recessed)
        .combinedClickable(onClick = use, onLongClick = remove, onLongClickLabel = "移除搜索记录")
        .padding(start = JhsSpace.sm), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
        GlyphButton(Glyph.CLOSE, "移除 $label", remove)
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
                if (works.isEmpty() && feed.actors.isEmpty() && !feed.loading && feed.issue == null) {
                    StatePlaceholder(Glyph.EMPTY, "没有符合条件的结果")
                }
            }
        }, end = {
            val issue = feed.issue
            val site = issue?.loginSite
            when {
                site != null -> StatePlaceholder(Glyph.LOCK, "来源需要验证", description = issue.message,
                    primary = PlaceholderAction("打开登录") { login(site) }, secondary = PlaceholderAction("重试", retry))
                issue != null -> StatePlaceholder(Glyph.ERROR, "读取失败", description = issue.message,
                    primary = PlaceholderAction("重试", retry))
                feed.loading && !initialLoad && !feed.refreshing -> LoadingProgress()
                !feed.loading && feed.nextPage != null -> Pill("加载下一页", next, compact = true, modifier = Modifier.fillMaxWidth())
            }
        }, open = open, more = more, extraItems = {
            items(feed.actors, key = { "actor:" + it.key }, span = { GridItemSpan(maxLineSpan) }) { actor ->
                ActorCard(actor, open = { showActor(actor) })
            }
        })
    }
}

private val categories = linkedMapOf("all" to "全部", "censored" to "有码", "uncensored" to "无码",
    "western" to "欧美", "fc2" to "FC2", "anime" to "动画")
private val ranks = linkedMapOf("movies" to "作品榜", "playback" to "播放榜", "top" to "高分榜", "actors" to "演员榜", "fanza_award" to "FANZA")
private val periods = linkedMapOf("daily" to "日榜", "weekly" to "周榜", "monthly" to "月榜")
