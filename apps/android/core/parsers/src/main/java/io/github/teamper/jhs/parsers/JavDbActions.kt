package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import okhttp3.FormBody
import okhttp3.HttpUrl
import okio.Buffer
import org.jsoup.Jsoup
import org.jsoup.nodes.Document

data class JavDbCollection(val id: String, val name: String, val checked: Boolean, val disabled: Boolean)
data class JavDbAccount(val identity: String, val csrf: String)

interface JavDbRepository {
    suspend fun account(): JavDbAccount
    suspend fun review(work: Work, watched: Boolean, score: Int): String
    suspend fun collections(work: Work?): List<JavDbCollection>
    suspend fun updateCollection(work: Work, list: JavDbCollection): List<JavDbCollection>
    suspend fun comments(work: Work): List<Comment>
}

class JavDbActions(private val http: JhsHttp) : JavDbRepository {
    private val changes = Mutex()
    private val origin = requireNotNull(SessionBoundary.https("https://javdb.com/"))

    override suspend fun account(): JavDbAccount {
        val page = document(origin.resolve("/users/settings")!!)
        return parseAccount(page) ?: parseAccount(document(origin.resolve("/users/profile")!!))
            ?: error("请先连接 JavDB 账号。")
    }

    override suspend fun review(work: Work, watched: Boolean, score: Int): String = changes.withLock {
        require(score in 1..5)
        val movie = target(work)
        val identity = account().identity
        val reviewPath = movie.encodedPath.trimEnd('/') + "/reviews"
        val path = reviewPath + if (watched) "" else "/want_to_watch"
        val page = document(movie)
        if (reviewed(page, path, watched)) return@withLock "原站状态已更新"
        val form = page.selectFirst(if (watched) "form#new_review" else ".review-buttons form[action$=/want_to_watch]")
            ?: error("JavDB 暂未提供可核对的状态表单。")
        val url = CatalogParser.link(form.attr("action"), movie, true)?.takeIf { it.encodedPath == path }
            ?: error("原站状态表单地址无效。")
        require(form.selectFirst("input[name=_method]") == null)
        val csrf = form.selectFirst("input[name=authenticity_token]")?.attr("value")?.takeIf(::validCsrf)
            ?: page.selectFirst("meta[name=csrf-token]")?.attr("content")?.takeIf(::validCsrf)
            ?: error("原站状态表单缺少令牌。")
        val body = FormBody.Builder().add("authenticity_token", csrf)
        if (watched) {
            val state = form.select("input").firstOrNull { it.attr("name") == "video_review[status]" }?.attr("value")
                ?: error("原站看过表单状态无效。")
            body.add("video_review[status]", state).add("video_review[score]", score.toString()).add("video_review[content]", "")
        }
        check(account().identity == identity) { "账号已切换，请重新打开详情。" }
        val response = http.session("javdb", url.toString(), "POST", mapOf(
            "Content-Type" to "application/x-www-form-urlencoded", "X-CSRF-Token" to csrf,
            "X-Requested-With" to "XMLHttpRequest", "Accept" to "application/json, text/html",
        ), Buffer().also { body.build().writeTo(it) }.readUtf8())
        require(response.code in 200..399) { "原站请求失败（HTTP ${response.code}）。" }
        check(account().identity == identity)
        if (reviewed(document(movie), path, watched)) "原站状态已更新" else "原站结果待核实，请刷新详情"
    }

    override suspend fun collections(work: Work?): List<JavDbCollection> {
        val id = work?.let { target(it).pathSegments.last { segment -> segment.isNotBlank() } }
        val identity = account().identity
        val base = origin.resolve("/users/simple_lists")!!
        var url: HttpUrl? = base.newBuilder().apply { id?.let { addQueryParameter("vid", it) } }.build()
        val visited = mutableSetOf<HttpUrl>()
        val result = linkedMapOf<String, JavDbCollection>()
        while (url != null && visited.size < 30) {
            require(visited.add(url)) { "原站清单分页重复。" }
            val response = http.session("javdb", url.toString(), headers = mapOf("Accept" to "application/json")).requireSuccess()
            val payload = Json.parseToJsonElement(response.text).objectValue()
            val html = payload.string("lists") ?: error("原站清单响应无效。")
            for (item in parseCollections(html)) result[item.id] = item
            val next = Jsoup.parse(payload.string("page").orEmpty()).select("a[rel=next][href]").singleOrNull()
            url = if (next == null) null else {
                val target = CatalogParser.link(next.attr("href"), base, true)?.takeIf {
                    it.encodedPath == base.encodedPath && it.fragment == null &&
                        (it.queryParameter("vid") == null || it.queryParameter("vid") == id)
                } ?: error("原站清单分页超出范围。")
                target.newBuilder().apply { id?.let { setQueryParameter("vid", it) } }.build()
            }
        }
        check(account().identity == identity)
        return result.values.toList()
    }

