package io.github.teamper.jhs.discover

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.data.followNumber
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first

@Composable
fun DiscoverScreen(
    state: DiscoverUiState, event: (DiscoverUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    manageActors: () -> Unit, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, login: (String) -> Unit,
    selecting: Boolean = selected.isNotEmpty(), header: HomeHeaderSlot? = null,
) {
    val options = state.options
    val query = options.query
    var filters by rememberSaveable { mutableStateOf(false) }
    val positions = rememberSaveableStateHolder()
    var currentGrid by remember(options.channel) { mutableStateOf<LazyGridState?>(null) }
    val people = query.ranking == "actors"
    val localCount = if (people) 0 else options.filters.size
    val filterCount = query.tags.size + localCount + listOf(query.category != "all",
        !people && options.sort != DiscoverySort.DEFAULT, options.onlyUnread,
        query.ranking != null && (query.ranking != "movies" || query.period != "weekly")).count { it }
    val summary = options.summary()
    val tools: (@Composable () -> Unit)? = if (options.following || summary.isNotEmpty()) {
        { DiscoveryTools(state, summary, filterCount, event, manageActors) }
    } else null
    HomePage(padding, header, toolbar = {
        DiscoverToolbar(options.channel, filterCount, { filters = true }) {
            val anchor = currentGrid?.position()?.keys?.firstOrNull { key -> key != "header" }
            event(DiscoverUiEvent.ChangeChannel(it, anchor))
        }
    }) { content ->
        // A skeleton or empty grid would clamp the saved position before Room projects the cards.
        if (state.feed.loading && !state.feed.cached && (state.feed.restored || options.following)) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(content)) {
                tools?.invoke()
                LoadingProgress()
            }
        } else positions.SaveableStateProvider(options.channel.name) {
            key(query, options.sort) {
                val feed = if (options.following) state.feed.copy(refreshing = state.scan.running) else state.feed
                val grid = rememberCatalogGrid(state.works, feed, hasHeader = tools != null || feed.previousPage != null)
                DisposableEffect(grid) {
                    currentGrid = grid
                    onDispose { if (currentGrid === grid) currentGrid = null }
                }
                CatalogResults(grid, state.works, feed, state.preferences.compact, selected, content, "discover-results",
                    autoPage = !filters && state.preferences.autoPage && (people || options.sort == DiscoverySort.DEFAULT),
                    previous = { event(DiscoverUiEvent.PreviousPage) },
                    next = { event(DiscoverUiEvent.NextPage) }, retry = { event(DiscoverUiEvent.Retry) }, login = login,
                    refresh = { event(DiscoverUiEvent.Refresh) }, open = { work ->
                        if (options.following && !selecting) {
                            followNumber(work.number)?.takeIf(state.unread::contains)?.let {
                                event(DiscoverUiEvent.MarkRead(setOf(it)))
                            }
                        }
                        open(work)
                    }, more = more, showActor = showActor,
                    people = people, tools = tools,
                    empty = {
                        when {
                            options.onlyUnread && state.readNumbers != null -> StatePlaceholder(Glyph.FOLLOW, "当前条件下没有未阅作品",
                                primary = PlaceholderAction("查看全部") { event(DiscoverUiEvent.ToggleUnread) })
                            localCount > 0 -> StatePlaceholder(Glyph.FILTER,
                                if (feed.nextPage != null || feed.previousPage != null) "已加载的作品中暂无匹配" else "没有匹配的结果",
                                primary = PlaceholderAction("清除本地筛选") { event(DiscoverUiEvent.ClearLocalFilters) })
                            filterCount > 0 -> StatePlaceholder(Glyph.FILTER, "没有匹配的结果",
                                primary = PlaceholderAction("清除条件") { event(DiscoverUiEvent.ResetFilters) })
                            options.following -> StatePlaceholder(Glyph.FOLLOW, "暂无新作",
                                description = "关注演员后，向下拉动即可检查新作。")
                            else -> StatePlaceholder(Glyph.EMPTY, "暂无作品",
                                primary = PlaceholderAction("刷新") { event(DiscoverUiEvent.Refresh) })
                        }
                    })
            }
        }
    }
    if (filters) DisposableEffect(Unit) {
        event(DiscoverUiEvent.ReadFacets)
        onDispose { event(DiscoverUiEvent.CloseFacets) }
    }
    if (filters) GlassSheet({ filters = false }) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("筛选与排序", Modifier.weight(1f))
            TextAction("清空条件", { event(DiscoverUiEvent.ResetFilters) }, enabled = filterCount > 0)
            TextAction("完成", { filters = false })
        }
        if (query.ranking != "actors") {
            Text("排序", color = jhsPalette.secondary)
            FilterFlow {
                for (sort in DiscoverySort.entries) FilterChoice(sort.label, sort == options.sort) {
                    event(DiscoverUiEvent.SortChanged(sort))
                    filters = false
                }
            }
            Text("片库状态", color = jhsPalette.secondary)
            FilterFlow {
                FilterChoice("全部", options.filters.isEmpty()) {
                    event(DiscoverUiEvent.ClearLocalFilters)
                }
                for (filter in CatalogFilter.entries) FilterChoice(filter.label, filter in options.filters) {
                    event(DiscoverUiEvent.FilterChanged(filter))
                    if (filter == CatalogFilter.FAVORITE) filters = false
                }
            }
        }
        if (options.channel == Channel.LATEST) {
            Text("目录类别", color = jhsPalette.secondary)
            FilterFlow {
                for ((id, label) in categories) FilterChoice(label, id == query.category) {
                    event(DiscoverUiEvent.CategoryChanged(id))
                }
            }
        }
        if (query.ranking != null) {
            Text("榜单", color = jhsPalette.secondary)
            FilterFlow {
                for ((id, label) in ranks) FilterChoice(label, id == query.ranking) { event(DiscoverUiEvent.RankingChanged(id)) }
            }
            FilterFlow {
                for ((id, label) in periods) FilterChoice(label, id == query.period) { event(DiscoverUiEvent.PeriodChanged(id)) }
            }
        } else if (!options.following) {
            if (state.facets.loading) ListRowSkeleton()
            state.facets.issue?.let { issue ->
                Text(issue.message, color = jhsPalette.secondary)
                FilterFlow {
                    TextAction("重试", { event(DiscoverUiEvent.ReadFacets) })
                    issue.loginSite?.let { TextAction("打开登录", { login(it) }) }
                }
            }
            state.facets.entries.groupBy(Facet::group).entries.take(12).forEach { (label, group) ->
                if (label.isNotBlank()) Text(label, color = jhsPalette.secondary)
                FilterFlow {
                    for (facet in group.take(45)) FilterChoice(facet.label, query.tags[facet.key] == facet.value) {
                        event(DiscoverUiEvent.TagToggled(facet))
                    }
                }
            }
        }
    }
}

