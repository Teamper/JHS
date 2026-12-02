package io.github.teamper.jhs.library

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collect
import top.yukonga.miuix.kmp.basic.Text

@Composable
fun LibraryPage(
    padding: PaddingValues, compact: Boolean, collections: Map<String, String>,
    selected: Set<String>, observe: (LibraryQuery) -> Flow<List<Work>>,
    open: (Work) -> Unit, more: (Work) -> Unit, history: () -> Unit, manageCollections: () -> Unit, onVisible: (List<Work>) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var mask by rememberSaveable { mutableIntStateOf(0) }
    var collection by rememberSaveable { mutableStateOf<String?>(null) }
    var rated by rememberSaveable { mutableStateOf<String?>(null) }
    var sort by rememberSaveable { mutableStateOf(LibrarySort.RECENT) }
    var limit by rememberSaveable { mutableIntStateOf(60) }
    var filters by rememberSaveable { mutableStateOf(false) }
    var work by remember { mutableStateOf(emptyList<Work>()) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(query, mask, collection, rated, sort, limit) {
        delay(120)
        try {
            observe(LibraryQuery(query, mask, collection, rated == "待鉴定", rated == "有评分", sort, limit)).collect {
                work = it
                error = null
            }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { error = "片库读取失败。" }
    }
    SideEffect { onVisible(work) }
    CatalogScaffold(padding, header = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(query, { query = it; limit = 60 }, "番号、标题、演员或备注", Modifier.weight(1f), search = true)
            Pill("筛选", { filters = true }, active = mask != 0 || collection != null || rated != null,
                icon = Glyph.FILTER)
        }
        FilterFlow {
            for (item in Status.entries) Pill(item.label, { mask = mask xor item.bit; limit = 60 },
                mask and item.bit != 0, icon = item.glyph())
            Pill("记录", history, icon = Glyph.HISTORY)
            Pill("清单", manageCollections, icon = Glyph.LIST)
        }
    }) { listPadding ->
        key(query, mask, collection, rated, sort) {
            WorkWall(work, compact, selected, listPadding, top = {
                if (work.isEmpty()) Text(error ?: "片库暂无匹配作品", Modifier.padding(12.dp), color = jhsPalette.secondary)
            }, end = {
                if (work.size >= limit && limit < 1000) Pill("显示更多", { limit = (limit + 60).coerceAtMost(1000) }, compact = true)
            }, open = open, more = more)
        }
    }
    if (filters) GlassSheet({ filters = false }) {
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            SectionTitle("片库筛选")
            FilterFlow {
                Pill("全部", { rated = null; limit = 60 }, rated == null)
                for (item in listOf("待鉴定", "有评分")) Pill(item, { rated = item; limit = 60 }, rated == item)
            }
            FilterFlow {
                Pill("所有清单", { collection = null; limit = 60 }, collection == null)
                for ((id, name) in collections) Pill(name, { collection = id; limit = 60 }, collection == id)
            }
            FilterFlow {
                for (option in LibrarySort.entries) Pill(option.label, { sort = option; limit = 60 }, sort == option)
            }
            Pill("完成", { filters = false }, active = true)
        }
    }
}
