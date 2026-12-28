package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.HttpResult
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.ResponseLimitException
import io.github.teamper.jhs.session.SessionBoundary
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.Json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl
import org.jsoup.Jsoup
import org.jsoup.nodes.Element

object CatalogParser {
    val categories = linkedMapOf("all" to "全部", "censored" to "有码", "uncensored" to "无码", "western" to "欧美", "fc2" to "FC2", "anime" to "动画")
    val rankings = linkedMapOf("movies" to "作品", "playback" to "播放", "top" to "高分", "actors" to "演员", "fanza_award" to "FANZA")
    val periods = linkedMapOf("daily" to "日榜", "weekly" to "周榜", "monthly" to "月榜")
    val siteId = Regex("[A-Za-z0-9_-]{1,64}")
    private val fc2 = Regex("FC2[-_ ]*(?:PPV[-_ ]*)?[0-9]+", RegexOption.IGNORE_CASE)
    private val fc2Key = Regex("FC2-(?:PPV-)?([0-9]+)")
    private val dbWork = Regex("/v/([A-Za-z0-9_-]{1,64})/?")
    private val dbActor = Regex("/actors/([A-Za-z0-9_-]{1,64})/?")
    private val tagKey = Regex("c[0-9]{1,2}")
    private val tagValue = Regex("[0-9]{1,7}")
    private val published = Regex("\\d{4}[-/]\\d{2}[-/]\\d{2}")
    private val emptyText = Regex("找不到|沒有結果|没有结果|No results|沒有視頻|没有视频", RegexOption.IGNORE_CASE)

    fun detailUrl(work: Work): HttpUrl? {
        val url = SessionBoundary.publicUrl(work.url, when (work.source) {
            Source.JAVDB -> setOf("javdb.com")
            Source.JAVBUS -> setOf("www.javbus.com", "javbus.com")
            Source.FC2 -> setOf("123av.com", "javdb.com")
        })
        return url?.takeIf {
            when (it.host) {
                "javdb.com" -> Regex("/v/[A-Za-z0-9_-]{1,64}/?").matches(it.encodedPath)
                "123av.com" -> Regex("/(?:[a-z]{2}/)?v/[A-Za-z0-9_-]{1,64}/?").matches(it.encodedPath)
                else -> Regex("/[A-Za-z0-9_-]{1,64}/?").matches(it.encodedPath)
            }
        }
    }

    fun listUrl(query: CatalogQuery, advanced: Boolean = false): HttpUrl {
        require(query.source.online) { "此来源仅保留本地记录。" }
        require(query.page in 1..9999 && query.text.length <= 120)
        require(query.category in categories && (query.ranking == null || query.ranking in rankings) && query.period in periods)
        require(query.tags.all { (key, value) -> tagKey.matches(key) && tagValue.matches(value) })
        val base = requireNotNull(SessionBoundary.https(query.source.origin)).newBuilder()
        val advancedSearch = advanced || query.source == Source.FC2 && query.text.isNotBlank()
        if (advancedSearch || query.text.isNotBlank()) {
            base.addPathSegment(if (advancedSearch) "search_advanced" else "search")
            if (query.text.isNotBlank()) base.addQueryParameter("q", query.text.trim())
            if (query.source == Source.FC2) base.addQueryParameter("type", "3")
            if (!advancedSearch) base.addQueryParameter("f", if (query.actorSearch) "actor" else "all")
        } else if (query.ranking != null) {
            base.addPathSegment("rankings").addPathSegment(requireNotNull(query.ranking))
            base.addQueryParameter("p", query.period)
        } else {
            val tagged = query.facets || query.tags.isNotEmpty()
            if (tagged) base.addPathSegment("tags")
            val category = if (query.source == Source.FC2) "fc2" else query.category
            if (category != "all" && (!tagged || category != "censored")) base.addPathSegment(category)
        }
        for ((key, value) in query.tags) base.addQueryParameter(key, value)
        if (query.page > 1) base.addQueryParameter("page", query.page.toString())
        return base.build()
    }

