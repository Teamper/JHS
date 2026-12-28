package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import kotlinx.serialization.json.Json

/** Preserve ambiguous rows instead of silently choosing a winner in a map keyed by number. */
suspend fun LibraryStore.sharedCandidates(numbers: List<String>): Map<String, List<Work>> {
    val keys = numbers.flatMap(::libraryNumberAliases).distinct()
    val rows = keys.chunked(500).flatMap { dao.byNumbers(it) }.groupBy { it.number }
    val ratings = domain("personal_ratings").objectValue()
    return numbers.associateWith { number ->
        libraryNumberAliases(number).flatMap { key ->
            val saved = rows[key].orEmpty()
            val score = ratings[key].objectValue().number("rating")?.toInt()
            if (saved.isEmpty() && score != null)
                listOf(Work(key, sourceOf(null, key), key, key, personalRating = score, ratingOnly = true))
            else saved.map { savedWork(Json.parseToJsonElement(it.value).objectValue(), it.position, it.rating) }
        }
    }
}
