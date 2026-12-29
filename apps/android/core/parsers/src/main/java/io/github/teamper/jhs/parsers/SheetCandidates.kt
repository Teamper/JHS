package io.github.teamper.jhs.parsers

import java.text.Normalizer
import okhttp3.HttpUrl
import org.jsoup.Jsoup
import org.jsoup.nodes.Document

internal fun HttpUrl.belongsTo(domain: String) = host == domain || host.endsWith(".$domain")
internal fun HttpUrl.pathText() = pathSegments.joinToString("/")

internal fun sheetDocument(html: String, base: HttpUrl): Document {
    val doc = Jsoup.parse(html, base.toString())
    check(doc.selectFirst("#challenge-form, #cf-challenge-running") == null &&
        !Regex("Just a moment|cf-chl-|Checking your browser", RegexOption.IGNORE_CASE).containsMatchIn(doc.title()))
    return doc
}

internal data class SheetArticle(val url: HttpUrl, val exact: Boolean, val coverMatch: Boolean)

internal object SheetCandidates {
    private val code = Regex("""(?<![A-Z0-9])(?:FC2[-_\s]*(?:PPV[-_\s]*)?\d+|1PONDO[-_\s]+\d{6}[-_\s]+\d{3,}|T28[-_\s]+\d{2,}|(?:[A-Z]{2,10}|\d{1,3}[A-Z]{2,8})[-_\s]*\d{2,}|\d{6}[-_\s]+\d{2,})(?![A-Z0-9])""")
    private val chapter = Regex("""(?:CASE|PART|VOL(?:UME)?|CHAPTER|DISC|CD|EPISODE|SEASON) *\d{1,3}""")
    private val quality = Regex("""(?:HD|FHD|ENCODE|HEVC)\d+|[HX]26[45]""")
    private val date = Regex("""(?:CASE-\d{1,3}\s+)?\b\d{1,2}/\d{1,2}/\d{4}\b""")
    private val prefix = Regex("""^(?:\d+-)?(?:\[(?:ENGSUB|FHD(?:/?SD)?|SD|[48]K)]|(?:ENGSUB|FHD(?:/?SD)?|SD|[48]K)[-_ ]+)(?=[A-Z]{2,10}[-_]?\d)""")
    private val thumbnail = Regex("""(?:h_\d+|\d+)?([a-z]{2,10})(\d{3,7})(?:pl|ps|jp-\d+).*\.jpg""", RegexOption.IGNORE_CASE)
    private val dimensions = Regex("""(?:COVER|THUMB|VARIANT|WIDTH|HEIGHT)\d+""")
    private val dmm = Regex("""(digital/video|mono/movie/adult)/([a-z0-9_]+)/\2(?:pl|ps)\.jpg""", RegexOption.IGNORE_CASE)
    private val cid = Regex("""(?:H_\d{1,4}|\d{1,3})?([A-Z]{2,10})(\d{2,5})""")
    private val mgs = Regex("""images/(?:[a-z0-9_-]+/)*(\d{1,3}[a-z]{2,8})/(\d{2,})/pake-\d{2}(?:_sp)?-\1-\2\.jpg""", RegexOption.IGNORE_CASE)

    private fun normalize(raw: String) = Normalizer.normalize(raw, Normalizer.Form.NFKC)
        .uppercase().replace(Regex("[‐‑‒–—―﹘﹣－]"), "-")

    fun key(raw: String) = normalize(raw).replace(Regex("[-_\\s]"), "")
        .replace(Regex("^FC2PPV"), "FC2").replace(Regex("^200GANA"), "GANA")

    fun codes(raw: String): List<String> {
        val text = normalize(raw).replace(date, " ").replace(prefix, "")
        return code.findAll(text).mapIndexedNotNull { index, match ->
            if (index > 0 && chapter.matches(match.value)) null
            else key(match.value).takeUnless(quality::matches)
        }.toList()
    }

    // Only the complete, repeated product path authorizes dropping a maker prefix or DMM padding.
    private fun coverMatches(url: HttpUrl, target: String): Boolean? {
        val path = url.pathText()
        val cover = dmm.matchEntire(path)
        if (cover != null || url.host == "pics.dmm.co.jp") {
            if (cover == null || url.host != "pics.dmm.co.jp") return false
            val product = cover.groupValues[2].uppercase()
            if (product == target) return true
            val parts = cid.matchEntire(product) ?: return false
            val (series, serial) = parts.destructured
            if (cover.groupValues[1].equals("digital/video", true) && serial.length != 5) return false
            return target.startsWith(series) && target.removePrefix(series).toIntOrNull() == serial.toInt()
        }
        val product = mgs.matchEntire(path)
        if (product != null || url.host == "image.mgstage.com") {
            if (product == null || url.host != "image.mgstage.com") return false
            val (series, serial) = product.destructured
            return key(series + serial) == target
        }
        // Local thumbnails can contradict a card, but cannot by themselves confirm an opaque sheet.
        thumbnail.matchEntire(url.pathSegments.last())?.let {
            val (series, serial) = it.destructured
            if (!target.startsWith(series.uppercase()) || target.drop(series.length).toIntOrNull() != serial.toInt()) return false
        }
        return null
    }

    fun articles(html: String, base: HttpUrl, number: String): List<SheetArticle> {
        val source = SheetSource.entries.firstOrNull { base.belongsTo(it.domain) } ?: return emptyList()
        val doc = sheetDocument(html, base)
        val root = doc.selectFirst("main") ?: doc
        val target = key(number)
        val selector = if (source == SheetSource.JAVFREE) ".entry-title a[href]" else "a[href]"
        return root.select(selector).mapNotNull { node ->
            if (node.closest("aside, footer, nav") != null || source == SheetSource.JAVSTORE && node.closest("header") != null)
                return@mapNotNull null
            val link = CatalogParser.link(node.attr("href"), base)?.takeIf { it.belongsTo(source.domain) } ?: return@mapNotNull null
            val path = link.pathText()
            if (link.encodedPath == base.encodedPath || when (source) {
                SheetSource.JAVSTORE -> !path.endsWith(".html", true)
                SheetSource.PROJECTJAV -> !path.matches(Regex("movie/[^/]+"))
                SheetSource.JAVFREE -> !path.matches(Regex("[0-9]+/[^/]+/?"))
            }) return@mapNotNull null
            val primary = codes(path) + codes(node.selectFirst("h3")?.text() ?: node.text()) + codes(node.attr("title"))
            val evidence = primary.toMutableList()
            var coverMatch = false
            for (thumb in node.select("img")) {
                evidence += codes(thumb.attr("alt")) + codes(thumb.attr("title"))
                if (source != SheetSource.JAVSTORE) continue
                val raw = thumb.attr("data-src").ifBlank { thumb.attr("src") }
                if (raw.isBlank()) continue
                val url = CatalogParser.link(raw.replaceFirst(Regex("^http://"), "https://"), base) ?: return@mapNotNull null
                when (coverMatches(url, target)) {
                    true -> coverMatch = true
                    false -> return@mapNotNull null
                    null -> evidence += codes(url.pathText()).filterNot(dimensions::matches)
                }
            }
            if (evidence.any { it != target } || !coverMatch && target !in evidence) return@mapNotNull null
            val exact = coverMatch || target in primary || node.select("img[alt]").any { target in codes(it.attr("alt")) }
            SheetArticle(link.newBuilder().query(null).fragment(null).build(), exact, coverMatch)
        }.sortedByDescending { it.exact }.distinctBy { it.url }
    }
}
