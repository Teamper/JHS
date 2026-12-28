package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import okhttp3.HttpUrl
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

class JavDbListMembershipRequired : IllegalStateException("查看此清单需要 JavDB 会员权限。")

object JavDbTabs {
    private const val navigation = "nav, [role=navigation], .menu, .pagination"
    private val movie = Regex("/v/([A-Za-z0-9_-]{1,64})/?")
    private val list = Regex("/lists/([A-Za-z0-9_-]{1,64})/?")
    private val relatedTab = Regex("/v/[A-Za-z0-9_-]{1,64}/lists/related/?")
    private val pageShell = Regex("""<(?:!doctype\s+html|html|head|body|main)(?:\s|>)""", RegexOption.IGNORE_CASE)
    private val empty = Regex("^(暂无|暫無|没有相关清单|沒有相關清單|还没有短评|還沒有短評|no (related )?(lists|content|results|reviews|comments))", RegexOption.IGNORE_CASE)
    private val noLists = Regex(
        """(?:(?:暂无|暫無|尚无|尚無|还没有|還沒有|没有|沒有)(?:(?:相关|相關)?清[单單]|内容|內容|结果|結果)|no (?:related )?(?:lists|content|results)(?: yet| found)?)[。.!！]?""",
        RegexOption.IGNORE_CASE,
    )
    private val noWorks = Regex(
        """(?:(?:暂无|暫無|尚无|尚無|还没有|還沒有|没有|沒有|无|無)(?:作品|影片|视频|視頻|结果|結果)|no (?:movies|videos|results)(?: yet| found)?)[。.!！]?""",
        RegexOption.IGNORE_CASE,
    )
    private val count = Regex("""([\d,]+)\s*(部|个|個|作品|videos?|movies?)""", RegexOption.IGNORE_CASE)

    fun supports(work: Work) = work.source.online && SessionBoundary.url("javdb", work.url)?.let {
        movie.matchEntire(it.encodedPath)?.groupValues?.get(1) == work.id
    } == true

    fun endpoint(work: Work, page: Int, reviews: Boolean): HttpUrl {
        require(supports(work) && page in 1..9999)
        // The site's XHR route really is spelled "lastest".
        val tab = if (reviews) "reviews/lastest" else "lists/related"
        return requireNotNull(SessionBoundary.url("javdb", "https://javdb.com/v/" + work.id + "/$tab"))
            .newBuilder().apply { if (reviews || page > 1) addQueryParameter("page", page.toString()) }.build()
    }

    private fun document(html: String, url: HttpUrl, listPage: Boolean = false): Document {
        require(SessionBoundary.url("javdb", url.toString()) == url)
        val doc = Jsoup.parse(html, url.toString())
        val body = if (listPage) html.trim().removePrefix("\uFEFF").trimStart() else html.trim()
        if (listPage) {
            // The full list page can also contain unrelated movie grids, pagination and a hidden login dialog.
            doc.select("aside, .sidebar, .recommendations, .related, .related-works, .navbar, header, footer, template").remove()
            if (doc.selectFirst(".movie-list, .rank-list, main .item, main a.tile-item, .list-item, .list-row") != null)
                doc.select(".modal:not(.is-active)").remove()
            if (body == "need_vip" || doc.selectFirst(".need_vip, #need_vip, [data-need-vip]") != null ||
                doc.select("main a[href=/plans], .message-body a[href=/plans], .notification a[href=/plans]")
                    .any { it.text() in setOf("升级会员", "升級會員") }) throw JavDbListMembershipRequired()
            if (doc.title().startsWith("Just a moment", ignoreCase = true) ||
                doc.selectFirst("#new_user, input[type=password], .message-body [data-auth-open]") != null)
                throw CatalogAccessRequired("javdb")
        }
        if (body.startsWith("window.openAuthModal") || body.startsWith("need_login", true) || body.startsWith("window.location") ||
            doc.selectFirst("form[action=/login], form[action=/users/sign_in], #challenge-form, #cf-challenge-running") != null ||
            doc.selectFirst(".message-body a[href=/login], .message-body a[href=/users/sign_in]") != null)
            throw CatalogAccessRequired("javdb")
        if (listPage) {
            // Jsoup would otherwise treat links embedded in an unrecognised JSON/JS response as real rows.
            require(body.startsWith('<') || noLists.matches(body) || noWorks.matches(body))
        } else check(body != "need_vip") { "原站要求会员权限。" }
        return doc
    }

