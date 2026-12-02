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
    open: (Work) -> Unit, more: (Work) -> Unit, history: () -> Unit, manageCollections: () -> Unit,
) {
    val query = state.query
    val results = state.result
    val rated = when {
        query.rated -> true
        query.unrated -> false
        else -> null
    }
    var filters by rememberSaveable { mutableStateOf(false) }
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(query.text, { event(LibraryUiEvent.Search(it)) }, "番号、标题、演员或备注", Modifier.weight(1f), search = true)
            Pill("筛选", { filters = true }, active = query.flags != 0 || query.collection != null || rated != null, icon = Glyph.FILTER)
        }
        FilterFlow {
            for (status in Status.entries) Pill(status.label, { event(LibraryUiEvent.ToggleStatus(status.bit)) },
                query.flags and status.bit != 0, icon = status.glyph())
            Pill("记录", history, icon = Glyph.HISTORY)
            Pill("清单", manageCollections, icon = Glyph.LIST)
        }
    }) { content ->
        key(query.copy(limit = 60)) {
            val refresh = { event(LibraryUiEvent.Refresh) }
            RefreshableList(results.loading && results.works.isNotEmpty(), refresh, Modifier.fillMaxSize(), content.calculateTopPadding()) {
                WorkWall(results.works, state.compact, selected, content, loading = results.loading, top = {
                    val error = results.error
                    when {
                        error != null -> StatePlaceholder(Glyph.ERROR, "片库读取失败", description = error,
                            primary = PlaceholderAction("重试", refresh))
                        results.works.isEmpty() && !results.loading -> StatePlaceholder(Glyph.EMPTY, "片库暂无匹配作品")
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
            Pill("完成", { filters = false }, active = true)
        }
    }
}