    fun list(html: String, pageUrl: HttpUrl, query: CatalogQuery): CatalogPage {
        require(query.source.online)
        val page = Jsoup.parse(html, pageUrl.toString())
        if (page.hasAccessGate() && page.selectFirst(".movie-list, .actor-box, .rank-list, .card") == null) {
            throw CatalogAccessRequired(query.source.sessionSite)
        }
        val av123 = pageUrl.host == "123av.com"
        val actorsOnly = !av123 && (query.actorSearch || query.ranking == "actors")
        val root = when {
            av123 -> page.selectFirst(".card")?.parent()
            actorsOnly -> page.selectFirst("main, section.section") ?: page.body()
            else -> page.selectFirst(".movie-list, .rank-list, main")
        }
        val hasEmpty = page.selectFirst(".empty-message, .no-results") != null || emptyText.containsMatchIn(page.body().text())
        require(root != null || hasEmpty) { "来源页面结构暂未识别。" }
        val works = if (actorsOnly) emptyList() else root?.select(when {
            av123 -> ".card"
            else -> ".item, a.tile-item, a[href*=/v/]"
        })?.mapNotNull { card(it, pageUrl, query.source) }?.distinctBy(Work::id).orEmpty()
        val actors = if (actorsOnly) root?.select(".actor-box a[href], .actor-list a[href]")?.mapNotNull {
            actor(it, pageUrl)
        }?.distinctBy(Actor::id).orEmpty() else emptyList()
        val next = link(page.selectFirst("a#next, a.pagination-next, a[rel=next]")?.attr("href"), pageUrl, true)
        val number = next?.queryParameter("page")?.toIntOrNull()
        val tags = page.select("main a[href], section.section a[href], .section-container a[href]").flatMap { item ->
            val target = link(item.attr("href"), pageUrl, true)
            val label = item.text().trim()
            if (target == null || label.isEmpty() || !target.encodedPath.startsWith("/tags")) emptyList()
            else target.queryParameterNames.filter(tagKey::matches).mapNotNull { key ->
                val value = target.queryParameter(key)?.takeIf(tagValue::matches)
                value?.let { Facet(key, it, label, item.closest(".tag-list, .panel-block")?.selectFirst(".label, strong")?.text().orEmpty()) }
            }
        }.distinctBy { it.key to it.value }
        require(works.isNotEmpty() || actors.isNotEmpty() || hasEmpty || (query.facets && tags.isNotEmpty())) {
            "来源没有可识别的结果。"
        }
        return CatalogPage(
            works = if (query.source == Source.FC2 && !av123) works.filter { it.number.orEmpty().startsWith("FC2") } else works,
            actors = actors, facets = tags, nextPage = number?.takeIf { it == query.page + 1 },
        )
    }

