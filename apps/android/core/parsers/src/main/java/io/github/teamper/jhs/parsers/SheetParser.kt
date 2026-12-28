package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import java.text.Normalizer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import org.jsoup.Jsoup

enum class SheetSource(val label: String, val domain: String) {
    JAVSTORE("JavStore", "javstore.net"), PROJECTJAV("ProjectJav", "projectjav.com"), JAVFREE("JavFree", "javfree.me");

    fun search(number: String): HttpUrl = requireNotNull(SessionBoundary.https("https://$domain/")).newBuilder().apply {
        when (this@SheetSource) {
            JAVSTORE -> addPathSegment("search").addQueryParameter("q", number)
            PROJECTJAV -> addQueryParameter("searchTerm", number)
            JAVFREE -> addPathSegment("search").addPathSegment(number)
        }
    }.build()
}

enum class MatchConfidence { CONFIRMED, CANDIDATE }
data class SheetMatch(val url: HttpUrl, val confidence: MatchConfidence)

object SheetParser {
    private val code = Regex("""(?<![A-Z0-9])(?:FC2[-_ ]*(?:PPV[-_ ]*)?[0-9]+|(?:[A-Z]{2,10}|[0-9]{1,3}[A-Z]{2,8})[-_ ]*[0-9]{2,}|[0-9]{6}[-_ ]+[0-9]{2,})(?![A-Z0-9])""")
    private val image = Regex("""\.(?:jpe?g|webp|png)$""", RegexOption.IGNORE_CASE)
    private val cover = Regex("""(?:^|/)(?:h_\d+|\d+)?([a-z]{2,10})(\d{3,7})(?:pl|ps|jp-\d+).*\.jpg$""", RegexOption.IGNORE_CASE)

    private fun key(raw: String) = raw.uppercase().replace(Regex("[-_ ]"), "")
        .replace(Regex("^FC2PPV"), "FC2").replace(Regex("^200GANA"), "GANA")

    private fun codes(raw: String): List<String> {
        val text = Normalizer.normalize(raw, Normalizer.Form.NFKC).uppercase().replace(Regex("[‐‑‒–—―﹘﹣－]"), "-")
        return code.findAll(text).map { key(it.value) }.filterNot { it.matches(Regex("(?:CASE|PART|CD|HD|FHD|ENCODE)[0-9]+")) }.toList()
    }

    private fun HttpUrl.pathText() = pathSegments.joinToString("/")
    private fun asset(raw: String, base: HttpUrl): HttpUrl? {
        val value = if (raw.startsWith("http://") && base.host == "javstore.net") {
            val secure = "https://" + raw.drop(7)
            val host = SessionBoundary.https(secure)?.host ?: return null
            if (host != "javstore.net" && !host.endsWith(".javstore.net")) return null
            secure
        } else raw
        return CatalogParser.link(value, base)?.takeIf(ProviderParser::mediaAllowed)
    }

    fun articles(html: String, base: HttpUrl, number: String): List<HttpUrl> {
        val doc = Jsoup.parse(html, base.toString())
        val root = doc.selectFirst("main") ?: doc
        val target = key(number)
        return root.select(if (base.host == "javfree.me") ".entry-title a[href]" else "a[href]").mapNotNull { node ->
            if (node.closest("aside, header, footer, nav") != null) return@mapNotNull null
            val link = CatalogParser.link(node.attr("href"), base, true) ?: return@mapNotNull null
            val path = link.pathText()
            if (link.encodedPath == base.encodedPath || when (base.host) {
                "javstore.net" -> !path.endsWith(".html", true)
                "projectjav.com" -> !path.matches(Regex("movie/[^/]+"))
                "javfree.me" -> !path.matches(Regex("[0-9]+/[^/]+/?"))
                else -> true
            }) return@mapNotNull null
            val thumb = node.selectFirst("img")
            val evidence = codes(path) + codes(node.selectFirst("h3")?.text() ?: node.text()) +
                codes(node.attr("title")) + codes(thumb?.attr("alt").orEmpty())
            if (target !in evidence || evidence.any { it != target }) return@mapNotNull null
            val preview = thumb?.attr("src").orEmpty()
            val match = cover.find(preview)
            if (match != null) {
                val prefix = match.groupValues[1].uppercase()
                if (!target.startsWith(prefix) || target.removePrefix(prefix).toLongOrNull() != match.groupValues[2].toLongOrNull())
                    return@mapNotNull null
            }
            link.newBuilder().query(null).fragment(null).build()
        }.distinct().take(5)
    }

