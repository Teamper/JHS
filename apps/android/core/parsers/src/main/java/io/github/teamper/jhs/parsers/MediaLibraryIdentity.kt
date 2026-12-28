package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import java.text.Normalizer
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private val mediaCode = Regex(
    """(?<![A-Z0-9])(?:FC2[-_ ]*(?:PPV[-_ ]*)?([0-9]{4,12})|([0-9]{0,4}[A-Z]{2,12})[-_ ]*([0-9]{2,10}[A-Z]?)|([0-9]{6})[-_ ]+([0-9]{2,6}))(?![A-Z0-9])"""
)
private val dash = Regex("[‐‑‒–—―﹘﹣－]")
private val annotations = setOf("CD", "DISC", "PART", "HD", "FHD", "HDR", "HEVC", "AVC", "JAVDB")
private val databaseIds = setOf("imdb", "tmdb", "tvdb", "anidb", "musicbrainz", "tvmaze")
private val mediaId = Regex("[A-Za-z0-9_-]{1,128}")

// Use the configured origin and reverse-proxy path. Never follow a URL supplied by an item.
internal fun mediaItemUrl(server: HttpUrl, jellyfin: Boolean, id: String, serverId: String?): String? {
    if (!server.isHttps || server.username.isNotEmpty() || server.password.isNotEmpty() ||
        server.query != null || server.fragment != null || !mediaId.matches(id)) return null
    val base = server.encodedPath.trimEnd('/')
    val prefix = if (!jellyfin && base.substringAfterLast('/').lowercase() in setOf("emby", "mediabrowser"))
        base.substringBeforeLast('/') else base
    val path = if (jellyfin) "/web/" else "/web/index.html"
    val route = if (jellyfin) "/details" else "!/item"
    val instance = serverId?.takeIf(mediaId::matches)?.let { "&serverId=$it" }.orEmpty()
    return server.newBuilder().encodedPath(prefix + path).fragment("$route?id=$id$instance").build().toString()
}

fun trustedMediaItem(server: HttpUrl, jellyfin: Boolean, url: String): Boolean {
    val params = url.substringAfter("?id=", "")
    val id = params.substringBefore('&')
    val instance = params.substringAfter("&serverId=", "").takeIf { it.isNotEmpty() }
    return url == mediaItemUrl(server, jellyfin, id, instance)
}

private fun canonical(value: String) = Normalizer.normalize(value, Normalizer.Form.NFKC).uppercase().replace(dash, "-")

private fun MatchResult.number(): String? {
    val (fc2, prefix, digits, date, suffix) = destructured
    return when {
        fc2.isNotEmpty() -> "FC2-PPV-$fc2"
        date.isNotEmpty() -> "$date-$suffix"
        prefix in annotations -> null
        else -> "$prefix-$digits"
    }
}

/** A synthetic site key, a bare number and a title are never valid server search terms. */
fun mediaLibraryNumber(raw: String?): String? = raw?.trim()?.takeIf { it.length in 4..64 }
    ?.let { mediaCode.matchEntire(canonical(it))?.number() }

private fun tokens(text: String): List<String> =
    mediaCode.findAll(canonical(text)).mapNotNull { it.number() }.toList()

private fun pathParts(raw: String): List<String> = if ("://" in raw) {
    raw.toHttpUrlOrNull()?.pathSegments.orEmpty().filter(String::isNotBlank)
} else raw.split('/', '\\').filter(String::isNotBlank)

/** Require unambiguous evidence. A directory named after one film can contain a different film. */
internal fun JsonObject.matchesMediaNumber(number: String): Boolean {
    if (bool("IsFolder") || string("MediaType")?.equals("Video", true) == false) return false
    val type = string("Type")
    if (type != null && type !in setOf("Movie", "Video", "Episode", "MusicVideo")) return false
    val paths = (listOfNotNull(string("Path")) +
        this["MediaSources"].arrayValue().mapNotNull { it.objectValue().string("Path") }).map(::pathParts)
    val primary = listOfNotNull(string("Name"), string("OriginalTitle")) + paths.mapNotNull { it.lastOrNull() }
    val providerCodes = this["ProviderIds"].objectValue().mapNotNull { (key, value) ->
        val id = value.stringValue() ?: return@mapNotNull null
        when (key.lowercase()) {
            in databaseIds -> null
            "fc2", "fc2ppv" -> mediaLibraryNumber(id) ?: mediaLibraryNumber("FC2-$id")
            else -> mediaLibraryNumber(id)
        }
    }
    val codes = (primary.flatMap(::tokens) + providerCodes).ifEmpty {
        paths.flatMap { parts ->
            parts.dropLast(1).asReversed().firstNotNullOfOrNull { tokens(it).takeIf(List<String>::isNotEmpty) }.orEmpty()
        }
    }
    return codes.isNotEmpty() && codes.all { it == number }
}
