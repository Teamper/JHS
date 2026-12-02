package io.github.teamper.jhs.library

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

@Composable
fun LibraryScreen(
    state: LibraryUiState, event: (LibraryUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    open: (Work) -> Unit, more: (Work) -> Unit, history: () -> Unit, manageCollections: () -> Unit, discover: () -> Unit,
) {
    val query = state.query
    val results = state.result
    val rated = when {
        query.rated -> true
        query.unrated -> false
        else -> null
    }
    val active = query.flags.countOneBits() + listOf(query.collection != null, rated != null, query.sort != LibrarySort.RECENT).count { it }
    var filters by rememberSaveable { mutableStateOf(false) }
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(query.text, { event(LibraryUiEvent.Search(it)) }, "番号、标题、演员或备注", Modifier.weight(1f), search = true)
            FilterButton(active, { filters = true })
        }
        ChipRail {
            Pill("全部", { event(LibraryUiEvent.Reset) }, active == 0, compact = true)
            for (status in Status.entries) Pill(status.label, { event(LibraryUiEvent.ToggleStatus(status.bit)) },
                query.flags and status.bit != 0, compact = true, icon = status.glyph())
            Pill("记录", history, compact = true, icon = Glyph.HISTORY)
            Pill("清单", manageCollections, compact = true, icon = Glyph.LIST)
        }
    }) { content ->
        key(query.copy(limit = 60)) {
            val refresh = { event(LibraryUiEvent.Refresh) }
            RefreshableList(state.refreshing, refresh, Modifier.fillMaxSize(), content.calculateTopPadding()) {
                WorkWall(results.works, state.compact, selected, content, loading = results.loading, top = {
                    val error = results.error
                    when {
                        error != null -> StatePlaceholder(Glyph.ERROR, "片库读取失败", description = error,
                            primary = PlaceholderAction("重试", refresh))
                        results.works.isEmpty() && !results.loading -> {
                            val hasCriteria = query.text.isNotBlank() || active > 0
                            StatePlaceholder(Glyph.EMPTY, "片库暂无匹配作品",
                                description = if (hasCriteria) "可尝试清除搜索和筛选条件。" else "收藏或鉴定过的作品会出现在片库。",
                                primary = if (hasCriteria) PlaceholderAction("清除条件") {
                                    event(LibraryUiEvent.Search(""))
                                    event(LibraryUiEvent.Reset)
                                } else PlaceholderAction("去发现", discover))
                        }
                    }
                }, end = {
                    if (results.works.size >= query.limit && query.limit < 1_000) Pill("显示更多", { event(LibraryUiEvent.More) }, compact = true)
                }, open = open, more = more)
            }
        }
    }
    if (filters) GlassSheet({ filters = false }) {
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            SectionTitle("片库筛选")
            FilterFlow {
                Pill("全部", { event(LibraryUiEvent.Rating(null)) }, rated == null)
                Pill("待鉴定", { event(LibraryUiEvent.Rating(false)) }, rated == false)
                Pill("有评分", { event(LibraryUiEvent.Rating(true)) }, rated == true)
            }
            FilterFlow {
                Pill("所有清单", { event(LibraryUiEvent.Collection(null)) }, query.collection == null)
                for ((id, name) in state.collections) Pill(name, { event(LibraryUiEvent.Collection(id)) }, query.collection == id)
            }
            FilterFlow {
                for (sort in LibrarySort.entries) Pill(sort.label, { event(LibraryUiEvent.Sort(sort)) }, query.sort == sort)
            }
            ChipRail {
                Pill("重置", { event(LibraryUiEvent.Reset) }, compact = true)
                Pill("完成", { filters = false }, active = true, compact = true)
            }
        }
    }
}
