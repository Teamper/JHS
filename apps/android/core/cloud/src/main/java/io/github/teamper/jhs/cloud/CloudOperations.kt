package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.ReceiptRow
import io.github.teamper.jhs.database.ReceiptStore
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.Cloud115DirectoryFile
import io.github.teamper.jhs.parsers.Cloud115SubtitleProtocol
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.SubtitleAsset
import io.github.teamper.jhs.parsers.SubtitleFormat
import io.github.teamper.jhs.parsers.SubmissionStatus
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.sha256
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.Locale
import java.util.zip.CRC32
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

class SubtitleDestination internal constructor(
    val file: CloudFile,
    internal val folder: String,
    internal val account: String,
    internal val generation: Int,
)

interface CloudRepository {
    fun saveToken(value: String?)
    suspend fun tasks(site: String, page: Int = 1): List<CloudTask>
    suspend fun search115(number: String): List<CloudFile>
    suspend fun rename115(file: CloudFile, name: String)
    fun play115(file: CloudFile): String?
    suspend fun subtitleTargets(work: Work): List<SubtitleDestination>
    suspend fun uploadSubtitle(work: Work, target: SubtitleDestination, asset: SubtitleAsset): String
    suspend fun submit(site: String, work: Work, magnet: Magnet): String
    suspend fun pending(): List<Pair<String, JsonObject>>
    suspend fun verify(key: String): Boolean
}