    fun detail(html: String, pageUrl: HttpUrl, seed: Work): Work {
        val page = Jsoup.parse(html, pageUrl.toString())
        val db = pageUrl.host == "javdb.com"
        require(seed.source.online)
        if (db && page.hasAccessGate() &&
            page.selectFirst(".video-detail, .movie-panel-info, .column-video-info") == null) {
            throw CatalogAccessRequired(seed.source.sessionSite)
        }
        val root = page.selectFirst(".video-detail, .movie-panel-info, .column-video-info, .detail, main")
        require(root != null) { "作品详情暂未识别。" }
        val panel = if (db) page.selectFirst(".movie-panel-info, .column-video-info") ?: root else root
        val titleNode = page.selectFirst("h2.title .current-title, h2.title .origin-title, h2.video-title, h2.title, h1")
        val fields = panel.select(".panel-block").mapNotNull {
            val label = it.selectFirst("strong, .label, .header")?.text()?.trim().orEmpty()
            val value = it.selectFirst(".value")?.text() ?: it.text().removePrefix(label).trim()
            if (label.isEmpty()) null else label to value
        }
        val codes = buildList {
            titleNode?.select("strong, .video-number")?.forEach { normalizeNumber(it.text())?.let(::add) }
            val numbers = fields.filter { (label) -> Regex("番號|番号|識別碼|识别码").containsMatchIn(label) }
            if (numbers.isEmpty()) normalizeNumber(panel.selectFirst(".first-block .value")?.text())?.let(::add)
            else numbers.forEach { normalizeNumber(it.second)?.let(::add) }
            if (pageUrl.host == "123av.com") {
                normalizeNumber(fc2.find(titleNode?.text().orEmpty())?.value)?.let(::add)
            }
        }.distinct()
        // An imported FC2 work can retain the other spelling in the local library.
        // Keep that key for edits and linked reviews, but only for the exact same digits.
        val savedCode = seed.number
        val fc2Digits = savedCode?.let { fc2Key.matchEntire(it)?.groupValues?.get(1) }
        val identity = if (savedCode != null && fc2Digits != null && codes.isNotEmpty() &&
            codes.all { fc2Key.matchEntire(it)?.groupValues?.get(1) == fc2Digits }) Identity(savedCode, true)
        else identity(codes, pageUrl, savedCode)
        require(!titleNode?.text().isNullOrBlank() || codes.isNotEmpty()) { "作品详情缺少识别信息。" }
        val cast = page.select(".movie-panel-info a[href^=/actors/], .column-video-info a[href^=/actors/]")
            .mapNotNull { actor(it, pageUrl) }.distinctBy(Actor::id)
        val images = page.select(".preview-images a[href], .gallery a[href], .screenshots a[href]")
            .filterNot { it.hasClass("preview-video-container") || it.hasAttr("data-auth-open") }
            .mapNotNull {
                val target = link(it.attr("href"), pageUrl) ?: return@mapNotNull null
                Stills(target.toString(), image(it.selectFirst("img"), pageUrl))
            }.distinctBy(Stills::url)
        val magnets = page.select("#magnets-content a[href^=magnet:], .magnet-list a[href^=magnet:]")
            .mapNotNull(::magnet)
        val cover = page.selectFirst(".video-cover img, img.video-cover, .column-video-cover img, .card__img, video[poster]")
        val covers = (imageUrls(cover, pageUrl) + listOfNotNull(seed.cover) + seed.coverAlternates).distinct()
        val video = page.selectFirst("video#preview-video, video.preview-video, video")
        val gated = page.selectFirst(".preview-video-container[data-auth-open], [data-auth-open] video") != null
        val trailer = if (gated) null else link(video?.attr("src")?.ifBlank { video.selectFirst("source[src]")?.attr("src") }, pageUrl)?.toString()
        val request = if (gated || trailer != null) null else {
            val endpoint = link(video?.attr("data-url"), pageUrl, true)
            val token = page.selectFirst("meta[name=csrf-token]")?.attr("content")?.takeIf(String::isNotBlank)
            if (endpoint != null && token != null && db) PreviewRequest(endpoint.toString(), token) else null
        }
        val related = if (!db) emptyList() else page.select(".video-detail .movie-list .item, .video-detail a.tile-item, .related-works a[href^=/v/]")
            .mapNotNull { card(it, pageUrl, seed.source) }.filterNot { it.id == seed.id }.distinctBy(Work::id)
        val score = scores(fields.firstOrNull { ("評分" in it.first || "评分" in it.first) }?.second.orEmpty())
        return seed.copy(
            number = identity.number, displayNumber = identity.label,
            eligible = identity.eligible && (seed.number == null || seed.eligible || seed.number?.let(::isLabelOnly) == true),
            title = titleNode?.text()?.takeIf(String::isNotBlank) ?: seed.title,
            cover = covers.firstOrNull(), coverAlternates = covers.drop(1),
            releaseDate = fields.firstOrNull { Regex("日期|發行|发行").containsMatchIn(it.first) }?.second ?: seed.releaseDate,
            fields = fields, cast = cast, actorNames = cast.map(Actor::name).ifEmpty { seed.actorNames },
            publicRating = score.first ?: seed.publicRating, votes = score.second ?: seed.votes,
            subtitle = seed.subtitle || magnets.any(Magnet::subtitle),
            stills = images, trailer = trailer, previewRequest = request, magnets = magnets, related = related,
            comments = if (db) ProviderParser.comments(page) else emptyList(),
        )
    }

