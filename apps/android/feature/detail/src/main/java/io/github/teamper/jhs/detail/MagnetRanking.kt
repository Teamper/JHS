package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.Magnet
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.CatalogParser

internal fun Work.searchNumber() = number?.takeIf { eligible && it.isNotBlank() && it.length <= 64 && !it.startsWith("JAVDB-", true) }

private val resolution = Regex("""(?i)(?<![a-z0-9])(?:8k|4320p|4k|2160p|uhd|1080[pi]|fhd|720p|hd|480p|(?<![a-z0-9]-)(?:4320|2160|1080|720|480)(?!\s*[KMGT]i?B))(?![a-z0-9])""")
private val watermark = Regex("""(?i)\b(?:[a-z0-9-]+\.)+(?:com|net|org|xyz|cc|me|tv|top)\b""")
private val subtitleTag = Regex("""(?i)-u?c(?![a-z0-9])|(?<![a-z0-9])(?:chinese|ch[st])(?![a-z0-9])|中字|字幕""")
private val noSubtitle = Regex("""(?i)(?:无|無|没有|沒有|不含|不带|不帶)\s*(?:中文|中英)?(?:字幕|中字)|(?<![a-z0-9])(?:no|without)[ ._-]*(?:chinese[ ._-]*)?sub(?:title)?s?(?![a-z0-9])""")

private fun Magnet.hasSubtitle() = !noSubtitle.containsMatchIn(title) &&
    (subtitle || subtitleTag.containsMatchIn(watermark.replace(title, "")))

internal fun Magnet.quality(): Int = resolution.findAll(watermark.replace("$title $metadata", "")).maxOfOrNull {
    when (it.value.lowercase()) {
        "8k", "4320p", "4320" -> 4320
        "4k", "2160p", "2160", "uhd" -> 2160
        "fhd", "1080p", "1080i", "1080" -> 1080
        "hd", "720p", "720" -> 720
        else -> 480
    }
} ?: 0

internal class MagnetResults(native: List<Magnet>, search: MagnetSearchState) {
    // Provider order, not response order, decides ownership and breaks ranking ties.
    private val origins = mutableMapOf<String, MutableSet<String>>()
    private fun record(source: String, rows: List<Magnet>): List<Magnet> {
        for (row in rows) {
            val hash = CatalogParser.magnetHash(row.uri) ?: continue
            origins.getOrPut(hash) { linkedSetOf() }.add(source)
        }
        return rows
    }
    val items = mergeMagnets(record("站内", native), externalMagnetSources.flatMap { record(it, search.results[it].orEmpty()) })
    fun sources(item: Magnet) = origins[CatalogParser.magnetHash(item.uri)]?.joinToString(" · ").orEmpty()
}

private data class Ranked(val item: Magnet, val quality: Int)
private val ranked = compareByDescending<Ranked> { it.quality }.thenByDescending { it.item.subtitle }.thenByDescending { it.item.seeders ?: -1 }

internal fun mergeMagnets(old: List<Magnet>, additions: List<Magnet>): List<Magnet> =
    (old + additions).groupBy { CatalogParser.magnetHash(it.uri) }.filterKeys { it != null }.values.map { entries ->
        // Keep native URI/title ownership for the direct-submit safety check.
        val first = entries.first()
        val metadata = entries.flatMap { it.metadata.split('|', '·') }.map(String::trim)
            .filter(String::isNotBlank).distinct().toMutableList()
        val initial = first.quality()
        val quality = entries.drop(1).fold(initial) { best, entry -> maxOf(best, entry.quality()) }
        if (quality > initial && metadata.none { it.equals("${quality}p", true) }) metadata.add(0, "${quality}p")
        Ranked(first.copy(subtitle = entries.any(Magnet::hasSubtitle), seeders = entries.mapNotNull { it.seeders }.maxOrNull(),
            metadata = metadata.joinToString(" · ")), quality)
    }.sortedWith(ranked).map(Ranked::item)
