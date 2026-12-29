package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.parsers.SheetCandidates.codes
import io.github.teamper.jhs.parsers.SheetCandidates.key
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.SessionBoundary
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl

enum class SheetSource(val label: String, val domain: String) {
    JAVSTORE("JavStore", "javstore.net"), PROJECTJAV("ProjectJav", "projectjav.com"), JAVFREE("JavFree", "javfree.me");

    fun search(number: String): HttpUrl = requireNotNull(SessionBoundary.https("https://$domain/")).newBuilder().apply {
        when (this@SheetSource) {
            JAVSTORE -> {
                val fc2 = Regex("""FC2(\d+)""").matchEntire(key(number))?.groupValues?.get(1)
                addPathSegment("search").addQueryParameter("q", if (fc2 == null) number else "FC2-PPV-$fc2")
            }
            PROJECTJAV -> addQueryParameter("searchTerm", number)
            JAVFREE -> addPathSegment("search").addPathSegment(number)
        }
    }.build()
}

enum class MatchConfidence { CONFIRMED, CANDIDATE }
data class SheetMatch(val url: HttpUrl, val confidence: MatchConfidence, val rank: Int = 0)

internal fun List<SheetMatch>.ranked() = sortedWith(compareBy<SheetMatch> { it.confidence }.thenByDescending { it.rank })
    .distinctBy { it.url }

object SheetParser {
    private val image = Regex("""\.(?:jpe?g|webp|png)$""", RegexOption.IGNORE_CASE)
    private val viewerPath = Regex("""/([a-z0-9]{12})/[^/]+\.(?:jpe?g|webp|png)""", RegexOption.IGNORE_CASE)
    internal val viewers = setOf("imagetwist.com", "www.imagetwist.com")

    private fun asset(raw: String, base: HttpUrl): HttpUrl? {
        val value = if (raw.startsWith("http://", true) && base.belongsTo("javstore.net")) {
            val secure = "https://" + raw.drop(7)
            if (SessionBoundary.https(secure)?.belongsTo("javstore.net") != true) return null
            secure
        } else raw
        return CatalogParser.link(value, base)?.takeIf(ProviderParser::mediaAllowed)
    }

    fun articles(html: String, base: HttpUrl, number: String): List<HttpUrl> =
        SheetCandidates.articles(html, base, number).map { it.url }

    fun images(html: String, base: HttpUrl, number: String): List<SheetMatch> = images(html, base, number, null)

    internal fun images(html: String, base: HttpUrl, number: String, card: SheetArticle?): List<SheetMatch> {
        val source = SheetSource.entries.firstOrNull { base.belongsTo(it.domain) } ?: return emptyList()
        val doc = sheetDocument(html, base)
        val main = doc.selectFirst("main") ?: doc
        val root = main.selectFirst("article:has(h1)") ?: main.selectFirst("article") ?: main
        val target = key(number)
        val headings = root.select("h1, .entry-title").ifEmpty { main.select("h1") }
        val identity = headings.flatMap { codes(it.text()) } + codes(base.pathText())
        if (identity.any { it != target }) return emptyList()
        val verified = target in identity || card?.coverMatch == true
        val movieId = Regex("""/movie/[^/]+-(\d+)$""").find(base.encodedPath)?.groupValues?.get(1)
        val selector = when (source) {
            SheetSource.JAVSTORE -> "a[href], img[src], img[data-src]"
            SheetSource.PROJECTJAV -> "img"
            SheetSource.JAVFREE -> ".entry-content img"
        }
        return root.select(selector).mapNotNull { node ->
            if (node.closest("aside, header, footer, nav") != null) return@mapNotNull null
            val anchor = node.tagName() == "a"
            val parent = if (anchor) null else node.closest("a[href]")
            val src = node.attr("data-src").ifBlank { node.attr("src") }
            val raw = when {
                anchor -> node.attr("href")
                source == SheetSource.PROJECTJAV && parent != null -> parent.attr("href")
                else -> src
            }
            val url = asset(raw, base) ?: return@mapNotNull null
            val path = url.pathText()
            if (!image.containsMatchIn(path)) return@mapNotNull null
            val paired = when (source) {
                SheetSource.JAVSTORE -> {
                    // An article must never route a download through a different sheet provider.
                    if (SheetSource.entries.any { it != source && url.belongsTo(it.domain) }) return@mapNotNull null
                    if (url.host in viewers && !viewerPath.matches(url.encodedPath)) return@mapNotNull null
                    if (!(path.endsWith("_s.jpg", true) || anchor && node.text().matches(Regex("CLICK HERE!?", RegexOption.IGNORE_CASE))))
                        return@mapNotNull null
                    false
                }
                SheetSource.PROJECTJAV -> {
                    if (!verified || !url.belongsTo(source.domain) || movieId == null ||
                        path.substringBeforeLast('.') != "data/screenshots/$movieId") return@mapNotNull null
                    if (node.attr("alt").isNotBlank() && target !in codes(node.attr("alt"))) return@mapNotNull null
                    true
                }
                SheetSource.JAVFREE -> {
                    if (!verified || !url.belongsTo(source.domain)) return@mapNotNull null
                    val numeric = target.startsWith("FC2") && url.pathSegments.last().substringBeforeLast('.') == target.drop(3) + "_1"
                    if (!numeric && !Regex("""-(1080p|demosaic)\.""", RegexOption.IGNORE_CASE).containsMatchIn(path)) return@mapNotNull null
                    numeric
                }
            }
            val evidence = codes(if (url.host in viewers) url.pathSegments.last() else path) + codes(node.attr("title")) + codes(node.attr("alt")) +
                codes(parent?.attr("title").orEmpty()) +
                codes(parent?.attr("href")?.let { base.resolve(it)?.pathText() }.orEmpty()) +
                if (!anchor) emptyList() else node.select("img").flatMap { child ->
                    val childSrc = child.attr("data-src").ifBlank { child.attr("src") }
                    codes(child.attr("alt")) + codes(child.attr("title")) +
                        codes(childSrc.takeIf(String::isNotBlank)?.let { base.resolve(it)?.pathText() }.orEmpty())
                }
            if (evidence.any { it != target }) return@mapNotNull null
            val confidence = when {
                target in evidence || paired || card?.coverMatch == true -> MatchConfidence.CONFIRMED
                source == SheetSource.JAVSTORE && verified -> MatchConfidence.CANDIDATE
                else -> return@mapNotNull null
            }
            val full = url.newBuilder().apply { if (movieId != null) query(null) }
                .encodedPath(url.encodedPath.replace(Regex("\\.th(?=\\.)", RegexOption.IGNORE_CASE), ""))
                .fragment(null).build()
            val rank = when {
                source == SheetSource.JAVFREE && path.contains("-1080p.", true) -> 1
                confidence == MatchConfidence.CANDIDATE && card?.exact == true -> 1
                else -> 0
            }
            SheetMatch(full, confidence, rank)
        }.ranked()
    }