    fun actorPage(html: String, url: HttpUrl, actor: Actor, page: Int): CatalogPage {
        val parsed = list(html, url, CatalogQuery(source = actor.source, page = page))
        val document = Jsoup.parse(html, url.toString())
        val profile = document.selectFirst(".actor-profile, .actor-info, .avatar-box")
        val name = profile?.selectFirst(".actor-name, .star-name, .pb10, h4, h3, h2")?.text()?.takeIf(String::isNotBlank)
        val cover = image(profile?.selectFirst("img"), url)
        val bio = profile?.text().orEmpty()
        val height = Regex("(?:身高|身長)[:： ]*(1[3-9][0-9])").find(bio)?.groupValues?.get(1)?.toIntOrNull()
        val cup = Regex("(?:罩杯|カップ)[:： ]*([A-K])", RegexOption.IGNORE_CASE).find(bio)?.groupValues?.get(1)
        return parsed.copy(actor = actor.copy(name = name ?: actor.name, cover = cover ?: actor.cover,
            heightCm = height ?: actor.heightCm, cup = cup?.uppercase() ?: actor.cup))
    }

    fun link(raw: String?, base: HttpUrl, sameOrigin: Boolean = false): HttpUrl? {
        if (raw.isNullOrBlank() || raw.any { it.isWhitespace() || it == '\\' }) return null
        val link = base.resolve(raw) ?: return null
        if (raw.startsWith("https:", true) && SessionBoundary.https(raw) == null) return null
        val authority = raw.removePrefix("//").substringBefore('/')
        if (raw.startsWith("//") && '@' in authority) return null
        return link.takeIf { SessionBoundary.https(it.toString()) == it && it.port == 443 &&
            (!sameOrigin || SessionBoundary.sameOrigin(it, base)) }
    }

    fun magnetHash(uri: String): String? {
        if (!uri.startsWith("magnet:?", true) || uri.length > 16_384 || uri.any(Char::isWhitespace)) return null
        val pattern = Regex("urn:btih:([a-f0-9]{40}|[a-z2-7]{32})", RegexOption.IGNORE_CASE)
        val values = uri.substringAfter('?').split('&').filter { it.substringBefore('=') == "xt" }.mapNotNull {
            runCatching { URLDecoder.decode(it.substringAfter('='), "UTF-8") }.getOrNull()?.let(pattern::matchEntire)?.groupValues?.get(1)
        }
        val hash = values.singleOrNull()?.lowercase(java.util.Locale.ROOT) ?: return null
        if (hash.length == 40) return hash
        var bits = 0
        var bucket = 0
        return buildString {
            for (character in hash) {
                bucket = (bucket shl 5) or "abcdefghijklmnopqrstuvwxyz234567".indexOf(character)
                bits += 5
                if (bits >= 8) {
                    bits -= 8
                    append(((bucket shr bits) and 255).toString(16).padStart(2, '0'))
                }
            }
        }
    }