    private fun next(doc: Document, base: HttpUrl, listPage: Boolean = false): Int? {
        val page = base.queryParameter("page")?.toIntOrNull() ?: 1
        val link = if (listPage) doc.select("""a[rel~=\bnext\b], a.pagination-next, a#next, .pagination .next a""")
            .firstOrNull { !it.hasAttr("disabled") && it.attr("aria-disabled") != "true" && !it.hasClass("is-disabled") }
        else doc.selectFirst("a[rel=next]:not([disabled]), .pagination a.pagination-next:not([disabled]), .pagination .next a")
        if (link == null || link.attr("aria-disabled") == "true" || link.hasClass("is-disabled")) return null
        val target = CatalogParser.link(link.attr("href"), base, sameOrigin = true) ?: return null
        return target.queryParameterValues("page").singleOrNull()?.toIntOrNull()?.takeIf {
            it == page + 1 && it <= 9999 && base.encodedPath.trimEnd('/') == target.encodedPath.trimEnd('/')
        }
    }

    fun reviews(html: String, base: HttpUrl): DetailBatch<Comment> {
        val doc = document(html, base)
        val root = doc.selectFirst(".review-items, .review-list")
        if (root == null && empty.containsMatchIn((doc.selectFirst(".video-panel .message-body") ?: doc.body()).text()))
            return DetailBatch(emptyList())
        requireNotNull(root) { "未识别 JavDB 短评页面。" }
        val items = comments(root)
        if (items.isEmpty()) {
            require(root.text().isBlank() && root.children().isEmpty() || empty.containsMatchIn(root.text())) { "未识别 JavDB 短评条目。" }
            return DetailBatch(emptyList())
        }
        return DetailBatch(items, next(doc, base))
    }

    internal fun comments(root: Element): List<Comment> =
        root.select(".review-item, .comment-item, .review-list .item").mapNotNull { entry ->
            val body = entry.selectFirst(".review-content, .comment-content, .content") ?: return@mapNotNull null
            body.select("p + p").forEach { it.before(org.jsoup.nodes.TextNode("\n")) }
            val text = body.wholeText().lines().map(String::trim).joinToString("\n").trim().takeIf(String::isNotEmpty)
                ?: return@mapNotNull null
            val title = entry.selectFirst(".review-title")?.clone()
            val stars = title?.selectFirst(".score-stars")?.select(".icon-star:not(.gray)")?.size?.takeIf { it <= 5 }
            val likes = title?.selectFirst(".likes-count, .likes button")?.text()?.filter(Char::isDigit)?.toIntOrNull()
            title?.select(".report, .likes, .score-stars, .time, time, .date")?.remove()
            val name = title?.text() ?: entry.selectFirst(".username, .author, .name")?.text()
            Comment(name.orEmpty().ifBlank { "匿名用户" }, text, entry.selectFirst("time, .time, .meta, .date")?.text().orEmpty(),
                entry.id().takeIf(CatalogParser.siteId::matches), stars, likes)
        }.distinctBy(Comment::key)

    private fun explicitEmpty(doc: Document, pattern: Regex): Boolean {
        val message = doc.selectFirst(".message-body, .empty-message, .no-results, .empty, .notification")
        return pattern.matches(message?.text() ?: doc.body().text())
    }

    private fun Document.content(selector: String) = select(selector).filterNot { it.closest(navigation) != null }

