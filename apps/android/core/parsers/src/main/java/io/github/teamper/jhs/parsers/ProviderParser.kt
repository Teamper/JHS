package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
import org.jsoup.Jsoup

enum class SubmissionStatus { ACCEPTED, REJECTED, UNKNOWN }
data class CloudResolution(val id: JsonPrimitive, val fileIds: List<JsonPrimitive>)

object ProviderParser {
    val videoSuffix = Regex("\\.(mp4|mkv|avi|mov|flv|wmv|ts|m2ts|webm|m4v|mpg|mpeg|rmvb|vob)$", RegexOption.IGNORE_CASE)
    fun mediaAllowed(url: HttpUrl) = SessionBoundary.mediaAllowed(url)

    fun titleTranslation(text: String): String {
        val content = Json.parseToJsonElement(text)
        val response = content.objectValue()
        require(response["error"] == null || response["error"] == JsonNull) { "翻译服务返回错误。" }
        val direct = response.string("translation")
        if (!direct.isNullOrBlank()) return direct
        val value = content.arrayValue().firstOrNull().arrayValue().joinToString("") {
            requireNotNull(it.arrayValue().firstOrNull().stringValue()) { "翻译服务返回格式无效。" }
        }
        require(value.isNotBlank()) { "翻译服务返回格式无效。" }
        return value
    }

    fun dmmPreview(html: String, url: HttpUrl): String? {
        val doc = Jsoup.parse(html, url.toString())
        val node = doc.selectFirst("[data-video-url], video source[src], video[src]")
        return CatalogParser.link(node?.attr("data-video-url")?.ifBlank { node.attr("src") }, url)?.toString()
            ?: dmmPlayerSources(html, url).firstOrNull()
    }

    fun dmmPlayerSources(html: String, base: HttpUrl): List<String> {
        val arguments = Regex("""const\s+args\s*=\s*(\{[^\n]+\});""").find(html)?.groupValues?.get(1)
        val declared = arguments?.let { runCatching { Json.parseToJsonElement(it).objectValue() }.getOrNull() }
            ?.get("bitrates").arrayValue().mapNotNull { it.objectValue().string("src") }
        val found = Regex("""["'](https://[^"' ]+\.(?:mp4|m3u8)(?:\?[^"' ]*)?)["']""", RegexOption.IGNORE_CASE)
            .findAll(html.replace("\\/", "/").replace("&amp;", "&"))
            .map { it.groupValues[1] }.toList()
        val sources = (declared + found).mapNotNull { CatalogParser.link(it, base)?.takeIf(::mediaAllowed) }
        return sources.sortedByDescending { Regex("(?<!\\d)(?:2160|1080|720|480)(?!\\d)").find(it.toString())?.value?.toInt() ?: 0 }
            .map(HttpUrl::toString).distinct()
    }

    fun longImages(html: String, base: HttpUrl, number: String): List<Stills> =
        SheetParser.images(html, base, number).filter { it.confidence == MatchConfidence.CONFIRMED }.map { Stills(it.url.toString()) }

