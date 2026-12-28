package io.github.teamper.jhs.library

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.teamper.jhs.data.LibraryTab
import io.github.teamper.jhs.data.SmartView
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

@Composable
fun LibraryScreen(
    state: LibraryUiState, event: (LibraryUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    open: (Work) -> Unit, more: (Work) -> Unit, history: () -> Unit, manageCollections: () -> Unit,
    followed: () -> Unit, discover: () -> Unit, header: HomeHeaderSlot? = null,
) {
    val query = state.query
    val active = query.flags.countOneBits() + query.excludedFlags.countOneBits() +
        listOf(query.collection != null, query.rated || query.unrated, query.sort != LibrarySort.RECENT).count { it }
    var filters by rememberSaveable { mutableStateOf(false) }
    val shelves = rememberLazyListState()
    val focus = LocalFocusManager.current
    HomePage(padding, header, search = {
        LibrarySearch(query.text) { event(LibraryUiEvent.Search(it)) }
    }, toolbar = {
        Row(Modifier.fillMaxWidth().testTag("library-toolbar"), horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs),
            verticalAlignment = Alignment.CenterVertically) {
            LiquidGlassSurface(Modifier.weight(1f).height(48.dp), kind = GlassKind.BAR) {
                SmartShelves(state, shelves) {
                    focus.clearFocus()
                    event(LibraryUiEvent.Choose(it))
                }
            }
            HomeFilterButton(active, { focus.clearFocus(); filters = true })
        }
    }, modifier = Modifier.imePadding()) { content ->
        LibraryWorks(state, event, content, selected, open, more, header = {
            Row(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.large).background(jhsPalette.surface),
                verticalAlignment = Alignment.CenterVertically) {
                LibraryShortcut("自建清单", Glyph.LIST, manageCollections, state.collections.size)
                ShortcutDivider()
                LibraryShortcut("关注演员", Glyph.PERSON, followed, LocalFollowedActors.current.size)
                ShortcutDivider()
                LibraryShortcut("操作记录", Glyph.HISTORY, history)
            }
        }, empty = {
            val criteria = query.text.isNotBlank() || active > 0
            if (query.missingCollection(state.collections)) {
                StatePlaceholder(Glyph.LIST, "清单已失效", Modifier.padding(top = 32.dp),
                    description = "原清单已删除，请重新选择清单。",
                    primary = state.activeView?.let { view ->
                        PlaceholderAction("修复视图") { event(ShelfEvent.Edit(view.id)) }
                    } ?: PlaceholderAction("调整筛选") { filters = true })
            } else StatePlaceholder(if (criteria) Glyph.SEARCH else Glyph.LIBRARY,
                if (criteria) "没有匹配的作品" else "片库还是空的", Modifier.padding(top = 32.dp),
                description = if (criteria) "换个关键词，或清除筛选条件。" else "收藏、标记或评过分的作品会出现在这里。",
                primary = if (criteria) PlaceholderAction("清除条件") {
                    focus.clearFocus()
                    event(LibraryUiEvent.Search(""))
                    event(LibraryUiEvent.Reset)
                } else PlaceholderAction("去发现", discover))
        })
    }
    if (state.draft != null) {
        ShelfSheet(state, state.draft, event)
    } else if (filters) GlassSheet({ filters = false }) {
        val canManage = state.shelves.error == null && state.total != null
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("片库筛选", Modifier.weight(1f))
            if (canManage) TextAction("管理分类", {
                filters = false
                event(ShelfEvent.Manage)
            }, icon = Glyph.SORT)
        }
        LibraryFilters(query, state.collections, event)
        state.shelves.error?.let { Text(it, color = jhsPalette.danger, style = MaterialTheme.typography.bodySmall) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextAction("重置", { event(LibraryUiEvent.Reset) })
            if (canManage) TextAction("存为常用视图", {
                filters = false
                event(ShelfEvent.Create)
            }, Modifier.weight(1f), enabled = !query.missingCollection(state.collections))
            PrimaryActionButton("完成", { filters = false })
        }
    }
}

