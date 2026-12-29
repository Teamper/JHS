package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import okhttp3.HttpUrl
import org.jsoup.Jsoup
import org.jsoup.nodes.Document

enum class JavDbShelf(val label: String) {
    WANT("想看"), WATCHED("看过"), DIRECTORY("清单目录"), LIST("个人清单"),
}

data class JavDbImportPage(
    val shelf: JavDbShelf, val page: Int, val list: JavDbCollection? = null,
    val works: List<Work> = emptyList(), val skipped: Int = 0,
)

/** Only session GETs are available to this reader. Never fall back to a public catalogue. */
class JavDbLibraryReader internal constructor(
    val generation: () -> Int,
    val identity: suspend (Int) -> String,
    private val beforeNextPage: suspend () -> Unit = {},
    private val get: suspend (HttpUrl, Int, Boolean) -> String,
) {
    private val origin = requireNotNull(SessionBoundary.https("https://javdb.com/"))

    suspend fun readActors(account: String, version: Int, progress: (Int, Int) -> Unit = { _, _ -> }): List<Actor> {
        val actors = linkedMapOf<String, Actor>()
        var next = origin.resolve("/users/collection_actors")
        var page = 0
        while (true) {
            val url = next ?: break
            check(++page <= 10_000) { "原站分页过多。" }
            if (page > 1) beforeNextPage()
            currentCoroutineContext().ensureActive()
            if (generation() != version) throw CatalogAccessRequired("javdb")
            val doc = Jsoup.parse(get(url, version, false), url.toString())
            currentCoroutineContext().ensureActive()
            if (generation() != version) throw CatalogAccessRequired("javdb")
            checkPage(doc, account)
            next = nextPage(doc, url)
            val size = actors.size
            for (actor in actorCollection(doc, url)) actors.putIfAbsent(actor.key, actor)
            require(actors.size > size || page == 1 && next == null) { "原站演员分页内容重复。" }
            progress(page, actors.size)
        }
        if (identity(version) != account || generation() != version) throw CatalogAccessRequired("javdb")
        return actors.values.toList()
    }

    suspend fun read(account: String, version: Int, accept: (JavDbImportPage) -> Unit) {
        var pages = 0
        suspend fun fetch(url: HttpUrl, directory: Boolean): String {
            currentCoroutineContext().ensureActive()
            check(++pages <= 10_000) { "原站分页过多。" }
            if (pages > 1) beforeNextPage()
            check(generation() == version)
            val html = get(url, version, directory)
            currentCoroutineContext().ensureActive()
            check(generation() == version)
            return html
        }
        suspend fun movies(shelf: JavDbShelf, path: String, list: JavDbCollection? = null) {
            var next = origin.resolve(path)
            val seen = hashSetOf<List<String>>()
            while (true) {
                val url = next ?: break
                val doc = Jsoup.parse(fetch(url, false), url.toString())
                checkPage(doc, account)
                next = nextPage(doc, url)
                val page = moviePage(doc, url, shelf, list)
                require(page.works.isNotEmpty() || next == null && page.page == 1)
                if (page.works.isNotEmpty()) require(seen.add(page.works.map(Work::id))) { "原站分页内容重复。" }
                accept(page)
            }
        }
        movies(JavDbShelf.WANT, "/users/want_watch_videos")
        movies(JavDbShelf.WATCHED, "/users/watched_videos")
        val lists = linkedMapOf<String, JavDbCollection>()
        var next = origin.resolve("/users/simple_lists")
        while (true) {
            val url = next ?: break
            val (items, more) = directoryPage(fetch(url, true), url, account)
            val size = lists.size
            for (item in items) {
                require(lists[item.id].let { it == null || it == item })
                lists[item.id] = item
            }
            require(lists.size > size || size == 0 && more == null)
            accept(JavDbImportPage(JavDbShelf.DIRECTORY, pageNumber(url)))
            next = more
        }
        for (list in lists.values) movies(JavDbShelf.LIST, "/lists/" + list.id, list)
        if (identity(version) != account || generation() != version) throw CatalogAccessRequired("javdb")
    }

    companion object {
        private val empty = Regex("^(?:暂无|暫無|还没有|還沒有|没有|沒有|尚無|尚无|No (?:videos|movies|results))", RegexOption.IGNORE_CASE)

        internal fun checkPage(doc: Document, account: String? = null) {
            if (doc.selectFirst("form[action=/login], form[action=/users/sign_in], #challenge-form, #cf-challenge-running, " +
                    "#navbar-menu-user a[href=/login], .navbar-menu-user a[href=/login], .message-body a[href=/login]") != null)
                throw CatalogAccessRequired("javdb")
            val ids = userIds(doc)
            if (ids.size > 1 || account != null && ids.isNotEmpty() && account != "id:" + ids.single())
                throw CatalogAccessRequired("javdb")
            if (account?.startsWith("name:") == true) {
                val names = accountNames(doc)
                if (names.isNotEmpty() && names.singleOrNull() != account.removePrefix("name:"))
                    throw CatalogAccessRequired("javdb")
            }
        }

        internal fun accountNames(doc: Document) =
            doc.select("#navbar-menu-user .navbar-item.has-dropdown, .navbar-menu-user .navbar-item.has-dropdown, " +
                ".navbar-end .navbar-item.has-dropdown").mapNotNull { menu ->
                if (menu.selectFirst("a[href=/logout], a[href=/users/sign_out]") == null) return@mapNotNull null
                menu.children().singleOrNull { it.hasClass("navbar-link") }?.text()?.trim()?.takeIf {
                    it.length in 1..64 && !it.matches(Regex("""登录|登入|注册|註冊|Sign\s*in|Log\s*in""", RegexOption.IGNORE_CASE))
                }
            }.distinct()

        internal fun userIds(doc: Document) =
            doc.select("meta[name=current-user-id], [data-current-user-id], #navbar-menu-user [data-user-id]").map {
                when {
                    it.tagName() == "meta" -> it.attr("content")
                    it.hasAttr("data-current-user-id") -> it.attr("data-current-user-id")
                    else -> it.attr("data-user-id")
                }.also { id -> require(CatalogParser.siteId.matches(id)) }
            }.distinct()

        private fun pageNumber(url: HttpUrl) = url.queryParameter("page")?.toInt() ?: 1

        internal fun nextPage(doc: Document, base: HttpUrl): HttpUrl? {
            val links = doc.select("""a[rel~=\bnext\b], a.pagination-next, a#next, .pagination .next a""")
                .filterNot { it.hasAttr("disabled") || it.hasClass("is-disabled") || it.attr("aria-disabled") == "true" }
            if (links.isEmpty()) return null
            require(links.size == 1) { "原站分页不明确。" }
            val url = requireNotNull(CatalogParser.link(links.single().attr("href"), base, true))
            val vid = base.queryParameter("vid")
            require(url.encodedPath == base.encodedPath && url.fragment == null &&
                url.queryParameterNames.all { it == "page" || it == "vid" && vid != null } &&
                url.queryParameterValues("page").singleOrNull() == (pageNumber(base) + 1).toString() &&
                ("vid" !in url.queryParameterNames || url.queryParameterValues("vid") == listOf(vid)))
            return if (vid == null) url else url.newBuilder().setQueryParameter("vid", vid).build()
        }

        internal fun directoryPage(raw: String, url: HttpUrl, account: String? = null): Pair<List<JavDbCollection>, HttpUrl?> {
            val payload = Json.parseToJsonElement(raw).objectValue()
            val lists = JavDbActions.parseCollections(requireNotNull(payload.string("lists")), account)
            val html = payload["page"]?.takeUnless { it == JsonNull }?.let { requireNotNull(it.stringValue()) }.orEmpty()
            val pagination = Jsoup.parse(html)
            checkPage(pagination, account)
            return lists to nextPage(pagination, url)
        }

        private fun moviePage(doc: Document, url: HttpUrl, shelf: JavDbShelf, list: JavDbCollection?): JavDbImportPage {
            val roots = doc.select(".movie-list").filter { it.closest("aside, .related, .recommendations") == null }
            require(roots.size <= 1) { "无法确定原站作品列表。" }
            val root = roots.singleOrNull()
            val page = pageNumber(url)
            val count = root?.children()?.count { it.hasClass("item") || it.hasClass("tile-item") || it.tagName() == "a" } ?: 0
            if (count == 0) {
                val message = doc.selectFirst(".empty-message, .no-results, .message-body, .empty, .notification")
                require(root != null && root.children().isEmpty() && root.text().isBlank() ||
                    message != null && empty.containsMatchIn(message.text()))
                return JavDbImportPage(shelf, page, list)
            }
            // Restrict the existing catalogue parser to the account's list, excluding recommended works.
            val cards = CatalogParser.list(requireNotNull(root).outerHtml(), url, CatalogQuery(page = page)).works
            val works = cards.filter { it.eligible && JavDbTabs.supports(it) }.map { work ->
                work.copy(url = "https://javdb.com/v/" + work.id)
            }
            return JavDbImportPage(shelf, page, list, works, (count - works.size).coerceAtLeast(0))
        }
    }
}
