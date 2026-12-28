package io.github.teamper.jhs.discover

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Work

// The first card may itself become hidden. Prefer a nearby visible card in that case.
internal data class CatalogPosition(val keys: List<String>, val offset: Int) {
    fun resolve(works: List<Work>, actors: List<Actor>, previous: Boolean): Pair<Int, Int>? {
        val header = if (previous) 1 else 0
        for (key in keys) {
            if (key == "header" && previous) return 0 to offset
            val index = if (key.startsWith("actor:")) actors.indexOfFirst { it.gridKey == key }
                else works.indexOfFirst { it.key == key }.let { if (it < 0) -1 else it + actors.size }
            if (index >= 0) return header + index to offset
        }
        return null
    }
}

internal fun LazyGridState.position(): CatalogPosition {
    val first = firstVisibleItemIndex
    val keys = layoutInfo.visibleItemsInfo.asSequence().filter { it.index >= first }
        .mapNotNull { it.key as? String }.filter { it == "header" || ':' in it }.take(4).toList()
    return CatalogPosition(keys, firstVisibleItemScrollOffset)
}

@Composable
internal fun rememberCatalogGrid(works: List<Work>, feed: CatalogFeed, hasHeader: Boolean): LazyGridState {
    fun CatalogPosition.resolve() = resolve(works, feed.actors, hasHeader)
    // A session reset can start with the same query. Don't carry the old grid
    // through the new initial load, even if the first page contains the same keys.
    val grid = rememberSaveable(feed.initialLoad, saver = listSaver<LazyGridState, Any>(
        save = { state -> state.position().let { listOf(it.offset) + it.keys } },
        restore = { saved ->
            val target = CatalogPosition(saved.drop(1).filterIsInstance<String>(), saved.first() as Int).resolve()
            if (target == null) LazyGridState() else LazyGridState(target.first, target.second)
        },
    )) { LazyGridState() }
    val stored = remember(grid) { booleanArrayOf(false) }
    // Compose's nearby key lookup can miss a large displacement (e.g. clearing a filter).
    // Read the previous layout before the new list is measured, without observing every scroll.
    SideEffect {
        val position = grid.position()
        val index = grid.firstVisibleItemIndex
        val row = index - if (hasHeader) 1 else 0
        val key = if (row < 0) "header" else feed.actors.getOrNull(row)?.gridKey
            ?: works.getOrNull(row - feed.actors.size)?.key
        val first = position.keys.firstOrNull()
        val confirmed = stored[0] && !feed.cached
        stored[0] = feed.cached
        if (first != null && first != key) {
            // A filter summary can enter or leave the first row. Keep the top of
            // the wall visible there, and preserve the actual work farther down.
            // The same goes for a stored page being replaced: an untouched wall shows the newest cards.
            if (index == 0 && position.offset == 0 && key != null && (confirmed || first == "header" || key == "header")) {
                grid.requestScrollToItem(0)
            } else position.resolve()?.let { (target, offset) -> grid.requestScrollToItem(target, offset) }
        }
    }
    return grid
}