@Composable
private fun LibraryFilters(query: LibraryQuery, collections: Map<String, String>, change: (LibraryUiEvent.Filter) -> Unit) {
    for (exclude in listOf(false, true)) {
        Text(if (exclude) "排除状态" else "包含状态", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        val flags = if (exclude) query.excludedFlags else query.flags
        Box(Modifier.testTag(if (exclude) "library-exclude" else "library-include")) {
            FilterFlow {
                for (status in Status.entries) FilterChoice(status.label, flags and status.bit != 0, compact = true) {
                    change(LibraryUiEvent.ToggleStatus(status.bit, exclude))
                }
            }
        }
    }
    Text("个人评分", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
    FilterFlow {
        FilterChoice("不限评分", !query.rated && !query.unrated) { change(LibraryUiEvent.Rating(null)) }
        FilterChoice("待鉴定", query.unrated) { change(LibraryUiEvent.Rating(false)) }
        FilterChoice("有评分", query.rated) { change(LibraryUiEvent.Rating(true)) }
    }
    Text("排序", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
    FilterFlow {
        for (sort in LibrarySort.entries) FilterChoice(sort.label, query.sort == sort) { change(LibraryUiEvent.Sort(sort)) }
    }
    val missing = query.missingCollection(collections)
    if (collections.isNotEmpty() || missing) {
        var expanded by rememberSaveable { mutableStateOf(false) }
        if (missing) Text("清单已失效，请重新选择。", color = jhsPalette.danger, style = MaterialTheme.typography.bodySmall)
        Group {
            SettingRow("清单", value = query.collection?.let { collections[it] ?: "已失效" } ?: "所有清单",
                onClick = if (missing) null else ({ expanded = !expanded }), icon = Glyph.LIST)
            if (expanded || missing) {
                SettingRow("所有清单", checked = query.collection == null, onClick = {
                    change(LibraryUiEvent.Collection(null))
                    expanded = false
                })
                for ((id, name) in collections) {
                    SettingRow(name, checked = query.collection == id, onClick = {
                        change(LibraryUiEvent.Collection(id))
                        expanded = false
                    })
                }
            }
        }
    }
}

internal fun LibraryQuery.summary(collections: Map<String, String>) = buildList {
    if (text.isNotBlank()) add("关键词「" + text + "」")
    for (status in Status.entries) {
        if (flags and status.bit != 0) add(status.label)
        if (excludedFlags and status.bit != 0) add("排除" + status.label)
    }
    collection?.let { add("清单「" + (collections[it] ?: "已失效") + "」") }
    if (rated) add("有评分")
    if (unrated) add("待鉴定")
    add("按" + sort.label + "排序")
}.joinToString(" · ")

@Composable
private fun ShelfSheet(state: LibraryUiState, draft: ShelfDraft, event: (ShelfEvent) -> Unit) {
    val view = draft.editor
    val close = { event(ShelfEvent.Back) }
    key(view?.id) {
        GlassSheet(close) {
            if (view == null) {
                SectionTitle("管理分类")
                Text("点按常用视图可编辑。置顶的分类排在「全部」之后。", color = jhsPalette.secondary,
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = JhsSpace.xs))
                Group {
                    for ((index, tab) in draft.tabs.withIndex()) key(tab.id) {
                        if (tab == Shelf.ALL) SettingRow(tab.label, value = "固定首位")
                        else {
                            val detail = if (tab is SmartView) {
                                if (tab.query.missingCollection(state.collections)) "清单失效，点按修复" else "常用视图"
                            } else null
                            SettingRow(tab.label, detail = detail,
                                onClick = if (tab is SmartView) ({ event(ShelfEvent.Edit(tab.id)) }) else null) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    TextAction("置顶", { event(ShelfEvent.Move(tab.id, 1)) },
                                        Modifier.semantics { contentDescription = "置顶" + tab.label }, enabled = index > 1)
                                    IconAction(Glyph.UP, "上移" + tab.label, { event(ShelfEvent.Move(tab.id, index - 1)) },
                                        enabled = index > 1)
                                    IconAction(Glyph.DOWN, "下移" + tab.label, { event(ShelfEvent.Move(tab.id, index + 1)) },
                                        enabled = index < draft.tabs.lastIndex)
                                }
                            }
                        }
                    }
                }
            } else {
                val existing = draft.tabs.any { it.id == view.id }
                SectionTitle(if (existing) "编辑常用视图" else "存为常用视图")
                Text("只在本机保存筛选条件，匹配的作品随片库更新。", color = jhsPalette.secondary,
                    style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = JhsSpace.xs))
                SearchField(view.label, { event(ShelfEvent.Name(it)) }, "视图名称", Modifier.testTag("library-view-name"))
                if (view.label.isNotEmpty()) view.nameError(draft.tabs)?.let {
                    Text(it, color = jhsPalette.danger, style = MaterialTheme.typography.bodySmall)
                }
                Spacer(Modifier.height(JhsSpace.sm))
                if (!existing && !view.query.missingCollection(state.collections)) {
                    Text(view.query.summary(state.collections), color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium)
                } else {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("关键词", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        if (existing) TextAction("使用当前筛选", { event(ShelfEvent.UseCurrent) })
                    }
                    SearchField(view.query.text, { event(ShelfEvent.Filter(LibraryUiEvent.Search(it))) }, "不限关键词",
                        Modifier.testTag("library-view-keyword"))
                    Spacer(Modifier.height(JhsSpace.sm))
                    LibraryFilters(view.query, state.collections) { event(ShelfEvent.Filter(it)) }
                    if (existing && !draft.direct) TextAction("删除视图", { event(ShelfEvent.Delete) }, color = jhsPalette.danger)
                }
            }
            draft.error?.let { Text(it, color = jhsPalette.danger, style = MaterialTheme.typography.bodySmall) }
            Row(Modifier.fillMaxWidth().padding(top = JhsSpace.xs), horizontalArrangement = Arrangement.SpaceBetween) {
                TextAction("取消", close, enabled = !draft.saving)
                val valid = if (view == null) draft.tabs != draft.original.tabs
                    else view.nameError(draft.tabs) == null && !view.query.missingCollection(state.collections)
                val label = when {
                    draft.saving -> "保存中…"
                    view == null -> "保存分类"
                    draft.direct -> "保存视图"
                    else -> "完成编辑"
                }
                PrimaryActionButton(label, { event(ShelfEvent.Save) }, enabled = valid && !draft.saving)
            }
        }
    }
}

