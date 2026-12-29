package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
import okio.Buffer
import org.jsoup.Jsoup
import org.jsoup.nodes.Document

data class JavDbCollection(val id: String, val name: String, val checked: Boolean, val disabled: Boolean)
data class JavDbAccount(val identity: String, val csrf: String)

interface JavDbRepository {
    suspend fun account(): JavDbAccount
    suspend fun review(work: Work, watched: Boolean, score: Int?, authorize: suspend (String) -> Boolean = { true }): Boolean
    suspend fun collections(work: Work?): List<JavDbCollection>
    suspend fun updateCollection(work: Work, list: JavDbCollection): List<JavDbCollection>
}

class JavDbActions(private val http: JhsHttp) : JavDbRepository {
    private val changes = Mutex()
    private val origin = requireNotNull(SessionBoundary.https("https://javdb.com/"))
    val reader = JavDbLibraryReader({ http.sessionGeneration("javdb") }, { account(it).identity }, { delay(1_000) }, ::get)

    private val actorActions = JavDbActorActions(origin, reader.generation, ::account, ::document) { url, version, csrf ->
        val response = http.session("javdb", url.toString(), "POST", mapOf(
            "Accept" to "text/javascript, application/javascript", "Content-Type" to "application/json",
            "X-CSRF-Token" to csrf, "X-Requested-With" to "XMLHttpRequest",
        ), "null", expectedGeneration = version)
        if (response.code in setOf(401, 403) || response.code in 300..399 || response.headers["cf-mitigated"] == "challenge")
            throw CatalogAccessRequired("javdb")
        response.requireSuccess().text
    }

    suspend fun changeActor(id: String, following: Boolean, authorize: suspend (String) -> Boolean) =
        changes.withLock { actorActions.change(id, following, authorize) }

    override suspend fun account(): JavDbAccount = account(reader.generation())

    private suspend fun account(version: Int): JavDbAccount {
        val settings = try { document(origin.resolve("/users/settings")!!, version) }
        catch (error: HttpStatusException) { if (error.code == 404) null else throw error }
        return settings?.let(::parseAccount) ?: parseAccount(document(origin.resolve("/users/profile")!!, version))
            ?: throw CatalogAccessRequired("javdb")
    }

    override suspend fun review(work: Work, watched: Boolean, score: Int?, authorize: suspend (String) -> Boolean) =
        changeReview(work, watched, score, if (watched) ReviewChange.SAVE_RATED else ReviewChange.MARK, authorize)

