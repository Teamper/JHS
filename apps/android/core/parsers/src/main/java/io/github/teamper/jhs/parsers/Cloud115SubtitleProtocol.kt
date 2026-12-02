package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl

data class Cloud115DirectoryFile(val id: String, val name: String, val size: Long?, val sha1: String?)
data class Cloud115DirectoryPage(val files: List<Cloud115DirectoryFile>, val count: Int, val total: Int)
data class Cloud115UploadForm(val target: HttpUrl, val fields: Map<String, String>)

object Cloud115SubtitleProtocol {
    val id = Regex("[0-9]{1,40}")
    private val targetHost = Regex("[a-z0-9-]+\\.oss-[a-z0-9-]+\\.aliyuncs\\.com")
    private val sha1 = Regex("[0-9a-f]{40}")

    fun directory(raw: String, limit: Int): Cloud115DirectoryPage {
        val data = payload(raw)
        require(data["state"] == null || ProviderParser.truth(data["state"])) { "115 目录读取失败。" }
        val rows = data["data"] as? JsonArray ?: error("115 目录响应缺少文件。")
        val total = data.number("count")?.takeIf { it in 0L..Int.MAX_VALUE.toLong() }?.toInt()
            ?: error("115 目录分页无效。")
        require(rows.size <= limit && rows.size <= total) { "115 目录分页无效。" }
        val files = rows.mapNotNull { item ->
            val row = item.objectValue()
            val fileId = row.scalar("fid") ?: return@mapNotNull null
            val name = row.string("n") ?: row.string("file_name")
            require(id.matches(fileId) && !name.isNullOrEmpty()) { "115 目录文件不完整。" }
            Cloud115DirectoryFile(fileId, name, row.number("s") ?: row.number("size"),
                (row.string("sha") ?: row.string("sha1"))?.lowercase(Locale.ROOT)?.takeIf(sha1::matches))
        }
        return Cloud115DirectoryPage(files, rows.size, total)
    }

    fun uploadForm(raw: String): Cloud115UploadForm {
        val data = payload(raw)
        require(data["state"] == null || ProviderParser.truth(data["state"])) { "115 上传初始化失败。" }
        val target = requireNotNull(SessionBoundary.https(data.string("host"))?.takeIf {
            it.port == 443 && targetHost.matches(it.host) && it.encodedPath == "/" && it.query == null && it.fragment == null
        }) { "115 返回的上传目标超出允许范围。" }
        val fields = linkedMapOf(
            "key" to "object", "policy" to "policy", "OSSAccessKeyId" to "accessid",
            "callback" to "callback", "signature" to "signature",
        ).mapValues { (_, key) ->
            requireNotNull(data.string(key)?.takeIf { value -> value.isNotBlank() &&
                value.length <= 16_384 && value.none(Char::isISOControl) }) { "115 上传凭据不完整。" }
        }
        require(!fields.getValue("key").contains("$" + "{")) { "115 上传对象无效。" }
        return Cloud115UploadForm(target, fields)
    }

    fun uploadedId(raw: String): String? {
        val result = payload(raw)
        require(ProviderParser.truth(result["state"])) { "115 上传响应待核实。" }
        val data = result["data"].objectValue()
        return (result.scalar("file_id") ?: result.scalar("fid") ?: data.scalar("file_id") ?: data.scalar("fid"))
            ?.takeIf(id::matches)
    }

    private fun payload(raw: String): JsonObject = try {
        Json.parseToJsonElement(raw) as? JsonObject ?: error("115 响应格式无效。")
    } catch (_: IllegalArgumentException) { error("115 响应格式无效。") }
}