@Composable
private fun DiscoveryTools(
    state: DiscoverUiState, summary: String, filterCount: Int, event: (DiscoverUiEvent) -> Unit, manageActors: () -> Unit,
) {
    val options = state.options
    Column(Modifier.fillMaxWidth()) {
        if (summary.isNotEmpty()) key(summary) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(summary, Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(vertical = JhsSpace.xxs),
                    color = jhsPalette.secondary, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1)
                if (filterCount > 0) IconAction(Glyph.CLOSE, "清空条件", { event(DiscoverUiEvent.ResetFilters) })
            }
        }
        if (options.following) {
            val scan = state.scan
            if (state.readNumbers != null) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                    Text("未阅 " + state.unread.size, color = jhsPalette.accent,
                        fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    FilterChoice("只看未阅", options.onlyUnread, compact = true) { event(DiscoverUiEvent.ToggleUnread) }
                    TextAction("本次结果标为已阅", { event(DiscoverUiEvent.MarkRead(state.unread)) },
                        enabled = state.unread.isNotEmpty())
                }
            } else if (!state.feed.loading) {
                Text("本机已阅记录暂不可用", color = jhsPalette.secondary)
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm, Alignment.CenterHorizontally)) {
                TextAction(if (scan.running) "停止 · " + scan.completed + "/" + scan.total else "扫新",
                    { event(DiscoverUiEvent.ToggleScan) }, icon = Glyph.REFRESH)
                TextAction("管理关注演员", manageActors, icon = Glyph.PERSON)
            }
            if (!scan.running && scan.failures.isNotEmpty()) {
                TextAction("有 " + scan.failures.size + " 位演员扫新失败，查看详情", manageActors,
                    Modifier.fillMaxWidth(), color = jhsPalette.warning)
            }
        }
    }
}