    suspend fun changeReview(work: Work, watched: Boolean, score: Int?, change: ReviewChange,
                             authorize: suspend (String) -> Boolean): Boolean = changes.withLock {
        require(change == ReviewChange.REMOVE || !watched || score != null && score in 1..5) { "请先选择个人评分。" }
        require(JavDbTabs.supports(work) && work.eligible)
        val movie = target(work).newBuilder().query(null).fragment(null).build()
        val generation = http.sessionGeneration("javdb")
        val identity = account(generation).identity
        if (!authorize(identity)) throw CatalogAccessRequired("javdb")
        val page = document(movie, generation, identity)
        val request = ReviewForm.prepare(page, movie, work, watched, score, change)
        if (account(generation).identity != identity || !authorize(identity)) throw CatalogAccessRequired("javdb")
        if (request == null) return@withLock reader.generation() == generation
        val response = http.session("javdb", request.url.toString(), request.method, buildMap {
            put("X-CSRF-Token", request.csrf)
            put("X-Requested-With", "XMLHttpRequest")
            put("Accept", "text/javascript, application/javascript")
            if (request.method == "POST") put("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
        }, if (request.method == "POST") Buffer().also { request.body.writeTo(it) }.readUtf8() else null,
            expectedGeneration = generation)
        if (response.code in setOf(401, 403)) throw CatalogAccessRequired("javdb")
        require(response.code in 200..299) { "原站请求失败（HTTP " + response.code + "）。" }
        val verified = document(movie, generation, identity)
        account(generation).identity == identity && reader.generation() == generation &&
            ReviewForm.verified(verified, movie, work, watched, score, change)
    }

    override suspend fun collections(work: Work?): List<JavDbCollection> {
        val id = work?.let { target(it).pathSegments.last { segment -> segment.isNotBlank() } }
        val version = reader.generation()
        val identity = account(version).identity
        val base = origin.resolve("/users/simple_lists")!!
        var url: HttpUrl? = base.newBuilder().apply { id?.let { addQueryParameter("vid", it) } }.build()
        val visited = mutableSetOf<HttpUrl>()
        val result = linkedMapOf<String, JavDbCollection>()
        while (url != null) {
            require(visited.size < 1000 && visited.add(url)) { "原站清单分页异常。" }
            val (items, next) = JavDbLibraryReader.directoryPage(get(url, version, true), url, identity)
            for (item in items) result[item.id] = item
            url = next
        }
        check(account(version).identity == identity)
        return result.values.toList()
    }

    override suspend fun updateCollection(work: Work, list: JavDbCollection): List<JavDbCollection> = changes.withLock {
        require(CatalogParser.siteId.matches(list.id) && !list.disabled)
        val id = target(work).pathSegments.last { it.isNotBlank() }
        val version = reader.generation()
        val logged = account(version)
        val data = buildJsonObject { put("video_id", id); put("checked", !list.checked); put("list_id", list.id) }
        http.session("javdb", origin.resolve("/users/save_video_to_list").toString(), "POST", mapOf(
            "Accept" to "application/json", "Content-Type" to "application/json", "X-CSRF-Token" to logged.csrf,
            "X-Requested-With" to "XMLHttpRequest",
        ), data.toString(), expectedGeneration = version).requireSuccess()
        check(account(version).identity == logged.identity)
        collections(work)
    }

    private fun target(work: Work): HttpUrl =
        SessionBoundary.url("javdb", work.url)?.takeIf { Regex("/v/[A-Za-z0-9_-]{1,64}/?").matches(it.encodedPath) }
            ?: error("作品缺少有效的 JavDB 来源。")

    private suspend fun get(url: HttpUrl, version: Int, directory: Boolean): String {
        val response = http.session("javdb", url.toString(), headers = mapOf("Cache-Control" to "no-store",
            "Accept" to if (directory) "application/json" else "text/html"), expectedGeneration = version)
        if (response.code in setOf(401, 403) || response.code in 300..399 || response.headers["cf-mitigated"] == "challenge")
            throw CatalogAccessRequired("javdb")
        return response.requireSuccess().text
    }

    private suspend fun document(url: HttpUrl, version: Int, identity: String? = null): Document = withContext(Dispatchers.Default) {
        Jsoup.parse(get(url, version, false), url.toString()).also { JavDbLibraryReader.checkPage(it, identity) }
    }

    companion object {
        private fun validCsrf(value: String) = value.isNotBlank() && value.length <= 4096 && value.none { it == '\r' || it == '\n' }

        fun parseAccount(doc: Document): JavDbAccount? {
            if (runCatching { JavDbLibraryReader.checkPage(doc) }.isFailure) return null
            val csrf = doc.selectFirst("meta[name=csrf-token]")?.attr("content")?.takeIf(::validCsrf) ?: return null
            val forms = doc.select("form[action]").filter {
                it.attr("action").removePrefix("https://javdb.com").trimEnd('/') in setOf("/users", "/users/update", "/users/account") &&
                    it.selectFirst("input[name=_method]")?.attr("value") in setOf("patch", "put")
            }
            val ids = (JavDbLibraryReader.userIds(doc) + forms.flatMap { form ->
                form.select("input").filter { it.attr("name") == "user[id]" }.map { it.attr("value") }
            }).distinct()
            if (ids.isNotEmpty()) return ids.singleOrNull()?.takeIf(CatalogParser.siteId::matches)?.let { JavDbAccount("id:$it", csrf) }
            if (forms.isEmpty()) return JavDbLibraryReader.accountNames(doc).singleOrNull()?.let { JavDbAccount("name:$it", csrf) }
            val form = forms.singleOrNull() ?: return null
            val fields = form.select("input")
            val email = fields.singleOrNull { it.attr("name") == "user[email]" }?.attr("value")?.trim()?.takeIf {
                Regex("[^\\s@]+@[^\\s@]+\\.[^\\s@]+").matches(it)
            } ?: return null
            return JavDbAccount("email:$email", csrf)
        }

        fun parseCollections(html: String, account: String? = null): List<JavDbCollection> {
            val document = Jsoup.parse(html)
            JavDbLibraryReader.checkPage(document, account)
            val inputs = document.select("input[type=checkbox][data-list-id]")
            require(html.isBlank() || inputs.isNotEmpty()) { "原站清单响应格式无效。" }
            return inputs.map { input ->
                val id = input.attr("data-list-id").takeIf(CatalogParser.siteId::matches)
                    ?: error("原站清单缺少身份。")
                val label = input.closest("label")?.clone() ?: error("原站清单缺少名称。")
                label.select("input, .count, [data-list-count], .jhs-list-item__count").remove()
                label.select("span:not(.list-name)").filter {
                    it.text() != label.text() && it.text().matches(Regex("""[(（]?\s*\d+\s*(?:部(?:影片)?)?\s*[)）]?"""))
                }.forEach { it.remove() }
                val name = label.text().trim()
                require(name.isNotBlank()) { "原站清单缺少名称。" }
                JavDbCollection(id, name, input.hasAttr("checked"), input.hasAttr("disabled"))
            }
        }
    }
}
