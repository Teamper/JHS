package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.CloudSessionStatus
import java.net.URLDecoder
import java.util.Locale
import kotlinx.serialization.json.*

data class Ed2kFile(val name: String, val hash: String, val size: Long)
data class RemoteFile115(val id: String, val parent: String, val name: String, val size: Long?, val folder: Boolean)
data class Directory115(val entries: List<RemoteFile115>, val total: Int)

/** Evidence used to correlate a submission with a single task and its output. No URL or token is returned to the UI. */
object CloudDownloadProtocol {
    private val fileLink = Regex("""ed2k://\|file\|([^|]+)\|([0-9]{1,16})\|([a-f0-9]{32})\|/""", RegexOption.IGNORE_CASE)
    private val positiveId = Regex("[1-9][0-9]{0,39}")
    private val job = Regex("[a-zA-Z0-9_-]{1,128}")
    private val hash = Regex("[a-fA-F0-9]{32}|[a-fA-F0-9]{40}")

    fun ed2k(uri: String): Ed2kFile? {
        if (uri.length > 4096 || uri.any(Char::isISOControl)) return null
        val parts = fileLink.matchEntire(uri.trim())?.groupValues ?: return null
        val size = parts[2].toLongOrNull()?.takeIf { it in 1..9_007_199_254_740_991L } ?: return null
        val name = runCatching { URLDecoder.decode(parts[1].replace("+", "%2B"), "UTF-8") }.getOrNull() ?: return null
        if (name.isBlank() || name in setOf(".", "..") || name.any { it.isISOControl() || it in "/\\|\uFFFD" }) return null
        return Ed2kFile(name, parts[3].lowercase(Locale.ROOT), size)
    }

    fun identifier(value: JsonElement?): String? {
        val scalar = value as? JsonPrimitive ?: return null
        if (!scalar.isString && scalar.longOrNull == null) return null
        return scalar.content.takeIf { job.matches(it) && it != "null" }
    }

    fun taskHash(value: JsonElement?) = value.stringValue()?.takeIf(hash::matches)?.lowercase(Locale.ROOT)

    // 115 can omit state on explicit errors. Preserve the duplicate-task guard in
    // ProviderParser and leave malformed or contradictory successes uncertain.
    fun submission(site: String, payload: JsonObject): SubmissionStatus {
        if (site == "one115" && (payload["state"] == null || payload["state"] == JsonNull ||
                payload["state"] == JsonPrimitive("0"))) {
            val explicit = payload["state"] == JsonPrimitive("0") ||
                listOf("errno", "errcode").any { (payload.number(it) ?: 0) > 0 } ||
                ("code" in payload && CloudAccountProtocol.failure(site, payload) in setOf(
                    CloudSessionStatus.AUTH_EXPIRED,
                    CloudSessionStatus.QUOTA,
                    CloudSessionStatus.CHALLENGE,
                    CloudSessionStatus.RATE_LIMITED,
                ))
            if (explicit) return ProviderParser.submission(site, JsonObject(payload + ("state" to JsonPrimitive(false))))
        }
        return ProviderParser.submission(site, payload)
    }

    // The submit endpoint expects the current resolution's typed IDs, never the failed task ID.
    fun submit123(resource: CloudResolution): JsonObject = buildJsonObject {
        putJsonArray("resource_list") {
            addJsonObject {
                put("resource_id", resource.id)
                put("select_file_id", JsonArray(resource.fileIds))
            }
        }
    }

    internal fun taskTarget(row: JsonObject): TaskTarget115 {
        val source = row.string("url")?.trim()?.takeIf(String::isNotBlank)
        val file = source?.let(::ed2k)
        val sourceHash = when {
            source == null -> null
            file != null -> file.hash
            else -> CatalogParser.magnetHash(source).orEmpty() // Invalid source evidence must never count as absent.
        }
        return TaskTarget115(identifier(row["task_id"]), row.scalar("file_id")?.takeIf(positiveId::matches),
            row.scalar("wp_path_id")?.takeIf(Cloud115SubtitleProtocol.id::matches), sourceHash, file?.size)
    }

    private fun payload(raw: String): JsonObject = Json.parseToJsonElement(raw).objectValue().also {
        require(ProviderParser.truth(it["state"])) { "115 文件信息读取失败。" }
    }

    private fun JsonObject.consistent(vararg keys: String): String? {
        val values = keys.filter(::containsKey).map { requireNotNull(scalar(it)) }
        require(values.distinct().size <= 1)
        return values.firstOrNull()
    }

    private fun file(row: JsonObject, account: String): RemoteFile115 {
        require("user_id" !in row || row.scalar("user_id") == account)
        val fid = row.consistent("fid", "file_id")
        val folder = fid == null || row.scalar("file_category") == "0" ||
            listOf("is_dir", "is_folder").any { it in row && row.scalar(it) !in setOf("0", "false") }
        val id = requireNotNull((fid ?: row.scalar("cid"))?.takeIf(positiveId::matches))
        val parent = if (folder) row.consistent("pid", "parent_id") else row.consistent("pid", "parent_id", "cid", "category_id")
        require(parent != null && parent != id && Cloud115SubtitleProtocol.id.matches(parent))
        val name = requireNotNull(row.consistent("n", "file_name")?.takeIf(String::isNotBlank))
        val size = row.consistent("s", "size", "file_size")?.toLongOrNull()
        return RemoteFile115(id, parent, name, size, folder)
    }

    fun details(raw: String, expectedId: String, account: String): RemoteFile115 {
        val data = payload(raw)["data"]
        val row = when (data) {
            is JsonArray -> data.singleOrNull()
            is JsonObject -> if ("file_id" in data || "fid" in data) data else data.values.singleOrNull()
            else -> null
        }
        return file(row.objectValue(), account).also { require(it.id == expectedId) }
    }

    fun directory(raw: String, expectedId: String, account: String): Directory115 {
        val json = payload(raw)
        val total = requireNotNull(json.number("count")?.takeIf { it in 0..1000 }).toInt()
        val rows = requireNotNull(json["data"] as? JsonArray)
        require(rows.size <= 100 && rows.size <= total)
        if ("path" in json) require(json["path"].arrayValue().lastOrNull().objectValue().scalar("cid") == expectedId)
        return Directory115(rows.map { value ->
            file(value.objectValue(), account).also { require(it.parent == expectedId) }
        }, total)
    }
}