    fun externalMagnets(html: String, base: HttpUrl, number: String? = null): List<Magnet> {
        val doc = Jsoup.parse(html, base.toString())
        check(doc.selectFirst("#challenge-form, #cf-challenge-running") == null && !doc.title().contains("Just a moment", true))
        val rows = when (base.host) {
            "so2.btsow.top" -> {
                val app = requireNotNull(doc.getElementById("app"))
                require("磁力搜索结果" in app.selectFirst("h4")?.text().orEmpty() &&
                    doc.selectFirst("form[action=/search] input[name=key]") != null)
                app.select("a[href*=/hash/]").mapNotNull { CatalogParser.btsowMagnet(it, base) }.also {
                    require(it.isNotEmpty() || app.selectFirst(".card2") == null)
                }
            }
            "sukebei.nyaa.si", "u9a9.com", "u3c3.com", "www.u3c3.com" -> {
                // An unrelated landing page or a changed layout must stay retryable.
                val tables = doc.select("table.torrent-list")
                require(tables.isNotEmpty() || noMagnets.containsMatchIn(doc.text()))
                val candidates = tables.select("tbody tr").filterNot { "置顶" in it.text() || "置頂" in it.text() }
                candidates.mapNotNull { row ->
                    // Category links and comment counters can have a title attribute of their own.
                    val entry = row.select("td:nth-child(2) a:not(.comments)").firstOrNull { link ->
                        val url = CatalogParser.link(link.attr("href"), base, sameOrigin = true)
                        when (base.host) {
                            "sukebei.nyaa.si" -> url != null && url.fragment == null && sukebeiPath.matches(url.encodedPath)
                            "u9a9.com" -> !link.hasAttr("href") || url != null && url.fragment == null
                            else -> url != null && url.fragment == null && url.encodedPath == "/view" && !url.queryParameter("id").isNullOrBlank()
                        }
                    } ?: return@mapNotNull null
                    val title = entry.attr("title").trim().ifBlank { entry.text() }.ifBlank { return@mapNotNull null }
                    val link = row.selectFirst("td:nth-child(3) a[href^=magnet:]") ?: return@mapNotNull null
                    CatalogParser.magnet(link, title)
                }.also { parsed ->
                    require(parsed.isNotEmpty() || candidates.none { it.selectFirst("a[href^=magnet:]") != null })
                }
            }
            else -> doc.select("a[href^=magnet:]").mapNotNull { CatalogParser.magnet(it) }
        }
        val query = number?.let { code ->
            val fc2 = fc2Number.matchEntire(code)?.groupValues?.get(1)
            val pattern = if (fc2 != null) "FC2[-_. ]*(?:PPV[-_. ]*)?$fc2"
                else code.split(Regex("[-_. ]+")).joinToString("[-_. ]*") { Regex.escape(it) }
            Regex("(?<![a-z0-9])$pattern(?![a-z0-9])", RegexOption.IGNORE_CASE)
        }
        return rows.filter { query == null || query.containsMatchIn(it.title) }.distinctBy { CatalogParser.magnetHash(it.uri) }
    }

    private val sukebeiPath = Regex("/view/[0-9]+/?")
    private val noMagnets = Regex("No (?:results|torrents) found|暂无数据|找不到结果|沒有結果|没有结果", RegexOption.IGNORE_CASE)
    private val fc2Number = Regex("FC2[-_ ]*(?:PPV[-_ ]*)?([0-9]+)", RegexOption.IGNORE_CASE)

    // U3C3 publishes a changing search form value. Read only a literal, never evaluate page scripts.
    private val searchValue = Regex("""(?m)^\s*var\s+nmefafej\s*=\s*["']([a-zA-Z0-9_-]{1,64})["']\s*;?\s*$""")
    internal fun u3c3SearchValue(html: String): String {
        val scripts = Jsoup.parse(html).select("script:not([src])").map { it.data() }
        return scripts.filter { "function search21" in it }.mapNotNull { searchValue.find(it)?.groupValues?.get(1) }.single()
    }

    fun cloudTasks(site: String, content: String): List<CloudTask> {
        require(site == "one115" || site == "pan123")
        val json = Json.parseToJsonElement(content).objectValue()
        val rows = if (site == "one115") {
            require(truth(json["state"])) { "请先连接 115 云盘会话。" }
            json["tasks"]
        } else {
            require(json.number("code") == 0L) { "请先连接 123 云盘会话。" }
            json["data"].objectValue()["list"]
        } as? JsonArray ?: error("云盘任务列表格式无效。")
        return rows.map { value ->
            val row = value.objectValue()
            val target = if (site == "one115") CloudDownloadProtocol.taskTarget(row) else null
            val infoHash = CloudDownloadProtocol.taskHash(row["info_hash"])
            val id = (if (target != null) infoHash ?: target.taskId ?: target.sourceHash?.takeIf(String::isNotBlank)
                else CloudDownloadProtocol.identifier(row["task_id"]))
                ?: error("云盘任务缺少标识。")
            val state = row.scalar("status").orEmpty()
            val label = if (site == "one115") mapOf("0" to "等待", "1" to "下载中", "2" to "完成", "-1" to "失败")
                else mapOf("0" to "排队中", "1" to "下载中", "2" to "已完成", "3" to "失败")
            val reported = row[if (site == "one115") "percentDone" else "progress"]
            val progress = when {
                state == "0" -> DownloadState.SUBMITTED
                state == "1" -> DownloadState.DOWNLOADING
                state == "2" && (reported == null || (reported as? JsonPrimitive)?.doubleOrNull == 100.0) -> DownloadState.COMPLETED
                state == (if (site == "one115") "-1" else "3") -> DownloadState.FAILED
                else -> DownloadState.PENDING
            }
            val resource = if (target != null) infoHash else {
                val ids = listOfNotNull(row["resource_id"], row["resourceId"]).filterNot { it == JsonNull }
                    .map { requireNotNull(CloudDownloadProtocol.identifier(it)) }.distinct()
                require(ids.size <= 1) { "123 任务资源标识冲突。" }
                ids.singleOrNull()
            }
            CloudTask(id, row.string("name").orEmpty(), label[state]?.takeIf { progress != DownloadState.PENDING } ?: "待核实",
                resource, progress, target)
        }
    }