private fun Modifier.shelfFade(rail: LazyListState) = graphicsLayer {
    compositingStrategy = CompositingStrategy.Offscreen
}.drawWithCache {
    val width = 22.dp.toPx().coerceAtMost(size.width / 2)
    val left = Brush.horizontalGradient(listOf(Color.Transparent, Color.Black), endX = width)
    val right = Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = size.width - width)
    val rtl = layoutDirection == LayoutDirection.Rtl
    onDrawWithContent {
        drawContent()
        if (rail.canScrollBackward) drawRect(if (rtl) right else left, blendMode = BlendMode.DstIn)
        if (rail.canScrollForward) drawRect(if (rtl) left else right, blendMode = BlendMode.DstIn)
    }
}

@Composable
private fun SmartShelves(state: LibraryUiState, rail: LazyListState, choose: (LibraryTab) -> Unit) {
    val colors = jhsPalette
    val selected = state.selectedTab
    val tabs = state.shelves.tabs
    val highlight = colors.tint.copy(alpha = if (colors.dark) .19f else .12f)
    LaunchedEffect(selected, tabs) {
        val index = tabs.indexOf(selected)
        if (index < 0) return@LaunchedEffect
        val layout = rail.layoutInfo
        val item = layout.visibleItemsInfo.firstOrNull { it.index == index }
        if (item == null || item.offset < layout.viewportStartOffset || item.offset + item.size > layout.viewportEndOffset) {
            rail.animateScrollToItem(index)
        }
    }
    LazyRow(Modifier.fillMaxSize().padding(horizontal = 4.dp).shelfFade(rail).selectableGroup().testTag("library-shelves"), state = rail,
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        items(tabs, key = { it.id }) { shelf ->
            val active = selected == shelf
            val fill by animateColorAsState(if (active) highlight else Color.Transparent, label = "shelf-fill")
            val ink by animateColorAsState(if (active) lerp(colors.accent, colors.text, .28f) else colors.text, label = "shelf-ink")
            val count = when {
                shelf == Shelf.ALL && state.query.text.isBlank() -> state.total?.toString()
                active -> state.result.countLabel
                else -> null
            }
            Box(Modifier.height(48.dp).clip(CircleShape)
                .selectable(active, role = Role.RadioButton) { if (!active) choose(shelf) },
                contentAlignment = Alignment.Center) {
                Row(Modifier.height(40.dp).background(fill, CircleShape).padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    if (shelf is SmartView && shelf.query.missingCollection(state.collections)) {
                        JhsIcon(Glyph.ERROR, Modifier.size(15.dp), colors.danger, description = "清单已失效")
                    }
                    Text(shelf.label, Modifier.widthIn(max = 164.dp), color = ink, style = MaterialTheme.typography.titleSmall,
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (count != null) Text("($count)", color = ink, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                }
            }
        }
    }
}

@Composable
private fun ShortcutDivider() {
    Box(Modifier.size(.5.dp, 16.dp).background(jhsPalette.hairline))
}

@Composable
private fun RowScope.LibraryShortcut(label: String, icon: Glyph, action: () -> Unit, count: Int? = null) {
    Row(Modifier.weight(1f).heightIn(min = 40.dp).clickable(role = Role.Button, onClick = action)
        .semantics { if (count != null) stateDescription = count.toString() }
        .padding(horizontal = 2.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs, Alignment.CenterHorizontally)) {
        JhsIcon(icon, Modifier.size(16.dp), jhsPalette.tint)
        Text(label, color = jhsPalette.text, style = MaterialTheme.typography.labelMedium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// WorkWall prepends one full-width header. Prefetch exactly one more row below the viewport.
internal fun libraryWindow(rows: List<Work>, first: Int, last: Int, columns: Int): List<Work> {
    val start = (first - 1).coerceAtLeast(0)
    val end = minOf(last + columns, rows.size)
    return if (last < 0 || start >= end) emptyList() else rows.subList(start, end)
}

@Composable
fun LibraryWorks(
    state: LibraryUiState, event: (LibraryUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    open: (Work) -> Unit, more: (Work) -> Unit, header: @Composable () -> Unit, empty: @Composable () -> Unit,
) {
    val results = state.result
    key(state.query.copy(limit = PAGE_SIZE)) {
        val grid = rememberLazyGridState()
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        val rows by rememberUpdatedState(results.works)
        val dispatch by rememberUpdatedState(event)
        LaunchedEffect(grid, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                try {
                    snapshotFlow {
                        val layout = grid.layoutInfo
                        val items = layout.visibleItemsInfo
                        libraryWindow(rows, items.firstOrNull()?.index ?: 0, items.lastOrNull()?.index ?: -1, layout.maxSpan)
                    }.collect { dispatch(LibraryUiEvent.Viewport(it)) }
                } finally {
                    dispatch(LibraryUiEvent.Viewport(emptyList()))
                }
            }
        }
        val refresh = { event(LibraryUiEvent.Refresh) }
        RefreshableList(state.refreshing, refresh, Modifier.fillMaxSize(), padding.calculateTopPadding()) {
            WorkWall(results.works, state.compact, selected, padding, Modifier.testTag("library-results"),
                state = grid, cardOverrides = results.cards, loading = results.loading, top = {
                    Column {
                        header()
                        val error = results.error
                        when {
                            error != null -> StatePlaceholder(Glyph.ERROR, "片库读取失败", description = error,
                                primary = PlaceholderAction("重试", refresh))
                            results.works.isEmpty() && !results.loading -> empty()
                        }
                    }
                }, end = {
                    if (results.hasMore) TextAction("显示更多", { event(LibraryUiEvent.More) }, Modifier.fillMaxWidth())
                }, open = open, more = more)
        }
    }
}
