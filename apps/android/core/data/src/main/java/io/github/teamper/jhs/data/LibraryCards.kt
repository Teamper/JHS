package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.sharedNumber
import io.github.teamper.jhs.session.SessionBoundary

/** Only a native detail link whose path agrees with the ID may replace a placeholder. */
internal fun Work.libraryUrl(): String? = CatalogParser.detailUrl(this)
    ?.takeIf { source.online && it.encodedPath.trimEnd('/').substringAfterLast('/') == id }
    ?.newBuilder()?.query(null)?.fragment(null)?.build()?.toString()

internal fun Work.matchesLibrary(query: CatalogQuery) =
    eligible && source == query.source && number?.let(::sharedNumber) == query.text

internal fun Work.libraryCovers() = (listOfNotNull(cover) + coverAlternates).distinct()
    .filter { SessionBoundary.https(it)?.let(SessionBoundary::mediaAllowed) == true }

internal fun Work.completeCard() = realTitle() != null && libraryCovers().isNotEmpty()

/** Never propagate local fields, resources or unverified links through the enrichment pipeline. */
internal fun Work.libraryCard(): Work {
    val url = libraryUrl()
    val number = requireNotNull(number)
    val covers = libraryCovers()
    return Work(if (url == null) number else id, source, number, realTitle() ?: number, url,
        covers.firstOrNull(), releaseDate?.takeIf(String::isNotBlank), coverAlternates = covers.drop(1))
}

/** Keep usable cached fields, taking navigation only from the newly matched card. */
internal fun Work.supplement(cached: Work?): Work =
    cached?.fillCard(this)?.copy(id = id, url = url) ?: this

private fun Work.fillCard(other: Work): Work {
    val covers = (libraryCovers() + other.libraryCovers()).distinct()
    return copy(title = realTitle() ?: other.realTitle() ?: title, cover = covers.firstOrNull(),
        coverAlternates = covers.drop(1), releaseDate = releaseDate ?: other.releaseDate)
}

internal fun List<Work>.bestLibraryCard(query: CatalogQuery, preferredId: String?): Work? {
    val quality = compareByDescending<Work> { it.id == preferredId && it.url != null }
        .thenByDescending { it.cover != null }.thenByDescending { it.realTitle() != null }
    val ranked = filter { it.matchesLibrary(query) }.map { it.libraryCard() }
        .sortedWith(quality.thenBy { it.id }.thenBy { it.url }.thenBy { it.cover }.thenBy { it.title })
    val best = ranked.firstOrNull() ?: return null
    val tied = ranked.any { it.id != best.id && quality.compare(best, it) == 0 }
    // An equally good edition can supply artwork, but cannot choose a navigation target.
    val card = if (tied) best.copy(id = query.text, url = null) else best
    return ranked.drop(1).fold(card) { current, next -> if (current.completeCard()) current else current.fillCard(next) }
}