    fun imageTwist(html: String, viewer: HttpUrl, number: String): HttpUrl? {
        if (viewer.host !in viewers || !ProviderParser.mediaAllowed(viewer) || SessionBoundary.https(viewer.toString()) == null) return null
        val id = viewerPath.matchEntire(viewer.encodedPath)?.groupValues?.get(1) ?: return null
        val target = key(number)
        if (codes(viewer.pathSegments.last()).any { it != target }) return null
        return sheetDocument(html, viewer).select("img.pic[src]").mapNotNull { node ->
            val url = SessionBoundary.https(node.attr("src")) ?: return@mapNotNull null
            url.takeIf {
                it.port == 443 && it.host.matches(Regex("""img\d+\.imagetwist\.com""")) &&
                    it.encodedPath.matches(Regex("""/i/\d+/$id\.(?:jpg|jpeg|png|webp)(?:/[^/]+)?""", RegexOption.IGNORE_CASE)) &&
                    (codes(it.pathSegments.drop(3).joinToString("/")) + codes(node.attr("alt"))).all { value -> value == target }
            }
        }.firstOrNull()
    }
}

internal data class SheetPage(val url: HttpUrl, val html: String)

/** Cache the result of each provider separately. Cancellation never poisons a later visit. */
internal class SheetLookup(private val read: suspend (HttpUrl) -> SheetPage) {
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
            val ttl = when {
                result.isFailure -> 15L
                result.getOrThrow().isEmpty() -> 120L
                else -> 600L
            }
            synchronized(cache) {
                cache[key] = Entry(System.nanoTime() + ttl * 1_000_000_000L, result)
                if (cache.size > 96) cache.remove(cache.keys.first())
            }
            result.getOrThrow()
        }
    }

    private suspend fun find(source: SheetSource, number: String): List<SheetMatch> {
        val search = read(source.search(number))
        val articles = SheetCandidates.articles(search.html, search.url, number)
        var failure: Exception? = null
        suspend fun <T> page(url: HttpUrl, parse: (SheetPage) -> T): T? {
            currentCoroutineContext().ensureActive()
            return try { parse(read(url)) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (error !is HttpStatusException || error.code !in setOf(404, 410)) failure = error
                null
            }
        }

        // Extend the usual five detail requests only for exact JavStore matches.
        val matches = mutableListOf<SheetMatch>()
        for ((index, article) in articles.take(12).withIndex()) {
            if (index >= 5 && (source != SheetSource.JAVSTORE || !article.exact)) break
            matches += page(article.url) { detail ->
                SheetParser.images(detail.html, detail.url, number, article)
            }.orEmpty()
        }
        val resolved = mutableListOf<SheetMatch>()
        var viewerCount = 0
        for (match in matches.ranked()) {
            if (match.url.host !in SheetParser.viewers) {
                resolved += match
                continue
            }
            if (++viewerCount > 8) continue
            val full = page(match.url) { viewer ->
                SheetParser.imageTwist(viewer.html, viewer.url, number) ?: throw IOException("长图查看页无效。")
            } ?: continue
            resolved += match.copy(url = full)
        }
        if (resolved.isEmpty()) failure?.let { throw it }
        return resolved.ranked()
    }
}
