package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
import org.jsoup.Jsoup

enum class SubmissionStatus { ACCEPTED, REJECTED, UNKNOWN }
data class CloudResolution(val id: JsonPrimitive, val fileIds: List<JsonPrimitive>)

object ProviderParser {
    val videoSuffix = Regex("\\.(mp4|mkv|avi|mov|flv|wmv|ts|m2ts)$", RegexOption.IGNORE_CASE)
    val mediaDomains = setOf(
        "javdb.com", "jdbstatic.com", "123av.com", "123av.me",
        "dmm.co.jp", "dmm.com", "dmmgames.com", "dmm-extension.com", "mgstage.com",
        "javstore.net", "imagebam.com", "pixhost.to", "imgbox.com", "imagetwist.com", "imgspice.com",
        "javfree.me", "fc2.com", "fc2ppvdb.com", "projectjav.com", "javtrailers.com",
    )
    fun mediaAllowed(url: HttpUrl) = url.port == 443 &&
        mediaDomains.any { url.host == it || url.host.endsWith(".$it") }

    fun titleTranslation(text: String): String {
        val content = Json.parseToJsonElement(text)
        val direct = content.objectValue().string("translation")
        if (!direct.isNullOrBlank()) return direct
        val value = content.arrayValue().firstOrNull().arrayValue().mapNotNull { it.arrayValue().firstOrNull().stringValue() }.joinToString("")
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

    fun longImages(html: String, base: HttpUrl, number: String): List<Stills> {
        val doc = Jsoup.parse(html, base.toString())
        val identity = compact(number)
        val title = compact(doc.selectFirst("h1, h2, .entry-title")?.text().orEmpty())
        val baseIdentity = compact(base.encodedPath)
        val scoped = identity.isNotEmpty() && (title.contains(identity) || baseIdentity.contains(identity))
        val stills = doc.select("a[href], img[src]")
            .mapNotNull { node ->
                var raw = node.attr(if (node.tagName() == "img") "src" else "href")
                if (base.host.endsWith("javstore.net") && raw.startsWith("http://") &&
                    runCatching { URI(raw).host.orEmpty().endsWith(".javstore.net") || URI(raw).host == "javstore.net" }.getOrDefault(false)) {
                    raw = "https://" + raw.removePrefix("http://")
                }
                val url = CatalogParser.link(raw, base)?.takeIf(::mediaAllowed) ?: return@mapNotNull null
                val path = url.encodedPath
                if (!Regex("\\.(jpe?g|webp|png)$", RegexOption.IGNORE_CASE).containsMatchIn(path)) return@mapNotNull null
                if (!scoped && !compact(path + node.attr("title")).contains(identity)) return@mapNotNull null
                val thumbnail = if (node.tagName() == "img") url.toString()
                    else CatalogParser.link(node.selectFirst("img")?.attr("src"), base)?.toString()
                val resolved = url.newBuilder().encodedPath(path.replace(Regex("\\.th(?=\\.)"), "")).build()
                Stills(resolved.toString(), thumbnail)
            }
        return stills.distinctBy(Stills::url).take(36)
    }

    fun externalMagnets(html: String, base: HttpUrl): List<Magnet> = Jsoup.parse(html, base.toString())
        .select("a[href^=magnet:]").mapNotNull(CatalogParser::magnet).distinctBy { CatalogParser.magnetHash(it.uri) }

    fun cloudTasks(site: String, content: String): List<CloudTask> {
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
            val id = row.scalar(if (site == "one115") "info_hash" else "task_id") ?: error("云盘任务缺少标识。")
            val state = row.scalar("status").orEmpty()
            val label = if (site == "one115") mapOf("0" to "等待", "1" to "下载中", "2" to "完成", "-1" to "失败")
                else mapOf("0" to "排队中", "1" to "下载中", "2" to "已完成", "3" to "失败")
            CloudTask(id, row.string("name").orEmpty(), label[state] ?: state,
                if (site == "one115") id.lowercase(java.util.Locale.ROOT) else row.scalar("resource_id") ?: row.scalar("resourceId"))
        }
    }

    fun resolve123(payload: JsonObject): CloudResolution {
        require(payload.number("code") == 0L)
        val item = payload["data"].objectValue()["list"].arrayValue().firstOrNull().objectValue()
        val id = item["id"] as? JsonPrimitive ?: error("123 未返回资源标识。")
        val files = item["files"] as? JsonArray ?: error("123 未返回文件。")
        val selected = files.map { row -> row.objectValue()["id"] as? JsonPrimitive ?: error("123 文件标识无效。") }
        require(id != JsonNull && selected.isNotEmpty() && selected.none { it == JsonNull }) { "123 未返回离线资源文件。" }
        return CloudResolution(id, selected)
    }