    internal fun magnet(node: Element, rowTitle: String? = null): Magnet? {
        val uri = node.attr("href")
        if (magnetHash(uri) == null) return null
        val container = node.closest(".item, tr")
        val title = rowTitle ?: node.selectFirst(".name")?.text() ?: container?.selectFirst("a[title]:not([href^=magnet:])")?.attr("title")
            ?: node.text()
        val seeds = container?.selectFirst(".seeders, .seeds, .text-success, [data-seeders]")?.let {
            it.attr("data-seeders").ifBlank { it.text() }
        } ?: container?.takeIf { it.closest(".torrent-list") != null }?.select("td")?.getOrNull(5)?.text()
        val metadata = node.selectFirst(".meta")?.text()?.takeIf(String::isNotBlank) ?: container?.select("td").orEmpty()
            .drop(1).map(Element::text).filter { value -> published.containsMatchIn(value) || torrentSize.containsMatchIn(value) }
            .joinToString(" · ")
        val labels = container?.select(".tag, .badge, .tags, td:first-child a")?.eachText().orEmpty()
        val subtitle = (labels + title).any(::hasSubtitles)
        return Magnet(uri, title, metadata, subtitle, seeds?.replace(",", "")?.toIntOrNull()?.takeIf { it >= 0 })
    }

    internal fun btsowMagnet(node: Element, base: HttpUrl): Magnet? {
        val target = link(node.attr("href"), base, sameOrigin = true) ?: return null
        val hash = btsowPath.matchEntire(target.encodedPath)?.groupValues?.get(1) ?: return null
        val title = node.attr("title").trim().ifBlank { node.text() }.ifBlank { return null }
        val row = node.closest(".card2")?.text().orEmpty()
        val meta = listOfNotNull(torrentSize.find(row)?.value, published.find(row)?.value)
        return Magnet("magnet:?xt=urn:btih:$hash", title, meta.joinToString(" · "), hasSubtitles(title))
    }

    private fun hasSubtitles(text: String) = "无字幕" !in text && "無字幕" !in text && subtitleTag.containsMatchIn(text)

    private data class Identity(val number: String?, val eligible: Boolean, val label: String? = null)

    // Only native, unambiguous label evidence on a trusted detail path can mint a key.
    private fun identity(codes: List<String>, target: HttpUrl, hint: String? = null): Identity {
        val native = codes.singleOrNull() ?: return Identity(hint ?: codes.firstOrNull(), false)
        val id = if (isLabelOnly(native) && SessionBoundary.url("javdb", target.toString()) != null)
            dbWork.matchEntire(target.encodedPath)?.groupValues?.get(1)?.takeIf { it.length >= 2 } else null
        val number = if (id != null) "JAVDB-" + id.uppercase() else native
        val prefixMatches = id == null && hint != null && isLabelOnly(hint) && number.startsWith(hint) &&
            number.drop(hint.length).let { suffix -> suffix.isNotEmpty() && suffix.first() in ".-0123456789" && suffix.any(Char::isDigit) }
        val consistent = hint == null || hint == number || hint == native || prefixMatches
        return Identity(number, eligibleNumber(number) && consistent, native.takeIf { id != null })
    }

    internal fun card(card: Element, page: HttpUrl, source: Source): Work? {
        val anchor = if (card.tagName() == "a") card else card.selectFirst("a[href]") ?: return null
        val target = link(anchor.attr("href"), page, true)?.newBuilder()?.fragment(null)?.build() ?: return null
        val av123 = page.host == "123av.com"
        val id = if (av123) target.pathSegments.lastOrNull()?.takeIf { siteId.matches(it) && "/v/" in target.encodedPath }
            else dbWork.matchEntire(target.encodedPath)?.groupValues?.get(1)
        if (id == null) return null
        val title = card.selectFirst(if (av123) ".card__title, .card__link" else ".video-title")
        val codes = if (av123) listOfNotNull(normalizeNumber(fc2.find(title?.text().orEmpty())?.value)) else
            card.select(".video-title strong, .video-number")
                .mapNotNull { normalizeNumber(it.text()) }.distinct()
        val identity = identity(codes, target)
        val number = identity.number
        val text = title?.clone()?.apply { select("strong, .video-number, date").remove() }?.text()?.trim()?.takeIf(String::isNotBlank)
            ?: card.selectFirst("img")?.attr("title")?.takeIf(String::isNotBlank) ?: number ?: id
        val date = published.find(card.selectFirst(".meta")?.text().orEmpty())?.value
        val score = scores(card.selectFirst(".score .value")?.text().orEmpty())
        val actual = if (number.orEmpty().startsWith("FC2")) Source.FC2 else source
        val cast = card.select(".actors a[href], .cast a[href], a[href^=/actors/]")
            .mapNotNull { actor(it, page) }.distinctBy(Actor::key)
        val covers = imageUrls(card.selectFirst(".cover img, img"), page)
        return Work(id, actual, number, text, target.toString(), covers.firstOrNull(),
            date, cast = cast, actorNames = cast.map(Actor::name), publicRating = score.first, votes = score.second,
            subtitle = card.selectFirst(".tags")?.text()?.contains("字幕") == true,
            eligible = identity.eligible, displayNumber = identity.label, coverAlternates = covers.drop(1))
    }