    fun resolve123(payload: JsonObject): CloudResolution {
        require(payload.number("code") == 0L) { "123 云盘请求失败，请检查登录状态。" }
        val item = payload["data"].objectValue()["list"].arrayValue().singleOrNull().objectValue()
        val id = item["id"] as? JsonPrimitive ?: error("123 未返回资源标识。")
        val files = item["files"] as? JsonArray ?: error("123 未返回文件。")
        val selected = files.map { row -> row.objectValue()["id"] as? JsonPrimitive ?: error("123 文件标识无效。") }
        require(CloudDownloadProtocol.identifier(id) != null && selected.isNotEmpty() &&
            selected.map { requireNotNull(CloudDownloadProtocol.identifier(it)) }.distinct().size == selected.size
        ) { "123 未返回离线资源文件。" }
        return CloudResolution(id, selected)
    }

    fun submission(site: String, payload: JsonObject): SubmissionStatus {
        require(site == "one115" || site == "pan123")
        val message = listOf("error_msg", "error", "msg", "message").mapNotNull(payload::string).joinToString(" ")
        if (Regex("任务已?经?存在|任务重复|重复.*任务|task (already )?exists|duplicate .*task", RegexOption.IGNORE_CASE)
                .containsMatchIn(message)) return SubmissionStatus.UNKNOWN
        if (site == "one115") {
            val codes = listOfNotNull(payload.scalar("errcode"), payload.scalar("errno"), payload.scalar("code"))
            if (codes.any { it in setOf("10008", "TASK_EXISTS", "DUPLICATE_TASK") }) return SubmissionStatus.UNKNOWN
            return when (payload["state"]) {
                JsonPrimitive(true), JsonPrimitive(1) -> if (codes.any { it.toLongOrNull() != 0L }) SubmissionStatus.UNKNOWN
                    else SubmissionStatus.ACCEPTED
                JsonPrimitive(false), JsonPrimitive(0) -> SubmissionStatus.REJECTED
                else -> SubmissionStatus.UNKNOWN
            }
        }
        return when (payload.number("code")) {
            0L -> SubmissionStatus.ACCEPTED
            null -> SubmissionStatus.UNKNOWN
            else -> SubmissionStatus.REJECTED
        }
    }

    fun files115(content: String, work: String): List<CloudFile> {
        val response = Json.parseToJsonElement(content).objectValue()
        require(response["state"] == null || truth(response["state"])) { "115 文件查询失败，请检查连接。" }
        val rows = response["data"] as? JsonArray ?: error("115 文件查询格式无效。")
        val compactNumber = compact(work)
        return rows.mapNotNull { item ->
            val row = item.objectValue()
            val title = row.string("n") ?: row.string("file_name") ?: return@mapNotNull null
            val id = row.scalar("fid")?.takeIf(Cloud115SubtitleProtocol.id::matches) ?: return@mapNotNull null
            if (!videoSuffix.containsMatchIn(title) || !matchesWork(title, compactNumber)) return@mapNotNull null
            val folder = (row.scalar("pid") ?: row.scalar("cid"))?.takeIf(Cloud115SubtitleProtocol.id::matches)
            CloudFile(id, title, row.string("pc") ?: row.string("pick_code"), row.number("s") ?: row.number("size"), folder)
        }
    }

    fun mediaItems(content: String, work: String, server: HttpUrl, jellyfin: Boolean = false): List<MediaHit> {
        if (!server.isHttps || server.username.isNotEmpty() || server.password.isNotEmpty() ||
            server.query != null || server.fragment != null) return emptyList()
        val number = mediaLibraryNumber(work) ?: return emptyList()
        val json = Json.parseToJsonElement(content).objectValue()
        val items = json["Items"] as? JsonArray ?: error("媒体库响应缺少 Items。")
        return items.mapNotNull { item ->
            val row = item.objectValue()
            val id = row.string("Id") ?: return@mapNotNull null
            if (!row.matchesMediaNumber(number)) return@mapNotNull null
            val url = mediaItemUrl(server, jellyfin, id, row.string("ServerId")) ?: return@mapNotNull null
            MediaHit(row.string("Name") ?: work, url)
        }.distinctBy(MediaHit::url)
    }