    fun submission(site: String, payload: JsonObject): SubmissionStatus {
        if (site == "one115") return when (payload["state"]) {
            JsonPrimitive(true), JsonPrimitive(1) -> SubmissionStatus.ACCEPTED
            JsonPrimitive(false), JsonPrimitive(0) -> SubmissionStatus.REJECTED
            else -> SubmissionStatus.UNKNOWN
        }
        require(site == "pan123")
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

    fun mediaItems(content: String, work: String, server: HttpUrl): List<MediaHit> {
        val json = Json.parseToJsonElement(content).objectValue()
        val numbers = compact(work)
        val items = json["Items"] as? JsonArray ?: error("媒体库响应缺少 Items。")
        return items.mapNotNull { item ->
            val row = item.objectValue()
            val id = row.string("Id")?.takeIf { Regex("[A-Za-z0-9_-]{1,128}").matches(it) } ?: return@mapNotNull null
            val values = listOfNotNull(row.string("Name"), row.string("OriginalTitle"), row.string("Path")) +
                row["ProviderIds"].objectValue().values.mapNotNull { it.stringValue() }
            if (values.none { matchesWork(it, numbers) }) return@mapNotNull null
            val url = server.newBuilder().addPathSegment("web").addPathSegment("index.html").fragment("!/details?id=$id").build()
            MediaHit(row.string("Name") ?: work, url.toString())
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
        document.select(".review-item, .comment-item, .review-list .item").mapNotNull {
            val body = it.selectFirst(".review-content, .comment-content, .content")?.text()?.takeIf(String::isNotBlank)
                ?: return@mapNotNull null
            Comment(it.selectFirst(".username, .author, .name")?.text().orEmpty(), body,
                it.selectFirst("time, .meta, .date")?.text().orEmpty())
        }

    internal fun truth(value: JsonElement?) = value == JsonPrimitive(true) || value == JsonPrimitive(1)
    private fun compact(value: String) = value.uppercase(java.util.Locale.ROOT).replace(Regex("[^A-Z0-9]"), "")
    private fun matchesWork(value: String, compactWork: String): Boolean {
        if (compactWork.isEmpty()) return false
        val code = compact(value)
        return Regex(Regex.escape(compactWork) + "(?![0-9])").containsMatchIn(code)
    }
}

internal fun JsonObject.scalar(name: String): String? =
    (get(name) as? JsonPrimitive)?.takeUnless { it == JsonNull }?.content

interface MediaRepository {
    suspend fun dmm(work: Work): String?
    suspend fun longImages(work: Work): List<Stills>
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

    override suspend fun longImages(work: Work): List<Stills> {
        val number = work.number ?: return emptyList()
        val providers = listOf(
            base("https://javstore.net/search").newBuilder().addQueryParameter("q", number).build(),
            base("https://projectjav.com/").newBuilder().addQueryParameter("searchTerm", number).build(),
            base("https://javfree.me/search/").newBuilder().addPathSegment(number).build(),
        )
        val key = number.lowercase().replace(Regex("[^a-z0-9]"), "")
        var failure: Exception? = null
        for (url in providers) {
            try {
                val html = publicPage(url).text
                val doc = Jsoup.parse(html, url.toString())
                val links = doc.select("a[href]").mapNotNull {
                    val next = CatalogParser.link(it.attr("href"), url, true) ?: return@mapNotNull null
                    val identity = it.text() + " " + next.encodedPath
                    if (next.encodedPath != url.encodedPath &&
                        identity.lowercase().replace(Regex("[^a-z0-9]"), "").contains(key)) next else null
                }.distinct().take(5)
                for (item in links) {
                    val images = ProviderParser.longImages(publicPage(item).text, item, number)
                    if (images.isNotEmpty()) return images
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { failure = error }
        }
        failure?.let { throw it }
        return emptyList()
    }

    override suspend fun magnets(source: String, number: String): List<Magnet> {
        val url = when (source) {
            "BTSOW" -> base("https://so2.btsow.top/search").newBuilder().addQueryParameter("key", number).build()
            "Sukebei" -> base("https://sukebei.nyaa.si/").newBuilder().addQueryParameter("f", "0").addQueryParameter("c", "0_0").addQueryParameter("q", number).build()
            "U9A9" -> base("https://u9a9.com/").newBuilder().addQueryParameter("type", "2").addQueryParameter("search", number).build()
            else -> base("https://u3c3.com/").newBuilder().addQueryParameter("search2", "a8lr16lo").addQueryParameter("search", number).build()
        }
        return ProviderParser.externalMagnets(publicPage(url).text, url)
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
        require(apiKey.isNotBlank()) { "请填写媒体库 API 密钥。" }
        val address = server.newBuilder().encodedPath(server.encodedPath.trimEnd('/') + "/").build()
        val builder = address.newBuilder()
        if (number == null) builder.addPathSegment("System").addPathSegment("Info")
        else {
            builder.addPathSegment("Items")
            builder.addQueryParameter(if (jellyfin) "searchTerm" else "SearchTerm", number)
            builder.addQueryParameter(if (jellyfin) "recursive" else "Recursive", "true")
            builder.addQueryParameter(if (jellyfin) "limit" else "Limit", "50")
            builder.addQueryParameter(if (jellyfin) "fields" else "Fields", "Path,OriginalTitle,ProviderIds")
        }
        val url = builder.build()
        val result = http.request(url, { SessionBoundary.sameOrigin(it, address) && it.encodedPath.startsWith(address.encodedPath) },
            headers = mapOf("X-Emby-Token" to apiKey)).requireSuccess()
        return if (number == null) emptyList() else ProviderParser.mediaItems(result.text, number, address)
    }

    private fun isDmm(url: HttpUrl) = url.host.endsWith(".dmm.co.jp") || url.host.endsWith(".dmm.com")
    private fun base(url: String) = requireNotNull(SessionBoundary.https(url))
    private suspend fun publicPage(url: HttpUrl, limit: Int = 3 * 1024 * 1024) =
        http.request(url, { SessionBoundary.sameOrigin(it, url) }, limit = limit).requireSuccess()
}
