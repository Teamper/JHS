package io.github.teamper.jhs.discover

import io.github.teamper.jhs.model.Work
import java.time.LocalDate
import java.time.format.DateTimeParseException

internal enum class DiscoverySort(val label: String) {
    DEFAULT("默认"), VOTES("评价人数"), DATE("时间");

    fun applyTo(works: List<Work>): List<Work> = when (this) {
        DEFAULT -> works
        VOTES -> works.sortedWith(compareBy(nullsLast(reverseOrder<Int>()), Work::votes))
        DATE -> works.map { it to releaseDate(it.releaseDate) }
            .sortedWith(compareBy(nullsLast(reverseOrder<LocalDate>())) { it.second }).map { it.first }
    }

    private fun releaseDate(value: String?): LocalDate? = value?.let {
        try {
            LocalDate.parse(it.trim().replace('/', '-'))
        } catch (_: DateTimeParseException) {
            null
        }
    }
}
