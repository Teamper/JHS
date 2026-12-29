package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.sharedNumber
import io.github.teamper.jhs.session.AppFailure
import io.github.teamper.jhs.session.JavDbAppException
import io.github.teamper.jhs.session.JavDbAppReader
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.serialization.json.*

private fun malformed(): Nothing = throw JavDbAppException(AppFailure.MALFORMED)
private fun JsonObject.id(): String {
    val value = get("id") as? JsonPrimitive ?: malformed()
    if (!value.isString && value.longOrNull !in 0L..9007199254740991L) malformed()
    return value.content.takeIf(CatalogParser.siteId::matches) ?: malformed()
}

private fun JsonObject.rows(key: String, optional: Boolean = false): List<JsonObject> {
    if (optional && (get(key) == null || get(key) == JsonNull)) return emptyList()
    return (get(key) as? JsonArray ?: malformed()).map { it as? JsonObject ?: malformed() }
}

private fun JsonObject.count(key: String) = (get(key) as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 }
private fun JsonObject.date() = (get("created_at") as? JsonPrimitive)?.contentOrNull.orEmpty()
private val proxyImage = Regex("/[A-Za-z0-9_-]{1,64}/(thumbs|covers|previews|avatars|samples)/.+")
private fun JsonObject.image(key: String): String? {
    val raw = string(key) ?: return null
    val url = SessionBoundary.https(raw) ?: return null
    val media = if (url.host == "jdforrepam.com" && url.port == 443 && proxyImage.matches(url.encodedPath)) {
        // Only restore known image paths. Never send the proxy prefix or its query to the CDN.
        url.newBuilder().host("c0.jdbstatic.com").removePathSegment(0).query(null).fragment(null).build()
    } else url
    return media.takeIf(ProviderParser::mediaAllowed)?.toString()
}
private fun JsonObject.next(page: Int, limit: Int, size: Int): Int? {
    val meta = get("pagination") as? JsonObject ?: this
    val pages = meta.number("total_pages")
    val count = meta.number("total_count")
    val more = when {
        meta["has_next"] == JsonPrimitive(true) -> true
        meta["has_next"] == JsonPrimitive(false) -> false
        "next_page" in meta -> (meta.count("next_page") ?: 0) > page
        pages != null -> page < pages
        count != null -> page * limit < count
        else -> size >= limit
    }
    return (page + 1).takeIf { more && page < 9999 }
}

private val fc2 = Regex("FC2-?(?:PPV-?)?([0-9]+)")
internal fun codeKey(number: String): String = fc2.matchEntire(number)?.let { "FC2-" + it.groupValues[1] }
    ?: number.replace("-", "")

internal class JavDbAppCatalog(private val client: JavDbAppReader) {
    private fun paging(id: String, page: Int, limit: Int): Map<String, String> {
        require(CatalogParser.siteId.matches(id) && page in 1..9999)
        return mapOf("page" to page.toString(), "limit" to limit.toString())
    }

    suspend fun listRelated(id: String, page: Int): DetailBatch<RemoteList> {
        val params = paging(id, page, 20) + ("movie_id" to id)
        val data = client.read("/v1/lists/related", params, false)
        val lists = data.rows("lists")
        val items = lists.map {
            val key = it.id()
            RemoteList(key, it.string("name")?.takeIf(String::isNotBlank) ?: malformed(),
                "https://javdb.com/lists/$key", it.count("movies_count"))
        }.distinctBy(RemoteList::id)
        return DetailBatch(items, data.next(page, 20, lists.size))
    }

    suspend fun listReviews(id: String, page: Int): DetailBatch<Comment> {
        val params = paging(id, page, 10)
        val data = client.read("/v1/movies/$id/reviews", params, false)
        val reviews = data["reviews"] as? JsonArray ?: malformed()
        val items = reviews.mapNotNull { row ->
            if (row == JsonNull) return@mapNotNull null
            val item = row as? JsonObject ?: malformed()
            Comment(item.string("username")?.takeIf(String::isNotBlank) ?: "匿名用户",
                item.string("content").orEmpty(), item.date(),
                if ("id" in item && item["id"] != JsonNull) item.id() else null,
                item.count("score")?.takeIf { it <= 5 }, item.count("likes_count"))
        }.distinctBy(Comment::key)
        // Deleted reviews still occupy slots on the server.
        return DetailBatch(items, data.next(page, 10, reviews.size))
    }

    private suspend fun search(number: String) = client.read("/v2/search",
        mapOf("q" to number, "type" to "movie", "page" to "1", "limit" to "20"), true).rows("movies")

