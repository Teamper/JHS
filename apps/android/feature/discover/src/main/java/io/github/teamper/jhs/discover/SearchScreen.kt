package io.github.teamper.jhs.discover

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first

@Composable
fun SearchScreen(
    state: SearchUiState, event: (SearchUiEvent) -> Unit, padding: PaddingValues,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, showActor: (Actor) -> Unit, login: (String) -> Unit,
    showCollection: (String) -> Unit,
) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    LaunchedEffect(Unit) {
        if (!state.submitted) {
            focus.requestFocus()
            keyboard?.show()
        }
    }
    fun finishEditing() {
        focusManager.clearFocus()
        keyboard?.hide()
    }
    val submit = {
        finishEditing()
        event(SearchUiEvent.Submit)
    }
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
        .padding(top = padding.calculateTopPadding()).imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.sm), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            SearchField(state.input.text, { event(SearchUiEvent.Input(it)) }, "番号、标题、演员或清单",
                Modifier.weight(1f).focusRequester(focus).testTag("catalog-search"), search = true, onSearch = submit)
            FilterChoice("精确", state.input.exact) { event(SearchUiEvent.ToggleExact) }
            TextAction("搜索", submit, enabled = state.input.text.isNotBlank())
        }
        val content = PaddingValues(JhsSpace.sm, JhsSpace.xs, JhsSpace.sm, padding.calculateBottomPadding())
        if (!state.submitted && state.input.text.isNotBlank()) {
            val matches = state.matches
            key(state.input.text) {
                LazyColumn(Modifier.fillMaxSize().testTag("local-suggestions"), contentPadding = content) {
                    if (matches.collections.isNotEmpty()) item { SectionTitle("自建清单") }
                    items(matches.collections, key = { "collection:" + it.id }) { list ->
                        SettingRow(list.name, icon = Glyph.LIST, detail = list.id.takeIf { list.sameName }, onClick = {
                            finishEditing()
                            showCollection(list.id)
                        })
                    }
                    if (matches.actors.isNotEmpty()) item { SectionTitle("已关注演员") }
                    items(matches.actors, key = { "followed:" + it.key }) { actor ->
                        SettingRow(actor.name, icon = Glyph.PERSON, detail = "${actor.source.label} · ${actor.id}", onClick = {
                            finishEditing()
                            showActor(actor)
                        })
                    }
                    if (matches.collections.isEmpty() && matches.actors.isEmpty()) item {
                        StatePlaceholder(Glyph.SEARCH, "没有匹配的清单或关注演员",
                            description = "点「搜索」查找片库和在线目录。")
                    }
                }
            }
        } else if (!state.submitted) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = content) {
                if (state.history.isEmpty() && state.recent.isEmpty()) item {
                    StatePlaceholder(Glyph.SEARCH, "搜索片库和在线目录",
                        description = "输入时会查找本机清单和关注演员。点「搜索」查找作品和演员。")
                }
                if (state.history.isNotEmpty()) item {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        SectionTitle("最近搜索")
                        TextAction("清空", { event(SearchUiEvent.ClearHistory) })
                    }
                }
                items(state.history, key = { "query:" + it }) { item ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f).heightIn(min = 48.dp).clickable(role = Role.Button) {
                            finishEditing()
                            event(SearchUiEvent.HistoryItem(item))
                        }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                            JhsIcon(Glyph.HISTORY, Modifier.size(17.dp))
                            Text(item, color = jhsPalette.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        GlyphButton(Glyph.CLOSE, "移除 $item", { event(SearchUiEvent.Forget(item)) })
                    }
                }
                if (state.recent.isNotEmpty()) item { SectionTitle("继续浏览") }
                items(state.recent.distinctBy(Work::key), key = Work::key) { item ->
                    WorkCard(item, true, item.key in selected, { open(item) }, { more(item) },
                        Modifier.padding(vertical = JhsSpace.xs))
                }
            }
        } else key(state.results.query) {
            val results = state.results
            val local = results.local
            val online = results.online
            val actors = results.actors
            val grid = rememberLazyGridState()
            val preview = results.preview
            val works = results.displayed
            val compact = state.preferences.compact
            if (state.preferences.autoPage && works.isNotEmpty() && !preview && !online.loading && online.issue == null && online.nextPage != null) {
                LaunchedEffect(grid, online.nextPage) {
                    snapshotFlow { grid.layoutInfo.visibleItemsInfo.any { it.key == "online-footer" } }.first { it }
                    event(SearchUiEvent.NextPage)
                }
            }
            RefreshableList(online.refreshing || actors.refreshing, { event(SearchUiEvent.Refresh) }, Modifier.fillMaxSize(), 0.dp) {
                WorkWall(emptyList(), compact, selected, content, Modifier.testTag("search-results"), state = grid,
                    open = open, more = more, extraItems = {
                        item("local", span = { GridItemSpan(maxLineSpan) }) { SearchHeading("本地片库", local) }
                        itemsIndexed(local.works, key = { i, work -> "local:$i:" + work.key }) { _, item ->
                            WorkCard(item, compact, item.key in selected, { open(item) }, { more(item) })
                        }
                        if (local.nextPage != null) item("local-next", span = { GridItemSpan(maxLineSpan) }) {
                            TextAction("更多片库作品", { event(SearchUiEvent.MoreLocal) }, Modifier.fillMaxWidth())
                        }
                        item("online", span = { GridItemSpan(maxLineSpan) }) { SearchHeading("在线作品", online) }
                        if (online.loading && works.isEmpty() && !online.refreshing) {
                            items(2, key = { "search-placeholder-$it" }) { WorkCardSkeleton(compact) }
                        }
                        items(works, key = { "online:" + it.key }) { item ->
                            WorkCard(item, compact, item.key in selected, { open(item) }, { more(item) })
                        }
                        item("online-footer", span = { GridItemSpan(maxLineSpan) }) {
                            if (preview) TextAction("展开在线作品", { event(SearchUiEvent.ExpandOnline) }, Modifier.fillMaxWidth())
                            else SearchFooter(online, login, { event(SearchUiEvent.Retry) }, { event(SearchUiEvent.NextPage) })
                        }
                        if (results.query?.number == null) {
                            item("actors", span = { GridItemSpan(maxLineSpan) }) { SearchHeading("演员", actors) }
                            if (actors.loading && actors.actors.isEmpty() && !actors.refreshing) {
                                item("actor-placeholder", span = { GridItemSpan(maxLineSpan) }) { ListRowSkeleton() }
                            }
                            items(actors.actors, key = { "actor:" + it.key }, span = { GridItemSpan(maxLineSpan) }) { actor ->
                                ActorCard(actor, { showActor(actor) })
                            }
                            item("actor-footer", span = { GridItemSpan(maxLineSpan) }) {
                                SearchFooter(actors, login, { event(SearchUiEvent.RetryActors) }, { event(SearchUiEvent.MoreActors) })
                            }
                        }
                    })
            }
        }
    }
}

@Composable
private fun SearchHeading(label: String, feed: CatalogFeed) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
        Text(label, style = MaterialTheme.typography.titleMedium, color = jhsPalette.text)
        if (feed.works.isEmpty() && feed.actors.isEmpty()) {
            Text(when {
                feed.loading -> "搜索中…"
                feed.issue != null -> feed.issue.message
                else -> "暂无匹配"
            }, style = MaterialTheme.typography.labelSmall, color = jhsPalette.secondary)
        }
    }
}

@Composable
private fun SearchFooter(feed: CatalogFeed, login: (String) -> Unit, retry: () -> Unit, next: () -> Unit) {
    when {
        feed.issue != null -> Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            feed.issue.loginSite?.let { TextAction("打开登录", { login(it) }) }
            TextAction("重试", retry)
        }
        feed.loading -> if (!feed.refreshing && (feed.works.isNotEmpty() || feed.actors.isNotEmpty())) LoadingProgress()
        feed.nextPage != null -> TextAction("加载下一页", next, Modifier.fillMaxWidth())
    }
}