    private fun actor(start: Element, base: HttpUrl): Actor? {
        val link = link(start.attr("href"), base, true) ?: return null
        val id = dbActor.matchEntire(link.encodedPath)?.groupValues?.get(1) ?: return null
        val name = (start.selectFirst(".actor-name, strong")?.text() ?: start.text()).ifBlank {
            start.attr("title").ifBlank { start.selectFirst("img")?.attr("title").orEmpty() }
        }
        if (name.isBlank()) return null
        return Actor(id, name, Source.JAVDB, image(start.selectFirst("img"), base))
    }

    private fun image(node: Element?, base: HttpUrl) =
        imageUrls(node, base).firstOrNull()

    private fun Element.hasAccessGate() =
        selectFirst("#challenge-form, #cf-challenge-running, #new_user, input[type=password]") != null

    private fun imageUrls(node: Element?, base: HttpUrl): List<String> {
        if (node == null) return emptyList()
        val candidates = listOf("data-src", "src", "poster").map(node::attr) +
            node.attr("srcset").split(',').map { it.trim().substringBefore(' ') }
        return candidates.mapNotNull { link(it, base)?.takeIf(ProviderParser::mediaAllowed)?.toString() }
            .distinct().take(4)
    }

    private val torrentSize = Regex("""\d+(?:\.\d+)?\s*(?:[KMGT]i?B)""", RegexOption.IGNORE_CASE)
    private val subtitleTag = Regex("""字幕|中字|\bCH[ST]\b""", RegexOption.IGNORE_CASE)
    private val btsowPath = Regex("/hash/([a-f0-9]{40}|[a-z2-7]{32})/?", RegexOption.IGNORE_CASE)

    private fun scores(raw: String): Pair<Double?, Int?> {
        val score = Regex("([0-9]+(?:\\.[0-9]+)?)\\s*(?:分|/\\s*5)").find(raw)?.groupValues?.get(1)?.toDoubleOrNull()
        val votes = Regex("([\\d,]+)\\s*人").find(raw)?.groupValues?.get(1)?.replace(",", "")?.toIntOrNull()
        return score to votes
    }
}

/** The two ways a catalog page may be read. Both are GET only. */
internal interface CatalogTransport {
    val sessionSupported: Boolean
    fun sessionGeneration(site: String): Int
    suspend fun anonymous(url: HttpUrl, host: String, headers: Map<String, String>): HttpResult
    suspend fun session(site: String, url: HttpUrl, headers: Map<String, String>): HttpResult
}

private class HttpCatalogTransport(private val http: JhsHttp) : CatalogTransport {
    override val sessionSupported get() = http.sessionSupported
    override fun sessionGeneration(site: String) = http.sessionGeneration(site)
    override suspend fun anonymous(url: HttpUrl, host: String, headers: Map<String, String>) =
        http.request(url, { it.port == 443 && it.host == host }, headers = headers)
    override suspend fun session(site: String, url: HttpUrl, headers: Map<String, String>) =
        http.session(site, url.toString(), headers = headers)
}