class CloudOperations(
    private val http: JhsHttp,
    private val credentials: JhsDeviceStore,
    private val receipts: ReceiptStore,
    private val library: LibraryStore,
    private val diagnostics: DiagnosticsLogger? = null,
) : CloudRepository {
    private val mutex = Mutex()
    private val random = SecureRandom()
    private val alphabet = "adefghlmyi"
    private val china = DateTimeFormatter.ofPattern("yyyyMMddHHmm").withZone(ZoneOffset.ofHours(8))

    override fun saveToken(value: String?) {
        val token = if (value == null) "" else {
            val secret = installationSecret() ?: UUID.randomUUID().toString().also {
                credentials.set(PAN_SECRET, JsonPrimitive(it).toString())
            }
            "AES:" + PortableCrypto.encrypt(value, secret)
        }
        credentials.set(PAN_TOKEN, JsonPrimitive(token).toString())
        credentials.set("jhs_123pan_author_token_meta", buildJsonObject {
            put("source", if (value == null) "cleared" else "webview")
            put("updatedAt", Instant.now().toString())
        }.toString())
    }

    private fun installationSecret() = credentials.get(PAN_SECRET)?.let(Json::parseToJsonElement).stringValue()

    private fun token(): String {
        val stored = credentials.get(PAN_TOKEN)?.let(Json::parseToJsonElement).stringValue()
            ?.takeIf { it.isNotBlank() } ?: error("请先连接 123 云盘会话。")
        val value = if (stored.startsWith("AES:")) PortableCrypto.decrypt(stored.drop(4), installationSecret()) else stored
        return value.takeIf { it.isNotBlank() && it.none(Char::isWhitespace) } ?: error("123 云盘授权无效。")
    }

    override suspend fun tasks(site: String, page: Int): List<CloudTask> {
        require(page in 1..1000)
        val response = when (site) {
            "one115" -> http.session(site, "https://lixian.115.com/lixian/?ct=lixian&ac=task_lists&page=$page", "POST").requireSuccess().text
            "pan123" -> panRequest("/b/api/offline_download/task/list", buildJsonObject {
                put("current_page", page); put("page_size", 100)
                put("status_arr", buildJsonArray { for (index in 0..3) add(index) })
            }).toString()
            else -> error("未知的云盘来源。")
        }
        return ProviderParser.cloudTasks(site, response)
    }

    override suspend fun search115(number: String): List<CloudFile> {
        val url = requireNotNull(SessionBoundary.https("https://webapi.115.com/files/search")).newBuilder()
            .addQueryParameter("search_value", number).addQueryParameter("type", "4")
            .addQueryParameter("limit", "100").addQueryParameter("offset", "0").build()
        return ProviderParser.files115(http.session("one115", url.toString()).requireSuccess().text, number)
    }

    override suspend fun rename115(file: CloudFile, name: String) {
        require(file.id.matches(Regex("[0-9]{1,40}")) && name.isNotBlank() && name.length <= 256 &&
            name.none { it in "/\\" || it.isISOControl() } && ProviderParser.videoSuffix.containsMatchIn(name))
        val response = http.session("one115", "https://webapi.115.com/files/edit", "POST", form,
            encoded("fid" to file.id, "file_name" to name)).requireSuccess()
        require(success(Json.parseToJsonElement(response.text).objectValue()["state"])) { "115 改名结果待确认，请重新匹配。" }
    }

    override fun play115(file: CloudFile): String? = file.pickCode?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,128}")) }?.let {
        "https://115.com/?ct=play&pickcode=$it"
    }

    override suspend fun subtitleTargets(work: Work): List<SubtitleDestination> {
        val number = work.number?.takeIf { work.eligible } ?: error("作品番号不完整。")
        val generation = http.sessionGeneration("one115")
        val account = identity("one115")
        val files = search115(number)
        checkSubtitleAccount(account, generation)
        return files.mapNotNull { file -> file.folderId?.let { SubtitleDestination(file, it, account, generation) } }
    }

    override suspend fun uploadSubtitle(work: Work, target: SubtitleDestination, asset: SubtitleAsset): String =
        withContext(Dispatchers.IO) {
            mutex.withLock {
                require(work.eligible && Cloud115SubtitleProtocol.id.matches(target.folder))
                val filename = SubtitleFormat.filename(target.file.title.substringBeforeLast('.'), asset.extension)
                val binding = accountBinding("one115", target.account)
                val key = "jhs_native_subtitle_receipt_v1:" + sha256(JsonArray(
                    listOf(binding, target.folder, filename.lowercase(Locale.ROOT)).map(::JsonPrimitive)
                ).toString())
                val hash = MessageDigest.getInstance("SHA-1").digest(asset.bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
                val previous = receipt(key)
                require(previous == null || previous.string("sha1") == hash) { "该文件名已有另一份字幕回执，请先核对 115 目录。" }
                val draft = previous ?: buildJsonObject {
                    put("state", "pending"); put("resourceType", "subtitle"); put("providerId", "one115")
                    put("carNum", work.number); put("accountBinding", binding); put("folder", target.folder)
                    put("filename", filename); put("sha1", hash); put("size", asset.bytes.size)
                    put("at", Instant.now().toEpochMilli())
                }
                checkSubtitleAccount(target.account, target.generation)
                val before = subtitleDirectory(target.folder)
                checkSubtitleAccount(target.account, target.generation)
                check(before.any { it.id == target.file.id && it.name == target.file.title }) { "匹配视频已移动或改名，请重新匹配。" }
                if (subtitleMatches(draft, before)) {
                    confirmSubtitle(key, draft)
                    return@withLock "115 已有同一份字幕"
                }
                if (previous != null) {
                    if (previous.string("state") == "submitted") {
                        receipts.put(ReceiptRow(key, JsonObject(previous + ("state" to JsonPrimitive("pending"))).toString()))
                    }
                    return@withLock "已有字幕回执，请在「云盘任务」核对上传结果。"
                }
                check(before.none { it.name.equals(filename, ignoreCase = true) }) { "115 已有同名文件，请在云盘核对。" }

                val init = http.session("one115", "https://uplb.115.com/3.0/sampleinitupload.php", "POST", form,
                    encoded("filename" to filename, "filesize" to asset.bytes.size.toString(), "target" to "U_1_${target.folder}"),
                    limit = 128 * 1024).requireSuccess()
                val signed = Cloud115SubtitleProtocol.uploadForm(init.text)
                val body = MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("name", filename)
                signed.fields.forEach { (label, value) -> body.addFormDataPart(label, value) }
                body.addFormDataPart("success_action_status", "200")
                    .addFormDataPart("file", filename, asset.bytes.toRequestBody("application/octet-stream".toMediaType()))
                checkSubtitleAccount(target.account, target.generation)
                receipts.put(ReceiptRow(key, draft.toString()))
                val response = http.anonymousSessionPost("one115", target.generation, signed.target, { it == signed.target },
                    body.build(), limit = 128 * 1024).requireSuccess()
                val fileId = Cloud115SubtitleProtocol.uploadedId(response.text)
                val sent = JsonObject(draft + ("fileId" to JsonPrimitive(fileId)))
                receipts.put(ReceiptRow(key, sent.toString()))
                if (verifySubtitle(key, sent)) "115 字幕上传已核实" else "已提交上传，文件待核实。"
            }
        }

    private suspend fun checkSubtitleAccount(account: String, generation: Int) {
        check(http.sessionGeneration("one115") == generation && identity("one115") == account &&
            http.sessionGeneration("one115") == generation) { "115 账号已切换，请重新匹配视频。" }
    }

    private suspend fun subtitleDirectory(folder: String): List<Cloud115DirectoryFile> {
        require(Cloud115SubtitleProtocol.id.matches(folder))
        val url = requireNotNull(SessionBoundary.url("one115", "https://webapi.115.com/files"))
        val files = mutableListOf<Cloud115DirectoryFile>()
        val seenIds = hashSetOf<String>()
        var offset = 0
        repeat(10) {
            val pageUrl = url.newBuilder().addQueryParameter("cid", folder).addQueryParameter("offset", offset.toString())
                .addQueryParameter("limit", "100").addQueryParameter("show_dir", "1").addQueryParameter("format", "json").build()
            val page = Cloud115SubtitleProtocol.directory(http.session("one115", pageUrl.toString()).requireSuccess().text, 100)
            check(page.files.all { seenIds.add(it.id) }) { "115 目录分页重复，请重新核对。" }
            files += page.files
            offset += page.count
            if (offset >= page.total) return files
            check(page.count > 0) { "115 目录分页未推进。" }
        }
        error("115 目录未完整读取，请在云盘核对。")
    }

    private fun subtitleMatches(draft: JsonObject, files: List<Cloud115DirectoryFile>): Boolean = files.any { file ->
        val name = draft.string("filename") ?: return@any false
        val size = draft.number("size") ?: return@any false
        file.name.equals(name, ignoreCase = true) && file.size == size &&
            (file.sha1?.let { it == draft.string("sha1") } == true || file.id == draft.string("fileId"))
    }

    private suspend fun verifySubtitle(key: String, draft: JsonObject): Boolean {
        val generation = http.sessionGeneration("one115")
        val account = identity("one115")
        check(draft.string("accountBinding") == accountBinding("one115", account)) { "请切换到上传字幕的 115 账号。" }
        val folder = requireNotNull(draft.string("folder"))
        val files = subtitleDirectory(folder)
        checkSubtitleAccount(account, generation)
        if (!subtitleMatches(draft, files)) return false
        confirmSubtitle(key, draft)
        return true
    }

    private suspend fun confirmSubtitle(key: String, draft: JsonObject) {
        receipts.put(ReceiptRow(key, JsonObject(draft + ("state" to JsonPrimitive("submitted"))).toString()))
    }

    override suspend fun submit(site: String, work: Work, magnet: Magnet): String = try {
        submitMagnet(site, work, magnet)
    } catch (error: Exception) {
        diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, error)
        throw error
    }

    private suspend fun submitMagnet(site: String, work: Work, magnet: Magnet): String = withContext(Dispatchers.IO) {
        mutex.withLock {
            val hash = CatalogParser.magnetHash(magnet.uri) ?: error("磁力链接格式无效。")
            val number = work.number?.takeIf { work.eligible } ?: error("作品番号不完整。")
            val identity = identity(site)
            val binding = accountBinding(site, identity)
            val key = RECEIPT_PREFIX + accountBinding(site, hash)
            val legacyKey = RECEIPT_PREFIX + sha256(magnet.uri.trim())
            val current = receipt(key)
            val legacy = receipt(legacyKey)
            val legacySite = if (site == "one115") "115" else "123"
            val pending = current?.takeIf { it.string("state") == "pending" }
                ?: legacy?.takeIf { it.string("state") == "pending" && it.string("providerId") in setOf(site, legacySite) }
            if (pending != null) return@withLock "已有待核实回执，请先在云盘任务中确认。"
            val recent = (current ?: legacy)?.takeIf { it.string("state") == "submitted" &&
                Instant.now().toEpochMilli() - (it.number("at") ?: 0) < 30L * 86400 * 1000 &&
                it.string("accountBinding") in setOf(binding, legacyBinding(legacySite, identity)) }
            if (recent != null) return@withLock "这条资源已有提交回执。"

            val attempt = UUID.randomUUID().toString()
            val resolved = if (site == "pan123") {
                val result = panRequest("/b/api/v2/offline_download/task/resolve", buildJsonObject { put("urls", magnet.uri) })
                ProviderParser.resolve123(result)
            } else null
            check(identity(site) == identity) { "账号已切换，请重新核对云盘任务。" }
            val draft = buildJsonObject {
                put("attemptId", attempt); put("providerId", site); put("accountBinding", binding)
                put("resource", magnet.uri); put("carNum", number)
                put("state", "pending"); put("at", Instant.now().toEpochMilli())
                resolved?.id?.let { put("resolutionId", it.content) }
            }
            receipts.put(ReceiptRow(key, draft.toString()))
            history(draft, "pending", "unknown")
            diagnostics?.record(DiagnosticEvent.CLOUD_SUBMIT)
            if (site == "one115") {
                val info = info115()
                check(primitive(info["uid"]) == identity) { "115 账号已切换。" }
                val response = http.session(site, "https://115.com/web/lixian/?ct=lixian&ac=add_task_url", "POST", form,
                    encoded("url" to magnet.uri, "wp_path_id" to "", "uid" to identity,
                        "sign" to info.string("sign").orEmpty(), "time" to primitive(info["time"]).orEmpty())).requireSuccess()
                val result = Json.parseToJsonElement(response.text).objectValue()
                val status = ProviderParser.submission(site, result)
                if (status == SubmissionStatus.REJECTED) {
                    rejected(key, draft)
                    error("115 拒绝了任务，请在云盘核对原因。")
                }
                require(status == SubmissionStatus.ACCEPTED) { "115 任务结果待核实。" }
            } else {
                val resource = requireNotNull(resolved)
                val request = buildJsonObject {
                    put("resource_list", buildJsonArray { add(buildJsonObject {
                        put("resource_id", resource.id); put("select_file_id", JsonArray(resource.fileIds))
                    }) })
                }
                val response = panRaw("/b/api/v2/offline_download/task/submit", request, token())
                val status = ProviderParser.submission(site, response)
                if (status == SubmissionStatus.REJECTED) {
                    rejected(key, draft)
                    error("123 拒绝了任务，请在云盘核对原因。")
                }
                require(status == SubmissionStatus.ACCEPTED) { "123 任务结果待核实。" }
            }
            check(identity(site) == identity) { "账号已切换，提交回执待核实。" }
            confirm(key, draft)
            "云盘已接收任务"
        }
    }

    override suspend fun pending(): List<Pair<String, JsonObject>> = receipts.list().mapNotNull { row ->
        val saved = runCatching { Json.parseToJsonElement(row.value).objectValue() }.getOrNull()
        if (saved?.string("state") == "pending") row.key to saved else null
    }

    override suspend fun verify(key: String): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            val entry = receipt(key) ?: error("回执已更新。")
            require(entry.string("state") == "pending")
            if (entry.string("resourceType") == "subtitle") return@withLock verifySubtitle(key, entry)
            val site = when (entry.string("providerId")) {
                "one115", "115" -> "one115"
                "pan123", "123" -> "pan123"
                else -> error("旧回执缺少云盘来源。")
            }
            val identity = identity(site)
            val legacySite = if (site == "one115") "115" else "123"
            check(entry.string("accountBinding") in setOf(accountBinding(site, identity), legacyBinding(legacySite, identity))) {
                "请切换到该回执对应的云盘账号。"
            }
            val target = if (site == "one115") entry.string("resource")?.let(CatalogParser::magnetHash) else entry.string("resolutionId")
            require(target != null) { "此旧回执缺少任务标识，请到对应云盘手动核对。" }
            for (page in 1..3) {
                val tasks = tasks(site, page)
                if (tasks.any { it.hash == target || it.id == target }) {
                    check(identity(site) == identity)
                    confirm(key, entry)
                    return@withLock true
                }
                if (tasks.isEmpty()) break
            }
            false
        }
    }

    private suspend fun receipt(key: String): JsonObject? = receipts.get(key)?.let {
        runCatching { Json.parseToJsonElement(it).objectValue() }.getOrNull()
    }

    private suspend fun confirm(key: String, draft: JsonObject) {
        history(draft, "submitted", "confirmed")
        receipts.put(ReceiptRow(key, JsonObject(draft + ("state" to JsonPrimitive("submitted"))).toString()))
    }

    private suspend fun rejected(key: String, draft: JsonObject) {
        history(draft, "failed", "rejected")
        receipts.put(ReceiptRow(key, JsonObject(draft + ("state" to JsonPrimitive("failed"))).toString()))
    }

    private suspend fun history(draft: JsonObject, state: String, outcome: String) = library.atomic {
        val old = domain("offline_history").arrayValue()
        val id = requireNotNull(draft.string("attemptId"))
        val record = buildJsonObject {
            put("id", id); put("createdAt", Instant.ofEpochMilli(draft.number("at") ?: Instant.now().toEpochMilli()).toString())
            put("providerId", if (draft.string("providerId") in setOf("one115", "115")) "115" else "123")
            put("status", state); put("submissionOutcome", outcome); put("resourceType", "magnet")
            draft["carNum"]?.let { put("carNum", it) }; draft["resource"]?.let { put("resource", it) }
        }
        store("offline_history", JsonArray((old.filter { it.objectValue().string("id") != id } + record).takeLast(2000)))
        store("data_version", JsonPrimitive(PortableData.VERSION))
    }

    private suspend fun identity(site: String): String = when (site) {
        "one115" -> primitive(info115()["uid"])?.takeIf { it.matches(Regex("[0-9]+")) } ?: error("115 未返回账号身份。")
        "pan123" -> token()
        else -> error("未知的云盘来源。")
    }

    private suspend fun info115(): JsonObject =
        Json.parseToJsonElement(http.session("one115", "https://115.com/?ct=offline&ac=space").requireSuccess().text).objectValue()
            .also { require(!it.string("sign").isNullOrEmpty()) { "请先连接 115 云盘会话。" } }

    private suspend fun panRequest(path: String, input: JsonObject) = panRaw(path, input, token()).also {
        require(it.number("code") == 0L) { "123 云盘请求失败，请检查登录状态。" }
    }

    private suspend fun panRaw(path: String, input: JsonObject, token: String): JsonObject {
        val now = Instant.now()
        val chinaTime = now.plusSeconds(8 * 3600)
        val dateKey = china.format(now).map { alphabet[it.digitToInt()] }.joinToString("")
        val pathKey = crc32(dateKey)
        val nonce = random.nextInt(10_000_000)
        val timestamp = chinaTime.epochSecond
        val signature = crc32("$timestamp|$nonce|$path|web|3|$pathKey")
        val url = "https://yun.123pan.com$path?$pathKey=$timestamp-$nonce-$signature"
        val response = http.session("pan123", url, "POST", mapOf(
            "Content-Type" to "application/json", "Authorization" to "Bearer $token", "App-Version" to "3",
            "platform" to "web", "Origin" to "https://yun.123pan.com", "Referer" to "https://yun.123pan.com/",
        ), input.toString()).requireSuccess()
        return Json.parseToJsonElement(response.text).objectValue()
    }

    private fun crc32(value: String): Long = CRC32().apply { update(value.encodeToByteArray()) }.value
    private fun success(value: JsonElement?) = value == JsonPrimitive(true) || value == JsonPrimitive(1)
    private fun primitive(value: JsonElement?) = (value as? JsonPrimitive)?.takeUnless { it == JsonNull }?.content
    private fun accountBinding(site: String, identity: String) = binding("jhs-mobile-account-v1", site, identity)
    private fun legacyBinding(site: String, identity: String) = binding("offline-account-v1", site, identity)
    private fun binding(key: String, site: String, identity: String) =
        sha256(JsonArray(listOf(key, site, identity).map(::JsonPrimitive)).toString())

    private fun encoded(vararg fields: Pair<String, String>): String {
        val body = FormBody.Builder()
        for ((key, value) in fields) body.add(key, value)
        return Buffer().also { body.build().writeTo(it) }.readUtf8()
    }

    companion object {
        const val RECEIPT_PREFIX = "jhs_offline_receipt_v1:"
        private const val PAN_TOKEN = "jhs_123pan_author_token"
        private const val PAN_SECRET = "jhs_123pan_author_token_secret"
        private val form = mapOf("Content-Type" to "application/x-www-form-urlencoded")
    }
}
