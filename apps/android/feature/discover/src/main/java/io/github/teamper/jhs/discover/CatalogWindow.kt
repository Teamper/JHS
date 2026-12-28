package io.github.teamper.jhs.discover

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.CatalogPage
import io.github.teamper.jhs.model.Work

internal val Actor.gridKey get() = "actor:$key"

/** Only parked channels are bounded. Keep the source page of each raw card so a cut
 * through a page can be filled in again, including when that page is page one. */
internal class CatalogWindow(private val capacity: Int) {
    private data class Row(val page: Int, val work: Work? = null, val actor: Actor? = null) {
        val key get() = work?.key ?: checkNotNull(actor).gridKey
    }

    private var rows = emptyList<Row>()
    private var nextPage: Int? = null
    var previousPage: Int? = null
        private set

    fun clear() {
        rows = emptyList()
        previousPage = null
        nextPage = null
    }

    fun add(page: Int, chunk: CatalogPage): CatalogPage {
        val earlier = page == previousPage
        val incoming = chunk.actors.map { Row(page, actor = it) } + chunk.works.map { Row(page, work = it) }
        rows = (if (earlier) incoming + rows else rows + incoming).distinctBy(Row::key)
        // The catalog parser accepts only consecutive page links. One large page can
        // straddle both ends of a parked window, in which case both cursors advance.
        if (earlier) previousPage = (page - 1).takeIf { it > 0 }
        if (!earlier || page == nextPage) nextPage = chunk.nextPage?.takeIf { it > page }
        return snapshot()
    }

    fun park(key: String?): CatalogPage {
        if (rows.size > capacity) {
            val anchor = rows.indexOfFirst { it.key == key }.takeIf { it >= 0 } ?: rows.lastIndex
            val start = (anchor - capacity / 2).coerceIn(0, rows.size - capacity)
            val end = start + capacity
            if (start > 0) previousPage = rows[start - 1].page
            if (end < rows.size) nextPage = rows[end].page
            // A subList alone would keep every discarded card alive.
            rows = rows.subList(start, end).toList()
        }
        return snapshot()
    }

    private fun snapshot() = CatalogPage(
        works = rows.mapNotNull(Row::work), actors = rows.mapNotNull(Row::actor), nextPage = nextPage,
    )
}