class CatalogService internal constructor(
    private val http: JhsHttp,
    private val diagnostics: DiagnosticsLogger?,
    private val transport: CatalogTransport,
) {
    constructor(http: JhsHttp, diagnostics: DiagnosticsLogger? = null) : this(http, diagnostics, HttpCatalogTransport(http))

    // Kinds of page that refused anonymous access, valid only for the session generation that opened them.
    private val sessionFirst = ConcurrentHashMap<String, Int>()

    suspend fun list(query: CatalogQuery, advanced: Boolean = false): CatalogPage {
        val url = CatalogParser.listUrl(query, advanced)
        return page(url, query.source) { CatalogParser.list(it.text, it.url, query) }
    }

    suspend fun actor(actor: Actor, page: Int = 1, recent: Boolean = false): CatalogPage {
        require(CatalogParser.siteId.matches(actor.id))
        if (!actor.source.online) return CatalogPage(actor = actor)
        val builder = requireNotNull(SessionBoundary.https(actor.source.origin)).newBuilder()
            .addPathSegment("actors").addPathSegment(actor.id)
        if (page > 1) builder.addQueryParameter("page", page.toString())
        if (recent) builder.addQueryParameter("t", "d")
        val url = builder.build()
        return page(url, actor.source) { CatalogParser.actorPage(it.text, it.url, actor, page) }
    }

    suspend fun reviews(work: Work, page: Int): DetailBatch<Comment> {
        val url = JavDbTabs.endpoint(work, page, reviews = true)
        return page(url, work.source, xhr = true) { JavDbTabs.reviews(it.text, it.url) }
    }

    suspend fun relatedLists(work: Work, page: Int): DetailBatch<RemoteList> {
        val url = JavDbTabs.endpoint(work, page, reviews = false)
        return page(url, work.source, xhr = true, listPage = true) { JavDbTabs.relatedLists(it.text, it.url) }
    }

    suspend fun listWorks(id: String, page: Int): CatalogPage {
        require(CatalogParser.siteId.matches(id) && page in 1..9999)
        val url = requireNotNull(SessionBoundary.url("javdb", "https://javdb.com/lists/$id")).newBuilder()
            .apply { if (page > 1) addQueryParameter("page", page.toString()) }.build()
        return page(url, Source.JAVDB, listPage = true) { JavDbTabs.listWorks(it.text, it.url) }
    }

    suspend fun detail(seed: Work): Work {
        if (!seed.source.online) return seed
        val url = external(seed) ?: return seed
        return page(url, seed.source) { CatalogParser.detail(it.text, it.url, seed) }
    }

    suspend fun preview(work: Work): String? {
        if (!work.source.online) return null
        work.trailer?.let { return it }
        val request = work.previewRequest ?: return null
        val url = SessionBoundary.publicUrl(request.url, setOf("javdb.com")) ?: return null
        val result = http.request(url, { it.host == "javdb.com" && it.port == 443 }, headers = mapOf(
            "Accept" to "application/json", "X-CSRF-Token" to request.token,
        ), limit = 64 * 1024).requireSuccess()
        return parseResponse {
            CatalogParser.link(Json.parseToJsonElement(result.text).objectValue().string("url"), url)?.toString()
        }
    }

    fun external(work: Work) = CatalogParser.detailUrl(work)

    /** One retry shared by every hop of a page load. */
    private class Retry(val generation: Int?) { var used = false }

    private suspend fun <T> page(
        url: HttpUrl, source: Source, xhr: Boolean = false, listPage: Boolean = false, parse: (HttpResult) -> T,
    ): T {
        val site = "javdb".takeIf { url.host == "javdb.com" }
        val generation = site?.let(transport::sessionGeneration)
        val retry = Retry(generation)
        val segments = url.pathSegments
        // Item ids and page numbers are left out, except that the site may gate everything past page one.
        val kind = (listOf(source, segments.first()) + (if (segments.first() == "rankings") segments.drop(1) else segments.drop(2)) +
            listOfNotNull("paged".takeIf { (url.queryParameter("page")?.toIntOrNull() ?: 1) > 1 })).joinToString("|")
        suspend fun load(authenticated: Boolean): T {
            val response = readCatalog(url, site, authenticated, xhr, listPage, retry)
            return withContext(Dispatchers.Default) { parseResponse { parse(response) } }
        }
        if (generation != null && sessionFirst[kind] == generation) {
            val refused = try { return load(true) }
                catch (error: IllegalStateException) { if (error.requiresSession) error else throw error }
            sessionFirst.remove(kind)
            // The signed-in answer explains more than a second anonymous refusal.
            return try { load(false) }
                catch (error: IllegalStateException) { throw if (error.requiresSession) refused else error }
        }
        return try {
            load(false)
        } catch (error: IllegalStateException) {
            if (!error.requiresSession || generation == null || !transport.sessionSupported) throw error
            load(true).also { sessionFirst[kind] = generation }
        }
    }

    private val Exception.requiresSession get() = this is CatalogAccessRequired || this is JavDbListMembershipRequired

    private inline fun <T> parseResponse(parse: () -> T): T = try {
        parse()
    } catch (error: Exception) {
        if (!error.requiresSession) diagnostics?.record(DiagnosticEvent.PARSE_FAILURE, error)
        throw error
    }

    private suspend fun readCatalog(
        entry: HttpUrl, site: String?, authenticated: Boolean, xhr: Boolean, listPage: Boolean, retry: Retry,
    ): HttpResult {
        val headers = buildMap {
            put("Accept", "text/html")
            if (xhr) put("X-Requested-With", "XMLHttpRequest")
        }
        var target = entry
        repeat(5) {
            val hop = target
            val response = retrying(retry, site) {
                if (authenticated) transport.session(requireNotNull(site), hop, headers)
                else transport.anonymous(hop, entry.host, headers)
            }
            if (response.code in setOf(301, 302, 303, 307, 308)) {
                val next = CatalogParser.link(response.headers["Location"], target)?.takeIf { it.host == entry.host }
                    ?: error("来源重定向离开了站点范围。")
                if (site != null && next.encodedPath.trimEnd('/') in setOf("/login", "/users/sign_in")) {
                    throw CatalogAccessRequired(site)
                }
                if (listPage) JavDbTabs.checkListRedirect(entry, next)
                else if (xhr) require(next.encodedPath.trimEnd('/') == entry.encodedPath) { "详情分页地址无效。" }
                target = next
            } else {
                if (site != null && (response.code in setOf(401, 403) || response.headers["cf-mitigated"] == "challenge")) {
                    throw CatalogAccessRequired(site)
                }
                if (listPage) JavDbTabs.checkListRedirect(entry, response.url)
                return response.requireSuccess()
            }
        }
        error("来源重定向次数超出限制。")
    }

    /** Transient failures only. The second attempt has its own limit, so a dead connection still reports promptly. */
    private suspend fun retrying(retry: Retry, site: String?, send: suspend () -> HttpResult): HttpResult {
        val failure: IOException = try {
            val response = send()
            if (response.code !in setOf(502, 503, 504) || response.headers["cf-mitigated"] == "challenge") return response
            HttpStatusException(response.code)
        } catch (error: ResponseLimitException) { throw error }
        catch (error: IOException) { error }
        if (retry.used) throw failure
        retry.used = true
        delay(400)
        // A session that was signed out or replaced meanwhile must not be asked again on behalf of the old one.
        if (site != null && transport.sessionGeneration(site) != retry.generation) throw failure
        return withTimeoutOrNull(10_000) { send() } ?: throw failure
    }
}
