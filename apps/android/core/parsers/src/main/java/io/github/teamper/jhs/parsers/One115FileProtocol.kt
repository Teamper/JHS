package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.serialization.json.*
import okhttp3.HttpUrl

data class One115Row(val id: String, val name: String, val directory: Boolean, val size: Long?, val sha: String?, val pickCode: String?)
data class One115Page(val rows: List<One115Row>, val total: Int)

object One115FileProtocol {
    const val DIRECTORY = "JHS-同步"
    private val id = Regex("[1-9][0-9]{0,39}")
    private fun payload(raw: String): JsonObject {
        val value = Json.parseToJsonElement(raw).jsonObject
        require(value["state"] == JsonPrimitive(true) || value["state"] == JsonPrimitive(1))
        require(listOf("errno", "errcode").all { it !in value || value.number(it) == 0L })
        return value
    }

    fun account(raw: String): String {
        val paths = requireNotNull(payload(raw)["data"] as? JsonArray)
        return paths.map { it.jsonObject.scalar("user_id") }.distinct().singleOrNull()?.takeIf(id::matches)
            ?: error("115 账号信息无效。")
    }

    fun created(raw: String): String {
        val result = payload(raw)
        require("pid" !in result || result.scalar("pid") == "0")
        require("cname" !in result || result.string("cname") == DIRECTORY)
        return requireNotNull(result.scalar("cid")?.takeIf(id::matches))
    }

    fun deleted(raw: String) { payload(raw) }

    fun page(raw: String, folder: String, offset: Int, accountMatches: (String) -> Boolean): One115Page {
        val data = payload(raw)
        val rows = data.getValue("data").jsonArray
        val count = requireNotNull(data.number("count")?.takeIf { it in 0..100_000 }).toInt()
        require(rows.size <= 100 && offset + rows.size <= count && (rows.isNotEmpty() || count == offset))
        require("offset" !in data || data.number("offset") == offset.toLong())
        require("cid" !in data || data.scalar("cid") == folder)
        require("user_id" !in data || accountMatches(requireNotNull(data.scalar("user_id"))))
        val path = data["path"].arrayValue().lastOrNull()?.jsonObject
        if (folder != "0") {
            require(path != null && path.scalar("cid") == folder && path.scalar("pid") == "0" &&
                (path.string("name") ?: path.string("n")) == DIRECTORY) { "115 同步目录位置已变化。" }
        } else if (path != null) require(path.scalar("cid") == "0")
        return One115Page(rows.map { element ->
            val row = element.jsonObject
            val file = row.scalar("fid") ?: row.scalar("file_id")
            val rowId = requireNotNull((file ?: row.scalar("cid"))?.takeIf(id::matches))
            val parent = row.scalar("pid") ?: row.scalar("parent_id") ?: file?.let { row.scalar("cid") }
            require(parent == folder && (file == null || "cid" !in row || row.scalar("cid") == folder))
            require("parent_id" !in row || row.scalar("parent_id") == folder)
            require("user_id" !in row || accountMatches(requireNotNull(row.scalar("user_id"))))
            One115Row(rowId, requireNotNull(row.string("n") ?: row.string("file_name")), file == null,
                row.number("s") ?: row.number("size"), (row.string("sha") ?: row.string("sha1"))?.lowercase(),
                row.string("pc") ?: row.string("pick_code"))
        }, count)
    }

    fun download(raw: String, file: String, pickCode: String): HttpUrl {
        val data = payload(raw)
        require("file_id" !in data || data.scalar("file_id") == file)
        require("pickcode" !in data || data.string("pickcode") == pickCode)
        return requireNotNull(SessionBoundary.https(data.string("file_url"))?.takeIf {
            it.port == 443 && it.fragment == null && it.encodedPath != "/" &&
                (it.host.endsWith(".115.com") || it.host.endsWith(".115cdn.com"))
        }) { "115 下载地址未获授权。" }
    }
}