    override suspend fun updateCollection(work: Work, list: JavDbCollection): List<JavDbCollection> = changes.withLock {
        require(CatalogParser.siteId.matches(list.id) && !list.disabled)
        val id = target(work).pathSegments.last { it.isNotBlank() }
        val logged = account()
        val data = buildJsonObject { put("video_id", id); put("checked", !list.checked); put("list_id", list.id) }
        http.session("javdb", origin.resolve("/users/save_video_to_list").toString(), "POST", mapOf(
            "Accept" to "application/json", "Content-Type" to "application/json", "X-CSRF-Token" to logged.csrf,
            "X-Requested-With" to "XMLHttpRequest",
        ), data.toString()).requireSuccess()
        check(account().identity == logged.identity)
        collections(work)
    }

    override suspend fun comments(work: Work): List<Comment> {
        val url = target(work)
        val public = http.request(url, { it.host == "javdb.com" && it.port == 443 })
        return ProviderParser.comments(if (public.code in 200..299) public.text else
            http.session("javdb", url.toString()).requireSuccess().text, url)
    }

    private fun target(work: Work): HttpUrl =
        SessionBoundary.url("javdb", work.url)?.takeIf { Regex("/v/[A-Za-z0-9_-]{1,64}/?").matches(it.encodedPath) }
            ?: error("作品缺少有效的 JavDB 来源。")

    private suspend fun document(url: HttpUrl) = Jsoup.parse(http.session("javdb", url.toString(),
        headers = mapOf("Cache-Control" to "no-store")).requireSuccess().text, url.toString())

    private fun reviewed(doc: Document, path: String, watched: Boolean): Boolean {
        if (watched && doc.selectFirst("#review-watched[aria-pressed=true]") != null) return true
        if (!watched && doc.select(".review-buttons form[action]").any {
            it.attr("action").endsWith(path) && (it.selectFirst("button[aria-pressed=true]") != null ||
                it.selectFirst("input[name=_method][value=delete]") != null)
        }) return true
        val type = if (watched) "watched" else "want_to_watch"
        return doc.select("form[id^=edit_review]").any { form ->
            form.attr("action").contains("/reviews/") && form.select("input").any {
                it.attr("name") == "video_review[status]" && it.attr("value") == type && it.hasAttr("checked")
            }
        }
    }

    companion object {
        private fun validCsrf(value: String) = value.isNotBlank() && value.length <= 4096 && value.none { it == '\r' || it == '\n' }

        fun parseAccount(doc: Document): JavDbAccount? {
            val csrf = doc.selectFirst("meta[name=csrf-token]")?.attr("content")?.takeIf(::validCsrf) ?: return null
            val ids = doc.select("[data-current-user-id], #navbar-menu-user [data-user-id]").mapNotNull {
                it.attr("data-current-user-id").ifBlank { it.attr("data-user-id") }.takeIf(CatalogParser.siteId::matches)
            }.distinct()
            if (ids.size == 1) return JavDbAccount("id:" + ids.single(), csrf)
            if (ids.size > 1) return null
            val form = doc.select("form[action^=/users]").singleOrNull {
                it.selectFirst("input[name=_method]")?.attr("value") in setOf("patch", "put")
            } ?: return null
            val fields = form.select("input")
            val id = fields.firstOrNull { it.attr("name") == "user[id]" }?.attr("value")?.takeIf(CatalogParser.siteId::matches)
            if (id != null) return JavDbAccount("id:$id", csrf)
            val email = fields.firstOrNull { it.attr("name") == "user[email]" }?.attr("value")?.takeIf {
                Regex("[^\\s@]+@[^\\s@]+\\.[^\\s@]+").matches(it)
            } ?: return null
            return JavDbAccount("email:$email", csrf)
        }

        fun parseCollections(html: String): List<JavDbCollection> {
            val document = Jsoup.parse(html)
            val inputs = document.select("input[type=checkbox][data-list-id]")
            require(html.isBlank() || inputs.isNotEmpty()) { "原站清单响应格式无效。" }
            return inputs.map { input ->
                val id = input.attr("data-list-id").takeIf(CatalogParser.siteId::matches)
                    ?: error("原站清单缺少身份。")
                val label = input.closest("label")?.clone() ?: error("原站清单缺少名称。")
                label.select("input, .count, [data-list-count], .jhs-list-item__count").remove()
                JavDbCollection(id, label.text(), input.hasAttr("checked"), input.hasAttr("disabled"))
            }
        }
    }
}