@Composable
private fun CatalogResults(
    grid: LazyGridState, works: List<Work>, feed: CatalogFeed, compact: Boolean, selected: Set<String>,
    padding: PaddingValues, tag: String, previous: () -> Unit,
    autoPage: Boolean, next: () -> Unit, retry: () -> Unit, login: (String) -> Unit, refresh: () -> Unit,
    open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, people: Boolean,
    tools: (@Composable () -> Unit)?, empty: @Composable () -> Unit,
) {
    // A filtered page may yield no new rows. Stop after a few such pages until the user asks for more.
    var attempts by rememberSaveable(works.lastOrNull()?.key, feed.actors.lastOrNull()?.key, feed.refreshing) {
        mutableIntStateOf(0)
    }
    var resumeAuto by remember(grid, feed.restored) { mutableStateOf(!feed.restored) }
    if (!resumeAuto) LaunchedEffect(grid) {
        snapshotFlow { grid.isScrollInProgress }.first { it }
        resumeAuto = true
    }
    val automatic = autoPage && resumeAuto && feed.canAutoPage(attempts)
    val emptyResults = works.isEmpty() && feed.actors.isEmpty()
    if (automatic) {
        LaunchedEffect(grid, feed.nextPage, emptyResults) {
            if (!emptyResults) snapshotFlow { grid.layoutInfo.visibleItemsInfo.any { it.key == "footer" } }.first { it }
            attempts++
            next()
        }
    }
    val initialLoad = feed.initialLoad
    val showEmpty = emptyResults && !automatic && !feed.loading && !feed.refreshing && feed.issue == null
    RefreshableList(feed.refreshing, refresh, Modifier.fillMaxSize(), padding.calculateTopPadding()) {
        WorkWall(works, compact, selected, padding, Modifier.testTag(tag), state = grid, loading = initialLoad && !people,
            top = if (tools == null && feed.previousPage == null && !showEmpty) null else ({
                Column {
                    tools?.invoke()
                    if (feed.previousPage != null) when {
                        feed.prepending && feed.issue != null -> CatalogFailure(feed.issue, retry, login)
                        feed.prepending -> LoadingProgress()
                        else -> TextAction("加载上一页", previous, Modifier.fillMaxWidth(),
                            enabled = !feed.loading && feed.issue == null)
                    }
                    if (showEmpty) empty()
                }
            }),
            end = {
                when {
                    feed.prepending -> Unit
                    feed.issue != null -> CatalogFailure(feed.issue, retry, login)
                    (feed.loading && !initialLoad && !feed.refreshing) || (automatic && emptyResults) -> LoadingProgress()
                    !feed.loading && feed.nextPage != null -> TextAction("加载下一页", { attempts = 0; next() }, Modifier.fillMaxWidth())
                }
            }, open = open, more = more, extraItems = {
                if (initialLoad && people) items(6, span = { GridItemSpan(maxLineSpan) }) { ListRowSkeleton() }
                items(feed.actors, key = Actor::gridKey, span = { GridItemSpan(maxLineSpan) }) { actor ->
                    ActorCard(actor, open = { showActor(actor) })
                }
            })
    }
}

@Composable
private fun CatalogFailure(issue: CatalogIssue, retry: () -> Unit, login: (String) -> Unit) {
    val site = issue.loginSite
    if (site != null) StatePlaceholder(Glyph.LOCK, "来源需要验证", description = issue.message,
        primary = PlaceholderAction("打开登录") { login(site) }, secondary = PlaceholderAction("重试", retry))
    else StatePlaceholder(Glyph.ERROR, "读取失败", description = issue.message,
        primary = PlaceholderAction("重试", retry))
}

internal val CatalogFeed.initialLoad get() =
    loading && !refreshing && works.isEmpty() && actors.isEmpty() && nextPage == null && previousPage == null

internal fun CatalogFeed.canAutoPage(attempts: Int) =
    !loading && !refreshing && issue == null && nextPage != null && attempts < 3

private val categories = linkedMapOf("all" to "全部", "censored" to "有码", "uncensored" to "无码",
    "western" to "欧美", "anime" to "动画")
private val ranks = linkedMapOf("movies" to "作品榜", "playback" to "播放榜", "top" to "高分榜", "actors" to "演员榜", "fanza_award" to "FANZA")
private val periods = linkedMapOf("daily" to "日榜", "weekly" to "周榜", "monthly" to "月榜")

internal fun DiscoverOptions.summary() = buildList {
    if (query.category != "all") add(categories[query.category] ?: query.category)
    query.ranking?.let { add((ranks[it] ?: it) + " · " + (periods[query.period] ?: query.period)) }
    query.tags.forEach { (key, value) -> add(tagLabels[key] ?: "$key = $value") }
    if (query.ranking != "actors") {
        if (sort != DiscoverySort.DEFAULT) add("按" + sort.label + "排序")
        if (filters.isNotEmpty()) add("筛选 " + filters.joinToString("、") { it.label })
    }
}.joinToString(" · ")
