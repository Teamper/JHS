package io.github.teamper.jhs.feature.common

import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.eligibleNumber

internal data class MatchingNumbers(val sort: LibrarySort, val ordered: List<String>) {
    val lookup = ordered.toHashSet()
}

/** Keep only the ordered identities for other pages. Full card payloads belong to the loaded page. */
@ConsistentCopyVisibility
data class WorkSelection internal constructor(
    val query: LibraryQuery? = null,
    private val picked: Map<String, Work> = emptyMap(),
    private val matches: MatchingNumbers? = null,
    val allMatching: Boolean = false,
    private val skipped: Set<String> = emptySet(),
) {
    // A temporarily missing row must stay unchecked if it matches again in the same filter.
    val excluded = if (matches == null) emptySet() else skipped.intersect(matches.lookup)
    val values get() = picked.values
    val keys get() = values.mapTo(linkedSetOf(), Work::key)
    val matchingCount get() = matches?.ordered?.size
    val count get() = if (allMatching) checkNotNull(matchingCount) - excluded.size else picked.size
    val active get() = count > 0
    val ready get() = query == null || matches?.sort == query.sort

    fun loadedCount(visible: List<Work>): Int {
        val current = matches?.lookup
        return visible.selectable().keys.count { current == null || it in current }
    }

    fun selectedKeys(visible: List<Work>): Set<String> {
        if (query == null) return keys
        val included = if (allMatching) checkNotNull(matches).lookup else picked.keys
        return visible.filter { it.eligible && it.number in included && it.number !in excluded }
            .mapTo(linkedSetOf(), Work::key)
    }

    internal fun page(next: LibraryQuery?, visible: List<Work>): WorkSelection {
        if (query?.copy(sort = LibrarySort.RECENT) != next?.copy(sort = LibrarySort.RECENT)) {
            return WorkSelection(next)
        }
        if (next != null) return copy(query = next)
        // Online lists may be replaced without changing route (filters, new search, actor, etc.).
        if (!active) return this
        return copy(picked = visible.filter { picked[it.number]?.key == it.key }.selectable())
    }

    internal fun refreshed(numbers: List<String>): WorkSelection {
        val current = MatchingNumbers(checkNotNull(query).sort, numbers)
        val next = copy(matches = current, picked = picked.filterKeys(current.lookup::contains))
        return if (next.active) next else WorkSelection(query)
    }

    internal fun toggle(work: Work): WorkSelection {
        val number = work.number?.takeIf { work.eligible && eligibleNumber(it) } ?: return this
        if (matches != null && number !in matches.lookup) return this
        val next = if (allMatching) copy(skipped = if (number in skipped) skipped - number else skipped + number)
            else copy(picked = if (number in picked) picked - number else picked + (number to work))
        return if (next.active) next else WorkSelection(query)
    }

    internal fun loaded(works: List<Work>): WorkSelection {
        val current = matches?.lookup
        val chosen = works.selectable().filterKeys { current == null || it in current }
        return if (chosen.isEmpty()) WorkSelection(query) else WorkSelection(query, chosen, matches)
    }

    internal fun all(): WorkSelection = if (query == null || !ready || matches?.ordered.isNullOrEmpty()) this
        else WorkSelection(query, matches = matches, allMatching = true)

    // Live results may gain rows during confirmation. They cannot replace a removed or unchecked target.
    internal fun includes(batch: WorkBatch): Boolean = active && ready && when (batch) {
        is WorkBatch.Local -> query == batch.query && batch.numbers.all { number ->
            if (allMatching) number in checkNotNull(matches).lookup && number !in excluded else number in picked
        }
        is WorkBatch.Displayed -> query == null && batch.works.all { picked[it.number]?.key == it.key }
    }

    fun freeze(): WorkBatch {
        check(active && ready)
        return if (query == null) WorkBatch.Displayed(values.toList())
        else WorkBatch.Local(query, checkNotNull(matches).ordered.filter { if (allMatching) it !in excluded else it in picked })
    }

    private fun List<Work>.selectable() = filter { it.eligible && eligibleNumber(it.number) }
        .associateBy { requireNotNull(it.number) }
}

fun LibraryQuery.selectionQuery() = copy(limit = LibraryQuery().limit, offset = 0)