    fun images(html: String, base: HttpUrl, number: String): List<SheetMatch> {
        val doc = Jsoup.parse(html, base.toString())
        val root = doc.selectFirst("main article, article") ?: doc.selectFirst("main") ?: doc
        val target = key(number)
        val heading = codes((root.selectFirst("h1, .entry-title") ?: doc.selectFirst("main h1"))?.text().orEmpty())
        val article = codes(base.pathText())
        if ((heading + article).any { it != target }) return emptyList()
        val movieId = Regex("""/movie/[^/]+-(\d+)$""").find(base.encodedPath)?.groupValues?.get(1)
        return root.select("a[href], img[src], img[data-src]").mapNotNull { node ->
            if (node.closest("aside, header, footer, nav") != null) return@mapNotNull null
            val anchor = node.tagName() == "a"
            val raw = if (anchor) node.attr("href") else node.attr("data-src").ifBlank { node.attr("src") }
            val url = asset(raw, base) ?: return@mapNotNull null
            val path = url.pathText()
            if (!image.containsMatchIn(path)) return@mapNotNull null
            val paired = when (base.host) {
                "javstore.net" -> {
                    if (!(path.endsWith("_s.jpg", true) || anchor && node.text().matches(Regex("CLICK HERE!?", RegexOption.IGNORE_CASE))))
                        return@mapNotNull null
                    false
                }
                "projectjav.com" -> {
                    if (!url.host.endsWith(".projectjav.com") && url.host != base.host || movieId == null || path.substringBeforeLast('.') != "data/screenshots/$movieId")
                        return@mapNotNull null
                    target in heading || target in article
                }
                "javfree.me" -> {
                    if (node.closest(".entry-content") == null || !url.host.endsWith(".javfree.me") && url.host != base.host) return@mapNotNull null
                    val numeric = target.startsWith("FC2") && url.pathSegments.last().substringBefore('.') == target.drop(3) + "_1"
                    if (!numeric && !Regex("""-(1080p|demosaic)\.""", RegexOption.IGNORE_CASE).containsMatchIn(path)) return@mapNotNull null
                    numeric
                }
                else -> return@mapNotNull null
            }
            val child = node.selectFirst("img")
            val evidence = codes(path) + codes(node.attr("title")) + codes(node.attr("alt")) +
                codes(child?.attr("alt").orEmpty()) + codes(child?.attr("src").orEmpty().substringBefore('?')) +
                if (anchor) emptyList() else codes(node.closest("a")?.attr("href").orEmpty().substringBefore('?'))
            if (evidence.any { it != target }) return@mapNotNull null
            val confidence = when {
                target in evidence || paired -> MatchConfidence.CONFIRMED
                target in heading || target in article -> MatchConfidence.CANDIDATE
                else -> return@mapNotNull null
            }
            val full = url.newBuilder().apply { if (movieId != null) query(null) }.encodedPath(url.encodedPath.replace(Regex("\\.th(?=\\.)", RegexOption.IGNORE_CASE), ""))
                .fragment(null).build()
            SheetMatch(full, confidence)
        }.distinctBy(SheetMatch::url).sortedBy(SheetMatch::confidence)
    }

    fun imageTwist(html: String, viewer: HttpUrl, number: String): HttpUrl? {
        val id = viewer.pathSegments.first().takeIf { it.matches(Regex("[a-z0-9]+")) } ?: return null
        return Jsoup.parse(html).select("img.pic[src]").mapNotNull { SessionBoundary.https(it.attr("src")) }.firstOrNull {
            it.port == 443 && it.host.matches(Regex("""img\d+\.imagetwist\.com""")) &&
                it.encodedPath.matches(Regex("""/i/\d+/$id\.(?:jpg|jpeg|png|webp)(?:/[^/]+)?""")) &&
                codes(it.pathText()).all { value -> value == key(number) }
        }
    }
}

/** Cache the result of each provider separately. Cancellation never poisons a later visit. */
internal class SheetLookup(private val read: suspend (HttpUrl) -> String) {
    private data class Entry(val expires: Long, val result: Result<List<SheetMatch>>)
    private val cache = linkedMapOf<Pair<SheetSource, String>, Entry>()
    private val locks = SheetSource.entries.associateWith { Mutex() }

    suspend fun load(source: SheetSource, number: String, refresh: Boolean): List<SheetMatch> = withContext(Dispatchers.IO) {
        locks.getValue(source).withLock {
            val key = source to number
            if (!refresh) synchronized(cache) { cache[key] }?.takeIf { it.expires > System.nanoTime() }?.let {
                return@withLock it.result.getOrThrow()
            }
            val result = try { Result.success(find(source, number)) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { Result.failure(error) }
            currentCoroutineContext().ensureActive()
            val ttl = if (result.getOrNull().isNullOrEmpty()) 120L else 600L
            synchronized(cache) {
                cache[key] = Entry(System.nanoTime() + ttl * 1_000_000_000L, result)
                if (cache.size > 96) cache.remove(cache.keys.first())
            }
            result.getOrThrow()
        }
    }

    private suspend fun find(source: SheetSource, number: String): List<SheetMatch> {
        val search = source.search(number)
        val candidates = mutableListOf<SheetMatch>()
        for (article in SheetParser.articles(read(search), search, number)) {
            try {
                val images = SheetParser.images(read(article), article, number)
                for (match in images) {
                    if (match.confidence == MatchConfidence.CANDIDATE) { candidates += match; continue }
                    if (match.url.host != "imagetwist.com") return listOf(match)
                    val full = SheetParser.imageTwist(read(match.url), match.url, number) ?: continue
                    return listOf(match.copy(url = full))
                }
            } catch (error: io.github.teamper.jhs.session.HttpStatusException) {
                if (error.code != 404 && error.code != 410) throw error
            }
        }
        return candidates.distinctBy(SheetMatch::url)
    }
}
