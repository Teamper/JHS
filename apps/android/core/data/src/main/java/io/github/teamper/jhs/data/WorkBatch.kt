package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.eligibleNumber

/** The confirmation and commit use these exact identities, even if the live result grows. */
sealed interface WorkBatch {
    val numbers: List<String>

    data class Local(val query: LibraryQuery, override val numbers: List<String>) : WorkBatch
    data class Displayed(val works: List<Work>) : WorkBatch {
        override val numbers = works.map { requireNotNull(it.number) }
    }
}

sealed interface BatchChange {
    data class Edit(val edit: WorkEdit) : BatchChange {
        init { require(edit is WorkEdit.Flag || edit is WorkEdit.Membership || edit == WorkEdit.Remove) }
    }
    data class Create(val name: String) : BatchChange
}

internal fun WorkBatch.resolve(current: Map<String, Work>): List<Work> {
    require(numbers.isNotEmpty() && numbers.distinct().size == numbers.size)
    return numbers.map { number ->
        checkNotNull(current[number]?.takeIf { it.eligible && eligibleNumber(number) }) {
            "作品已有更新，请先检查最新状态。"
        }
    }
}