    fun subtitles(html: String, base: HttpUrl, work: String): List<Subtitle> {
        val doc = Jsoup.parse(html, base.toString())
        val normalized = compact(work)
        return doc.select("a[href]").mapNotNull { node ->
            val target = CatalogParser.link(node.attr("href"), base, true) ?: return@mapNotNull null
            val name = node.text().ifBlank { target.pathSegments.last() }
            val relevant = matchesWork(name, normalized) || matchesWork(target.encodedPath, normalized)
            if (!relevant || !Regex("(?:/subs/|/subtitles/)").containsMatchIn(target.encodedPath)) return@mapNotNull null
            Subtitle(name, target.toString())
        }.distinctBy(Subtitle::url).take(12)
    }

    fun comments(html: String, base: HttpUrl): List<Comment> = comments(Jsoup.parse(html, base.toString()))

    internal fun comments(document: org.jsoup.nodes.Document): List<Comment> =
        JavDbTabs.comments(document)

    internal fun truth(value: JsonElement?) = value == JsonPrimitive(true) || value == JsonPrimitive(1)
    private fun compact(value: String) = value.uppercase(java.util.Locale.ROOT).replace(Regex("[^A-Z0-9]"), "")
    private fun matchesWork(value: String, compactWork: String): Boolean {
        if (compactWork.isEmpty()) return false
        val code = compact(value)
        return Regex(Regex.escape(compactWork) + "(?![0-9])").containsMatchIn(code)
    }
}

fun JsonObject.scalar(name: String): String? =
    (get(name) as? JsonPrimitive)?.takeUnless { it == JsonNull }?.content

interface MediaRepository {
    suspend fun dmm(work: Work): String?
    suspend fun sheets(source: SheetSource, number: String, refresh: Boolean): List<SheetMatch>
    suspend fun magnets(source: String, number: String): List<Magnet>
    suspend fun subtitles(number: String): List<Subtitle>
    suspend fun download(subtitle: Subtitle): SubtitleAsset
    suspend fun searchServer(raw: String, apiKey: String, number: String?, jellyfin: Boolean): List<MediaHit>
}

class MediaService(private val http: JhsHttp) : MediaRepository {
    override suspend fun dmm(work: Work): String? {
        val number = work.number ?: return null
        val url = base("https://www.dmm.co.jp/search/=/").newBuilder().addPathSegment("searchstr=$number").build()
        val html = publicPage(url).text
        ProviderParser.dmmPreview(html, url)?.let { return it }
        val doc = Jsoup.parse(html, url.toString())
        val compact = number.lowercase(java.util.Locale.ROOT).replace("-", "")
        val candidate = doc.select("a[href]").mapNotNull { CatalogParser.link(it.attr("href"), url) }
            .firstOrNull { isDmm(it) && it.encodedPath.lowercase().replace("-", "").contains(compact) &&
                "detail" in it.encodedPath } ?: return null
        val detail = publicPage(candidate).text
        ProviderParser.dmmPreview(detail, candidate)?.let { return it }
        val player = Jsoup.parse(detail, candidate.toString()).select("iframe[src], [data-player-url]").mapNotNull {
            CatalogParser.link(it.attr(if (it.tagName() == "iframe") "src" else "data-player-url"), candidate)
        }.firstOrNull { isDmm(it) && (it.encodedPath.contains("player") || it.encodedPath.contains("sample")) } ?: return null
        return ProviderParser.dmmPreview(publicPage(player).text, player)
    }

    private val lookup = SheetLookup(::sheetPage)

    private suspend fun sheetPage(start: HttpUrl): SheetPage {
        val provider = SheetSource.entries.firstOrNull { start.belongsTo(it.domain) }
        fun allowed(url: HttpUrl): Boolean = url.isHttps && url.port == 443 && when {
            provider != null -> url.belongsTo(provider.domain)
            else -> start.host in SheetParser.viewers && url.host in SheetParser.viewers &&
                url.pathSegments.first() == start.pathSegments.first()
        }
        var url = start
        val seen = mutableSetOf<HttpUrl>()
        repeat(5) {
            check(seen.add(url)) { "长图来源重定向循环。" }
            val response = http.request(url, ::allowed)
            if (response.code !in setOf(301, 302, 303, 307, 308)) {
                check(allowed(response.url))
                return SheetPage(response.url, response.requireSuccess().text)
            }
            url = CatalogParser.link(response.headers["Location"], url)?.takeIf(::allowed)
                ?: error("长图来源重定向无效。")
        }
        error("长图来源重定向次数超出限制。")
    }

    override suspend fun sheets(source: SheetSource, number: String, refresh: Boolean) = lookup.load(source, number, refresh)