    suspend fun libraryCards(query: CatalogQuery): List<Work> = search(query.text).mapNotNull { movie ->
        if (movie.string("number")?.let(::sharedNumber) != query.text) return@mapNotNull null
        val id = movie.id()
        val covers = listOfNotNull(movie.image("cover_url"), movie.image("thumb_url")).distinct()
        Work(id, query.source, query.text, movie.string("title") ?: query.text, "https://javdb.com/v/$id",
            covers.firstOrNull(), movie.string("release_date"), coverAlternates = covers.drop(1))
    }

    suspend fun resolveMovie(number: String): String? {
        val query = normalizeNumber(number)?.takeIf(::eligibleNumber) ?: return null
        val matches = search(query).mapNotNull { item ->
            val candidate = normalizeNumber(item.string("number")) ?: return@mapNotNull null
            if (codeKey(candidate) == codeKey(query)) candidate to item.id() else null
        }.distinct()
        return (matches.filter { it.first == query }.ifEmpty { matches }).singleOrNull()?.second
    }

    suspend fun getDetail(seed: Work, id: String): Work {
        require(CatalogParser.siteId.matches(id))
        val data = client.read("/v4/movies/$id", emptyMap(), true)
        val movie = if ("movie" in data) data["movie"] as? JsonObject ?: malformed() else data
        if ("id" in movie && movie.id() != id) malformed()
        val number = historyNumber(movie.string("number"))?.takeIf(::eligibleNumber) ?: malformed()
        val expected = normalizeNumber(seed.number)
        if (expected != null && codeKey(expected) != codeKey(number)) malformed()
        val actors = movie.rows("actors", optional = true)
        val names = actors.mapNotNull { it.string("name")?.takeIf(String::isNotBlank) }.distinct()
        val cast = actors.mapNotNull {
            if (it["id"] == null || it["id"] == JsonNull) return@mapNotNull null
            Actor(it.id(), it.string("name")?.takeIf(String::isNotBlank) ?: return@mapNotNull null, Source.JAVDB, it.image("avatar_url"))
        }.distinctBy(Actor::id)
        val stills = movie.rows("preview_images", optional = true).mapNotNull {
            val thumb = it.image("thumb_url")
            Stills(it.image("large_url") ?: thumb ?: return@mapNotNull null, thumb)
        }.distinctBy(Stills::url)
        val covers = (listOfNotNull(movie.image("cover_url"), seed.cover) + seed.coverAlternates).distinct()
        val title = movie.string("title")?.takeIf(String::isNotBlank)
        val original = movie.string("origin_title") ?: movie.string("original_title")
        val release = movie.string("release_date")?.takeIf(String::isNotBlank)
        val fields = buildList {
            add("番号" to (expected ?: number))
            original?.takeIf { it.isNotBlank() && it != title }?.let { add("原名" to it) }
            release?.let { add("发行日期" to it) }
            movie.count("duration")?.takeIf { it > 0 }?.let { add("时长" to "$it 分钟") }
        }
        return seed.copy(
            id = id, url = "https://javdb.com/v/$id", number = expected ?: number,
            eligible = seed.number == null || seed.eligible,
            title = title ?: original ?: seed.title, releaseDate = release ?: seed.releaseDate,
            cast = cast.ifEmpty { seed.cast }, actorNames = names.ifEmpty { seed.actorNames },
            cover = covers.firstOrNull(), coverAlternates = covers.drop(1),
            publicRating = (movie["score"] as? JsonPrimitive)?.doubleOrNull?.takeIf { it in 0.0..5.0 } ?: seed.publicRating,
            fields = fields, stills = stills.ifEmpty { seed.stills },
        )
    }

    suspend fun listMagnets(id: String): List<Magnet> {
        require(CatalogParser.siteId.matches(id))
        val rows = client.read("/v1/movies/$id/magnets", emptyMap(), true).rows("magnets")
        val items = rows.mapNotNull {
            val hash = it.string("hash")?.takeIf(hashPattern::matches) ?: return@mapNotNull null
            val hex = CatalogParser.magnetHash("magnet:?xt=urn:btih:$hash") ?: return@mapNotNull null
            val metadata = buildList {
                if (it.bool("hd") || it.number("hd") == 1L) add("HD")
                (it["size"] as? JsonPrimitive)?.doubleOrNull?.takeIf { size -> size.isFinite() && size > 0 }?.let { size -> add("$size MB") }
                it.count("files_count")?.let { count -> add("$count 个文件") }
                it.date().takeIf(String::isNotBlank)?.let(::add)
            }
            Magnet("magnet:?xt=urn:btih:$hex", it.string("name").orEmpty(), metadata.joinToString(" · "),
                it.bool("cnsub") || it.number("cnsub") == 1L, it.count("seeders"))
        }.distinctBy(Magnet::uri)
        if (rows.isNotEmpty() && items.isEmpty()) malformed()
        return items
    }

    private companion object {
        val hashPattern = Regex("[a-f0-9]{40}|[a-z2-7]{32}", RegexOption.IGNORE_CASE)
    }
}
