package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.parsers.Cloud115SubtitleProtocol
import io.github.teamper.jhs.parsers.One115FileProtocol as Protocol
import io.github.teamper.jhs.parsers.One115Row
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import java.io.File
import java.net.URLEncoder
import java.security.MessageDigest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody

class One115FileOperations(private val http: JhsHttp) : One115FileAccess {
    override val generation get() = http.sessionGeneration("one115")
    private fun binding(uid: String) = sha256("one115:$uid")

    private suspend fun request(generation: Int, url: String, vararg fields: Pair<String, String>): String {
        val body = fields.takeIf { it.isNotEmpty() }?.joinToString("&") { (k, v) ->
            URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(v, "UTF-8")
        }
        val result = http.session("one115", url, if (body == null) "GET" else "POST",
            mapOf("Referer" to "https://115.com/", "Cache-Control" to "no-cache",
                "Content-Type" to "application/x-www-form-urlencoded"), body, expectedGeneration = generation)
        if (result.code in listOf(401, 403) || generation != this.generation) throw One115AccountChanged()
        if (result.code != 200) throw HttpStatusException(result.code)
        require(result.url.toString() == url)
        return result.text
    }

    override suspend fun identity(generation: Int): String {
        val raw = request(generation, "https://webapi.115.com/offine/downpath")
        return try { binding(Protocol.account(raw)) }
        catch (_: IllegalArgumentException) { throw One115AccountChanged() }
        catch (_: IllegalStateException) { throw One115AccountChanged() }
    }

    private suspend fun rows(session: One115Session, folder: String): List<One115Row> {
        val result = mutableListOf<One115Row>()
        var total: Int? = null
        val seen = mutableSetOf<String>()
        do {
            session.assertActive()
            val raw = request(session.generation,
                "https://webapi.115.com/files?cid=$folder&offset=${result.size}&limit=100&show_dir=1&format=json")
            val page = Protocol.page(raw, folder, result.size) {
                if (binding(it) != session.binding) throw One115AccountChanged()
                true
            }
            require(total == null || total == page.total)
            total = page.total
            require(page.rows.all { seen.add(it.id) })
            result.addAll(page.rows)
        } while (result.size < page.total)
        session.assertActive()
        return result
    }

    override suspend fun directory(session: One115Session): String {
        suspend fun find(): String? {
            val matches = rows(session, "0").filter { it.name == Protocol.DIRECTORY }
            if (matches.isEmpty()) return null
            return matches.single().also { require(it.directory) }.id
        }
        find()?.let { return it }
        session.verify()
        val created = Protocol.created(request(session.generation, "https://webapi.115.com/files/add",
            "pid" to "0", "cname" to Protocol.DIRECTORY))
        check(find() == created) { "115 同步目录创建待确认。" }
        return created
    }

    override suspend fun list(session: One115Session, folder: String): List<One115Entry> =
        rows(session, folder).filter { !it.directory && it.name.startsWith("sync_v") }.map {
            SyncFile.parse(it.name)
            val size = requireNotNull(it.size?.takeIf { n -> n in 1..ONE115_SNAPSHOT_LIMIT.toLong() })
            val sha = requireNotNull(it.sha?.takeIf { hash -> hash.matches(Regex("[a-f0-9]{40}")) })
            val code = requireNotNull(it.pickCode?.takeIf { code -> code.matches(Regex("[A-Za-z0-9_-]{1,128}")) })
            One115Entry(folder, it.id, it.name, size.toInt(), sha, code)
        }

    override suspend fun read(session: One115Session, entry: One115Entry): ByteArray {
        session.assertActive()
        val raw = request(session.generation, "https://webapi.115.com/files/download?pickcode=${entry.pickCode}")
        val target = Protocol.download(raw, entry.id, entry.pickCode)
        session.assertActive()
        val response = http.request(target, { it == target }, limit = entry.size, reportNetworkFailure = false)
        session.assertActive()
        require(response.code == 200 && response.url == target && response.size == entry.size)
        val digest = MessageDigest.getInstance("SHA-1").digest(response.bytes).joinToString("") { "%02x".format(it) }
        require(digest == entry.sha1)
        return response.bytes
    }

    override suspend fun upload(session: One115Session, folder: String, file: SyncFile, body: File): String? {
        require(SyncFile.parse(file.name) == file && body.length() in 1..ONE115_SNAPSHOT_LIMIT.toLong())
        val raw = request(session.generation, "https://uplb.115.com/3.0/sampleinitupload.php",
            "filename" to file.name, "filesize" to body.length().toString(), "target" to "U_1_$folder")
        val form = Cloud115SubtitleProtocol.uploadForm(raw)
        val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
        form.fields.forEach { (key, value) -> multipart.addFormDataPart(key, value) }
        multipart.addFormDataPart("file", file.name, body.asRequestBody("application/octet-stream".toMediaType()))
        session.verify()
        val response = http.anonymousSessionPost("one115", session.generation, form.target, { it == form.target },
            multipart.build(), 128 * 1024).requireSuccess()
        session.assertActive()
        require(response.url == form.target)
        return Cloud115SubtitleProtocol.uploadedId(response.text)
    }

    override suspend fun delete(session: One115Session, entry: One115Entry) {
        session.assertActive()
        Protocol.deleted(request(session.generation, "https://webapi.115.com/rb/delete",
            "pid" to entry.folder, "fid[0]" to entry.id, "ignore_warn" to "1"))
    }
}
