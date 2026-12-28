package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

/**
 * Device-local copies of public catalog content. The dispatcher must run one task at a time in order,
 * so a read or write queued after [clear] never sees or revives the cleared entries.
 */
class CatalogCache(
    directory: () -> File,
    private val maxEntries: Int = 160,
    private val maxBytes: Long = 8L * 1024 * 1024,
    private val maxEntryBytes: Int = 512 * 1024,
    private val io: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
) {
    private val root by lazy(directory)
    private val scope = CoroutineScope(SupervisorJob() + io)

    internal suspend fun read(site: String, key: String): CatalogPage? = withContext(io) {
        val target = file(site, key)
        try {
            if (!target.isFile) return@withContext null
            require(target.length() <= maxEntryBytes)
            CatalogCacheCodec.decode(target.readText()).also { target.setLastModified(System.currentTimeMillis()) }
        } catch (_: Exception) {
            target.delete()
            null
        }
    }

    internal fun write(site: String, key: String, page: CatalogPage): Job = scope.launch {
        val target = file(site, key)
        try {
            val bytes = if (page.works.isEmpty() && page.actors.isEmpty()) null
                else CatalogCacheCodec.encode(page).toByteArray().takeIf { it.size <= maxEntryBytes }
            if (bytes == null) {
                target.delete()
                return@launch
            }
            root.mkdirs()
            val pending = File(root, target.name + TEMPORARY)
            pending.writeBytes(bytes)
            Files.move(pending.toPath(), target.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            trim(target)
        } catch (_: Exception) {
            // The cache is optional; the loaded page is already on screen.
        }
    }

    internal fun clear(site: String?): Job = scope.launch {
        try { root.listFiles()?.filter { site == null || it.name.startsWith("$site-") }?.forEach(File::delete) }
        catch (_: Exception) { }
    }

    private fun trim(newest: File) {
        var bytes = newest.length()
        var entries = 1
        val (partial, saved) = root.listFiles().orEmpty().filter { it != newest }.partition { it.name.endsWith(TEMPORARY) }
        partial.forEach(File::delete)
        saved.map { it to it.lastModified() }.sortedByDescending { it.second }.forEach { (file) ->
            bytes += file.length()
            if (++entries > maxEntries || bytes > maxBytes) file.delete()
        }
    }

    // Search text stays out of the file system: only a digest of the request names the entry.
    private fun file(site: String, key: String) = File(root, site + "-" +
        MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) } + ".json")

    private companion object { const val TEMPORARY = ".tmp" }
}

/** An explicit allowlist of public fields. Preview tokens, next pages and every library field are left out. */
internal object CatalogCacheCodec {
    private const val VERSION = 1

    fun encode(page: CatalogPage): String = buildJsonObject {
        put("version", VERSION)
        put("works", page.works.array { work(it, related = true) })
        put("actors", page.actors.array(::actor))
    }.toString()

    fun decode(text: String): CatalogPage {
        val root = Json.parseToJsonElement(text).jsonObject
        require((root["version"] as? JsonPrimitive)?.intOrNull == VERSION)
        return CatalogPage(works = root.list("works", ::work), actors = root.list("actors", ::actor))
    }

    private fun work(item: Work, related: Boolean): JsonObject = buildJsonObject {
        put("id", item.id)
        put("source", item.source.name)
        put("number", item.number)
        put("title", item.title)
        put("url", item.url)
        put("cover", item.cover)
        put("releaseDate", item.releaseDate)
        put("cast", item.cast.array(::actor))
        put("actorNames", item.actorNames.array(::JsonPrimitive))
        put("publicRating", item.publicRating)
        put("votes", item.votes)
        put("subtitle", item.subtitle)
        put("fields", item.fields.array { (label, value) -> buildJsonArray { add(label); add(value) } })
        put("stills", item.stills.array { buildJsonObject { put("url", it.url); put("thumbnail", it.thumbnail) } })
        put("trailer", item.trailer)
        put("magnets", item.magnets.array {
            buildJsonObject {
                put("uri", it.uri)
                put("title", it.title)
                put("metadata", it.metadata)
                put("subtitle", it.subtitle)
                put("seeders", it.seeders)
            }
        })
        if (related) put("related", item.related.array { work(it, related = false) })
        put("eligible", item.eligible)
        put("coverAlternates", item.coverAlternates.array(::JsonPrimitive))
        put("comments", item.comments.array {
            buildJsonObject {
                put("author", it.author)
                put("text", it.text)
                put("date", it.date)
                put("id", it.id)
                put("stars", it.stars)
                put("likes", it.likes)
            }
        })
        put("displayNumber", item.displayNumber)
    }

    private fun work(value: JsonElement): Work = with(value.jsonObject) {
        Work(
            id = text("id"), source = Source.valueOf(text("source")), number = string("number"), title = text("title"),
            url = string("url"), cover = string("cover"), releaseDate = string("releaseDate"),
            cast = list("cast", ::actor), actorNames = list("actorNames") { it.jsonPrimitive.content },
            publicRating = getValue("publicRating").jsonPrimitive.doubleOrNull, votes = number("votes")?.toInt(),
            subtitle = bool("subtitle"),
            fields = list("fields") { pair -> pair.jsonArray.let { it[0].jsonPrimitive.content to it[1].jsonPrimitive.content } },
            stills = list("stills") { Stills(it.jsonObject.text("url"), it.jsonObject.string("thumbnail")) },
            trailer = string("trailer"),
            magnets = list("magnets") {
                val item = it.jsonObject
                Magnet(item.text("uri"), item.text("title"), item.text("metadata"), item.bool("subtitle"),
                    item.number("seeders")?.toInt())
            },
            related = if ("related" in this) list("related", ::work) else emptyList(),
            eligible = bool("eligible"), coverAlternates = list("coverAlternates") { it.jsonPrimitive.content },
            comments = list("comments") {
                val item = it.jsonObject
                Comment(item.text("author"), item.text("text"), item.text("date"), item.string("id"),
                    item.number("stars")?.toInt(), item.number("likes")?.toInt())
            },
            displayNumber = string("displayNumber"),
        )
    }

    private fun actor(item: Actor): JsonObject = buildJsonObject {
        put("id", item.id)
        put("name", item.name)
        put("source", item.source.name)
        put("cover", item.cover)
        put("classification", item.classification)
        put("heightCm", item.heightCm)
        put("cup", item.cup)
    }

    private fun actor(value: JsonElement): Actor = with(value.jsonObject) {
        Actor(text("id"), text("name"), Source.valueOf(text("source")), string("cover"), string("classification"),
            number("heightCm")?.toInt(), string("cup"))
    }

    private fun <T> List<T>.array(encode: (T) -> JsonElement) = JsonArray(map(encode))
    private fun <T> JsonObject.list(key: String, decode: (JsonElement) -> T) = getValue(key).jsonArray.map(decode)
    private fun JsonObject.text(key: String) = requireNotNull(string(key))
}