    private fun relatedLinks(doc: Document, html: String): List<Element> {
        val sections = doc.content("#lists, .related-lists, .list-items, .video-panel, .list-item, .list-row")
        if (sections.isNotEmpty()) return sections.flatMap { it.select("a[href]") }.distinct()
        // A tab may return only rows. Never fall back to scanning an entire page for list links.
        if (pageShell.containsMatchIn(html) || doc.selectFirst(".video-detail, .movie-list, .rank-list") != null) return emptyList()
        return doc.select("body > a[href], body > div:not([class]):not([id]) > a[href], " +
            ".columns .column a[href], li a[href], .message-body a[href], .item a[href]")
    }

    fun relatedLists(html: String, base: HttpUrl): DetailBatch<RemoteList> {
        require(relatedTab.matches(base.encodedPath))
        val doc = document(html, base, listPage = true)
        val items = relatedLinks(doc, html).mapNotNull { node ->
            if (node.closest(navigation) != null) return@mapNotNull null
            val target = CatalogParser.link(node.attr("href"), base, true) ?: return@mapNotNull null
            val id = list.matchEntire(target.encodedPath)?.groupValues?.get(1) ?: return@mapNotNull null
            val title = node.selectFirst(".title, .name, .list-name, strong") ?: node
            val name = title.clone().apply { select(".count, .meta, .video-count").remove() }.text().ifBlank { node.attr("title").trim() }
            if (name.isBlank()) return@mapNotNull null
            val row = node.closest(".list-item, .list-row, .item, li") ?: node
            val badge = node.attr("data-count").ifBlank { row.selectFirst(".count, .video-count")?.text().orEmpty() }
            val total = badge.trim().removeSuffix("部").replace(",", "").trim().toIntOrNull()?.takeIf { it >= 0 }
                ?: count.find(row.text())?.groupValues?.get(1)?.replace(",", "")?.toIntOrNull()
            RemoteList(id, name, "https://javdb.com/lists/$id", total)
        }.distinctBy(RemoteList::id)
        if (items.isEmpty()) {
            require(explicitEmpty(doc, noLists)) { "未识别 JavDB 相关清单。" }
            return DetailBatch(emptyList())
        }
        return DetailBatch(items, next(doc, base, listPage = true))
    }

    fun listWorks(html: String, base: HttpUrl): CatalogPage {
        require(list.matches(base.encodedPath))
        val doc = document(html, base, listPage = true)
        val roots = doc.content(".movie-list").ifEmpty { doc.content(".rank-list") }.ifEmpty { doc.content("main") }
        require(roots.size <= 1) { "无法确定清单作品范围。" }
        val root = roots.singleOrNull()
        val movieGrid = root?.hasClass("movie-list") == true
        val cards = if (movieGrid) ".item, a.tile-item, a[href*=/v/]" else ".item, a.tile-item"
        val works = root?.select(cards)?.mapNotNull { node ->
            if (node.closest(navigation) != null) return@mapNotNull null
            if (node.selectFirst(".video-title, .video-number, img[title], .cover img") == null) return@mapNotNull null
            CatalogParser.card(node, base, Source.JAVDB)
        }?.distinctBy(Work::id).orEmpty()
        val more = next(doc, base, listPage = true)
        if (works.isEmpty()) {
            val emptyGrid = movieGrid && root.children().isEmpty() && root.text().isBlank()
            require(more == null && (emptyGrid || explicitEmpty(doc, noWorks))) { "未识别 JavDB 清单作品。" }
        }
        return CatalogPage(works = works, nextPage = more)
    }

    internal fun checkListRedirect(entry: HttpUrl, target: HttpUrl) {
        require(SessionBoundary.sameOrigin(entry, target))
        if (target.pathSegments.first() == "plans") throw JavDbListMembershipRequired()
        val expected = entry.queryParameter("page") ?: "1"
        val pages = target.queryParameterValues("page").ifEmpty { listOf("1") }
        require(target.encodedPath.trimEnd('/') == entry.encodedPath && pages == listOf(expected)) { "清单分页地址无效。" }
    }
}