    override suspend fun magnets(source: String, number: String): List<Magnet> = withContext(Dispatchers.Default) {
        val url = when (source) {
            "BTSOW" -> base("https://so2.btsow.top/search").newBuilder().addQueryParameter("key", number).build()
            "Sukebei" -> base("https://sukebei.nyaa.si/").newBuilder().addQueryParameter("f", "0").addQueryParameter("c", "0_0").addQueryParameter("q", number).build()
            "U9A9" -> base("https://u9a9.com/").newBuilder().addQueryParameter("type", "2").addQueryParameter("search", number).build()
            "U3C3" -> {
                val home = base("https://www.u3c3.com/")
                val value = ProviderParser.u3c3SearchValue(publicPage(home).text)
                home.newBuilder().addQueryParameter("search2", value).addQueryParameter("search", number).build()
            }
            else -> error("未知的磁力来源。")
        }
        val page = if (source == "U3C3") http.request(url, { SessionBoundary.sameOrigin(it, url) },
            headers = mapOf("Referer" to "https://www.u3c3.com/")).requireSuccess() else publicPage(url)
        ProviderParser.externalMagnets(page.text, url, number)
    }

    override suspend fun subtitles(number: String): List<Subtitle> {
        val url = base("https://www.subtitlecat.com/index.php").newBuilder().addQueryParameter("search", number).build()
        val search = ProviderParser.subtitles(publicPage(url).text, url, number)
        val downloads = mutableListOf<Subtitle>()
        for (item in search.take(4)) {
            val link = base(item.url)
            if (SubtitleFormat.extension(link) != null) downloads += item
            else if (link.encodedPath.endsWith(".html", ignoreCase = true)) {
                downloads += ProviderParser.subtitles(publicPage(link).text, link, number).filter { SubtitleFormat.extension(base(it.url)) != null }
            }
        }
        return downloads.distinctBy(Subtitle::url)
    }

    override suspend fun download(subtitle: Subtitle): SubtitleAsset {
        val url = SessionBoundary.publicUrl(subtitle.url, setOf("www.subtitlecat.com", "subtitlecat.com"))
            ?: error("字幕地址超出来源范围。")
        val extension = SubtitleFormat.extension(url) ?: error("字幕格式不支持。")
        val response = publicPage(url, SubtitleFormat.maxBytes)
        return SubtitleFormat.parse(extension, response.bytes, response.headers["Content-Type"])
    }

    override suspend fun searchServer(raw: String, apiKey: String, number: String?, jellyfin: Boolean): List<MediaHit> {
        val server = SessionBoundary.https(raw)?.takeIf { it.query == null && it.fragment == null }
            ?: error("媒体库需要已配置的 HTTPS 地址。")
        require(apiKey.length in 1..4096 && apiKey.all { it in '!'..'~' && it != '"' && it != '\\' }) {
            "请检查媒体库 API 密钥格式。"
        }
        val address = server.newBuilder().encodedPath(server.encodedPath.trimEnd('/') + "/").build()
        val builder = address.newBuilder()
        if (number == null) builder.addPathSegment("System").addPathSegment("Info")
        else {
            builder.addPathSegment("Items")
            val term = mediaLibraryNumber(number) ?: return emptyList()
            builder.addQueryParameter(if (jellyfin) "searchTerm" else "SearchTerm", term)
            builder.addQueryParameter(if (jellyfin) "recursive" else "Recursive", "true")
            builder.addQueryParameter(if (jellyfin) "limit" else "Limit", "50")
            builder.addQueryParameter(if (jellyfin) "fields" else "Fields", "Path,OriginalTitle,ProviderIds,MediaSources")
        }
        val url = builder.build()
        val auth = if (jellyfin) mapOf("Authorization" to "MediaBrowser Token=\"$apiKey\"")
            else mapOf("X-Emby-Token" to apiKey)
        val result = http.request(url, { SessionBoundary.sameOrigin(it, address) && it.encodedPath.startsWith(address.encodedPath) },
            headers = auth).requireSuccess()
        return if (number == null) emptyList() else kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            ProviderParser.mediaItems(result.text, number, address, jellyfin)
        }
    }

    private fun isDmm(url: HttpUrl) = url.host.endsWith(".dmm.co.jp") || url.host.endsWith(".dmm.com")
    private fun base(url: String) = requireNotNull(SessionBoundary.https(url))
    private suspend fun publicPage(url: HttpUrl, limit: Int = 3 * 1024 * 1024) =
        http.request(url, { SessionBoundary.sameOrigin(it, url) }, limit = limit).requireSuccess()
}
