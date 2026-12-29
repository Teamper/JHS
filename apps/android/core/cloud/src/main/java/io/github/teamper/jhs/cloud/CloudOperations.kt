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
import io.github.teamper.jhs.parsers.CloudDownloadProtocol
import io.github.teamper.jhs.parsers.CloudAccountProtocol
import io.github.teamper.jhs.parsers.RemoteFile115
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.SubtitleAsset
import io.github.teamper.jhs.parsers.SubtitleFormat
import io.github.teamper.jhs.parsers.SubmissionStatus
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.CloudSessionFailure
import io.github.teamper.jhs.session.CloudSessionStatus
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
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

class CloudAccessRequired(val site: String) : CloudSessionFailure(CloudSessionStatus.AUTH_EXPIRED,
    if (site == "one115") "请先连接 115 云盘会话。" else "请先连接 123 云盘会话。",
)

class SubtitleDestination internal constructor(
    val file: CloudFile,
    internal val folder: String,
    internal val account: String,
    internal val generation: Int,
)

interface CloudRepository {
    val downloads: Flow<List<DownloadReceipt>>
    val taskCounts: Flow<TaskCounts>
    suspend fun monitor()
    suspend fun verifyQueued(): Boolean
    suspend fun recoverAcceptedEffects() {}
    suspend fun probe(site: String) { tasks(site) }
    fun saveToken(value: String?)
    suspend fun tasks(site: String, page: Int = 1): List<CloudTask>
    suspend fun refresh(site: String, page: Int = 1): DownloadPage
    suspend fun search115(number: String): List<CloudFile>
    suspend fun rename115(file: CloudFile, name: String)
    fun play115(file: CloudFile): String?
    suspend fun subtitleTargets(work: Work): List<SubtitleDestination>
    suspend fun uploadSubtitle(work: Work, target: SubtitleDestination, asset: SubtitleAsset): String
    suspend fun submit(site: String, work: Work, magnet: Magnet, confirmation: DownloadPlan? = null): SubmissionResult
    suspend fun submitEd2k(number: String, uri: String, confirmation: DownloadPlan? = null): SubmissionResult
    suspend fun checkRetryAccount(item: DownloadReceipt)
    suspend fun retryDownload(key: String, expectedAttemptId: String): SubmissionResult
    suspend fun retry(key: String, expectedAttemptId: String): String = retryDownload(key, expectedAttemptId).message
    suspend fun pending(): List<Pair<String, JsonObject>>
    suspend fun verify(key: String): Boolean
    suspend fun verifyDownload(item: DownloadReceipt): Verification
}

class CloudOperations(
    private val http: JhsHttp,
    private val credentials: JhsDeviceStore,
    private val receipts: ReceiptStore,
    private val library: LibraryStore,
    private val diagnostics: DiagnosticsLogger? = null,
    @Suppress("UNUSED_PARAMETER") autoMark: suspend () -> Boolean = { true }, // Legacy constructor argument.
    private val markDownloaded: suspend (Work) -> Unit,
    private val renameTemplate: suspend () -> String? = { null },
    private val enqueueVerification: suspend () -> Unit = {},
) : CloudRepository {
    private val mutex = Mutex()
    private val submissions = Mutex()
    private val accounts = CloudAccountProbe(http)
    override val downloads = receipts.observe().map { rows ->
        rows.mapNotNull { row -> row.decode()?.let { downloadReceipt(row.key, it) } }.sortedByDescending { it.submittedAt }
    }.distinctUntilChanged().flowOn(Dispatchers.Default)
    override val taskCounts = downloads.map { it.counts() }.distinctUntilChanged()

    private val queue = DownloadVerificationQueue(
        read = { submissions.withLock { downloads.first() } },
        verify = { site, rows -> reconcile(site, rows) },
        failure = { diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, it) },
    )

    override suspend fun verifyQueued(): Boolean {
        recoverAcceptedEffects()
        return queue.drain()
    }

    override suspend fun recoverAcceptedEffects() = withContext(Dispatchers.IO) {
        submissions.withLock {
            for (stored in receipts.list()) {
                val row = stored.decode() ?: continue
                if (ACCEPTED_EFFECT in row) applyAcceptedEffect(stored.key, row)
            }
        }
    }

    // Called under the receipt lock. A failed effect must never turn a confirmed submission
    // back into a timeout, or allow a second dispatch.
    private suspend fun applyAcceptedEffect(key: String, row: JsonObject): JsonObject {
        val effect = AcceptedDownloadEffect.from(row) ?: return row
        return try {
            effect.apply(library, markDownloaded)
            val acknowledged = JsonObject(row - ACCEPTED_EFFECT)
            receipts.put(ReceiptRow(key, acknowledged.toString()))
            acknowledged
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, error)
            row
        }
    }

    override suspend fun monitor() {
        while (true) {
            downloads.first { rows -> rows.any { it.queued } }
            delay(5_000)
            verifyQueued()
            delay(25_000)
        }
    }

    private val random = SecureRandom()
    private val alphabet = "adefghlmyi"
    private val china = DateTimeFormatter.ofPattern("yyyyMMddHHmm").withZone(ZoneOffset.ofHours(8))

    @Volatile private var tokenRevision = 0L

    @Synchronized override fun saveToken(value: String?) {
        require(value == null || SessionBoundary.panToken(value) == value) { "123 云盘授权无效。" }
        tokenRevision++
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

    @Synchronized private fun token(): String {
        val stored = credentials.get(PAN_TOKEN)?.let(Json::parseToJsonElement).stringValue()
            ?.takeIf { it.isNotBlank() } ?: throw CloudAccessRequired("pan123")
        val value = if (stored.startsWith("AES:")) PortableCrypto.decrypt(stored.drop(4), installationSecret()) else stored
        return SessionBoundary.panToken(value) ?: throw CloudAccessRequired("pan123")
    }

    override suspend fun probe(site: String) = withContext(Dispatchers.IO) {
        val session = sessionStamp(site)
        when (site) {
            "one115" -> accounts.signature115(accounts.identity115(session.generation), session.generation)
            "pan123" -> panTasks(1, token(), session.generation)
            else -> error("未知的云盘来源。")
        }
        checkSession(site, session)
    }

    private suspend fun panTasks(page: Int, account: String, generation: Int) =
        panRaw("/b/api/offline_download/task/list", buildJsonObject {
            put("current_page", page); put("page_size", 100)
            put("status_arr", buildJsonArray { for (index in 0..3) add(index) })
        }, account, generation).checked("pan123")

    override suspend fun tasks(site: String, page: Int) = withContext(Dispatchers.IO) {
        val generation = http.sessionGeneration(site)
        val account = if (site == "pan123") token() else null
        val result = taskPage(site, page, generation, account)
        check(http.sessionGeneration(site) == generation && (account == null || token() == account)) {
            "账号已切换，请重新核对云盘任务。"
        }
        result.items
    }

    private suspend fun taskPage(site: String, page: Int, generation: Int, account: String?): TaskPage {
        require(page in 1..1000)
        val json = when (site) {
            "one115" -> cloudPayload(site) {
                http.session(site, "https://lixian.115.com/lixian/?ct=lixian&ac=task_lists&page=$page", "POST",
                    expectedGeneration = generation)
            }.checked(site)
            "pan123" -> panTasks(page, requireNotNull(account), generation)
            else -> error("未知的云盘来源。")
        }
        val items = ProviderParser.cloudTasks(site, json.toString())
        val total = (if (site == "one115") json else json["data"].objectValue()).number("total")
        val count = if (site == "one115") json.number("page_count") else null
        val more = if (site == "one115") count?.let { page < it }
            else total?.let { page * 100 < it }
        return TaskPage(items, more ?: (items.size >= 100), total, count)
    }

    // A clipped or shifting task list cannot establish a unique match.
    private suspend fun taskSnapshot(
        site: String, generation: Int, account: String, pages: MutableMap<Int, TaskPage> = mutableMapOf(),
    ): List<CloudTask>? = readTaskSnapshot { page ->
        pages.getOrPut(page) { taskPage(site, page, generation, account) }
    }

    override suspend fun search115(number: String): List<CloudFile> {
        val generation = http.sessionGeneration("one115")
        val url = requireNotNull(SessionBoundary.https("https://webapi.115.com/files/search")).newBuilder()
            .addQueryParameter("search_value", number).addQueryParameter("type", "4")
            .addQueryParameter("limit", "100").addQueryParameter("offset", "0").build()
        val response = http.session("one115", url.toString(), expectedGeneration = generation).requireSuccess()
        return ProviderParser.files115(response.text, number).map { it.copy(sessionGeneration = generation) }
    }

    override suspend fun rename115(file: CloudFile, name: String) {
        mutex.withLock {
            val generation = Rename115.selectionGeneration(file, http.sessionGeneration("one115"))
            edit115(file.id, name, generation)
        }
    }

    private suspend fun edit115(id: String, name: String, generation: Int) {
        require(id.matches(Regex("[1-9][0-9]{0,39}")) && name.isNotBlank() && name.length <= 256 &&
            name.none { it in "/\\" || it.isISOControl() } && ProviderParser.videoSuffix.containsMatchIn(name))
        val response = http.session("one115", "https://webapi.115.com/files/edit", "POST", form,
            encoded("fid" to id, "file_name" to name), expectedGeneration = generation).requireSuccess()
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
        checkAccount115(account, generation)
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
                checkAccount115(target.account, target.generation)
                val before = subtitleDirectory(target.folder)
                checkAccount115(target.account, target.generation)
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
                checkAccount115(target.account, target.generation)
                receipts.put(ReceiptRow(key, draft.toString()))
                val response = http.anonymousSessionPost("one115", target.generation, signed.target, { it == signed.target },
                    body.build(), limit = 128 * 1024).requireSuccess()
                val fileId = Cloud115SubtitleProtocol.uploadedId(response.text)
                val sent = JsonObject(draft + ("fileId" to JsonPrimitive(fileId)))
                receipts.put(ReceiptRow(key, sent.toString()))
                if (verifySubtitle(key, sent)) "115 字幕上传已核实" else "已提交上传，文件待核实。"
            }
        }

    private suspend fun checkAccount115(account: String, generation: Int) {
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
        checkAccount115(account, generation)
        if (!subtitleMatches(draft, files)) return false
        confirmSubtitle(key, draft)
        return true
    }

    private suspend fun confirmSubtitle(key: String, draft: JsonObject) {
        receipts.put(ReceiptRow(key, JsonObject(draft + ("state" to JsonPrimitive("submitted"))).toString()))
    }

    override suspend fun submit(site: String, work: Work, magnet: Magnet, confirmation: DownloadPlan?): SubmissionResult {
        requireNotNull(CatalogParser.magnetHash(magnet.uri)) { "磁力链接格式无效。" }
        return submitResource(site, work, magnet.uri, confirmation = confirmation)
    }

    override suspend fun submitEd2k(number: String, uri: String, confirmation: DownloadPlan?): SubmissionResult {
        val session = sessionStamp("one115")
        val code = normalizeNumber(number)?.takeIf { eligibleNumber(it) && it.matches(Regex("[A-Z0-9_-]{2,64}")) }
            ?: error("作品番号不完整。")
        requireNotNull(CloudDownloadProtocol.ed2k(uri))
        val matches = library.remoteCandidates(code)
        require(matches.size <= 1) { "片库中存在多条同番号记录，请先核对。" }
        val work = matches.singleOrNull() ?: Work(code, sourceOf(null, code), code, code)
        return submitResource("one115", work, uri.trim(), session = session, confirmation = confirmation)
    }

    override suspend fun checkRetryAccount(item: DownloadReceipt) {
        val session = sessionStamp(item.site)
        withContext(Dispatchers.IO) {
            submissions.withLock {
                checkSession(item.site, session)
                val row = receipt(item.key) ?: error("回执已更新。")
                check(confirmedFailure(item.key, row, item.attemptId.orEmpty()) == item) { "回执已更新。" }
                val bindings = accountBindings(item.site, identity(item.site))
                checkSession(item.site, session)
                check(row.string("accountBinding") in bindings) { "请切换到该回执对应的云盘账号。" }
            }
        }
    }

    override suspend fun retryDownload(key: String, expectedAttemptId: String): SubmissionResult {
        val row = receipt(key) ?: error("回执已更新。")
        val item = confirmedFailure(key, row, expectedAttemptId)
        val work = savedWork(row["work"].objectValue())
        require(work.eligible && work.number == item.number) { "作品番号不完整。" }
        return submitResource(item.site, work, requireNotNull(row.string("resource")), item)
    }

    private suspend fun submitResource(
        site: String, work: Work, uri: String, retry: DownloadReceipt? = null, session: SessionStamp = sessionStamp(site),
        confirmation: DownloadPlan? = null,
    ): SubmissionResult {
        // Capture the actual persisted attempt. Looking up the newest row after unlocking could select a later retry.
        var pending: DownloadReceipt? = null
        return try {
            send(site, work, uri, retry, session, confirmation) { pending = it }
        } catch (error: Exception) {
            if (error is CancellationException) currentCoroutineContext().ensureActive()
            else diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, error)
            pending?.let {
                return SubmissionResult("投递结果待核实，请查看本次任务，暂勿重复投递。", it, CloudSessionStatus.UNCERTAIN_DISPATCH)
            }
            if (error is CloudSessionFailure && error !is CloudAccessRequired) {
                return SubmissionResult(error.message ?: error.status.description, failure = error.status)
            }
            throw error
        }
    }

    private suspend fun send(
        site: String, work: Work, uri: String, retry: DownloadReceipt?, session: SessionStamp,
        confirmation: DownloadPlan?, onPersisted: (DownloadReceipt?) -> Unit,
    ): SubmissionResult = withContext(Dispatchers.IO) {
        submissions.withLock {
            // Pin the account across any wait behind a concurrent submit.
            checkSession(site, session)
            val file = if (site == "one115") CloudDownloadProtocol.ed2k(uri) else null
            val hash = file?.let { "ed2k:${it.hash}:${it.size}" } ?: CatalogParser.magnetHash(uri) ?: error("磁力链接格式无效。")
            val number = work.number?.takeIf { work.eligible } ?: error("作品番号不完整。")
            if (retry == null) {
                val plan = requireNotNull(downloads.first().downloadPlan(number, site, uri))
                if (plan.existing.isNotEmpty()) return@withLock SubmissionResult(
                    "该云盘已有这条资源的回执，请查看任务。", plan.existing.singleOrNull())
                if (!plan.accepts(confirmation)) return@withLock SubmissionResult("本机回执已更新，请重新选择资源并确认。")
            }
            val generation = session.generation
            val identity = identity(site)
            val bindings = accountBindings(site, identity)
            val binding = if (retry == null) bindings.first() else bindings.singleOrNull {
                RECEIPT_PREFIX + accountBinding(it, hash) == retry.key
            } ?: error("请切换到该回执对应的云盘账号。")
            val key = RECEIPT_PREFIX + accountBinding(binding, hash)
            val scoped = receipt(key)
            if (retry != null) {
                checkRetry(retry, key, scoped, binding, uri)
                check(ACCEPTED_EFFECT !in applyAcceptedEffect(key, requireNotNull(scoped))) { "回执已更新。" }
            }
            val unscoped = receipt(RECEIPT_PREFIX + accountBinding(site, hash))
            val legacyKey = RECEIPT_PREFIX + sha256(uri.trim())
            val current = scoped ?: unscoped?.takeIf { it.string("accountBinding") == binding }
            val legacy = receipt(legacyKey)
            val legacySite = if (site == "one115") "115" else "123"
            val pending = current?.takeIf { downloadReceipt(key, it)?.state == DownloadState.PENDING || it.string("state") == "pending" }
                ?: legacy?.takeIf { it.string("state") == "pending" && it.string("providerId") in setOf(site, legacySite) }
            if (pending != null) return@withLock SubmissionResult("已有待核实回执，请先在云盘任务中确认。")
            val recent = (current ?: legacy)?.takeIf { (it.string("state") in setOf("submitted", "downloading") ||
                it.string("state") == "completed" && Instant.now().toEpochMilli() - (it.number("at") ?: 0) < 30L * 86400 * 1000) &&
                it.string("accountBinding") in setOf(binding, legacyBinding(legacySite, identity)) }
            if (recent != null) return@withLock SubmissionResult("这条资源已有提交回执。")
            if (retry == null && current?.string("state") == "failed") return@withLock SubmissionResult("该任务已失败，请在下载任务中重试。")

            val attempt = UUID.randomUUID().toString()
            val resolved = if (site == "pan123") {
                val result = panRaw("/b/api/v2/offline_download/task/resolve", buildJsonObject { put("urls", uri) },
                    identity, generation)
                ProviderParser.resolve123(result.checked(site))
            } else null
            val previous = if (retry == null) emptyList() else {
                val tasks = taskSnapshot(site, generation, identity) ?: return@withLock SubmissionResult(Verification.INCOMPLETE.message)
                failedTaskIds(site, requireNotNull(current), retry, tasks, resolved?.id?.content)
                    ?: return@withLock SubmissionResult("云盘已有相关任务或匹配不唯一，已取消重试。请先在原云盘核对。")
            }
            val template = if (site == "one115") renameTemplate()?.takeIf { Rename115.preview(it) != null } else null
            // Obtain the signature before writing a pending receipt. A preflight failure has sent no task.
            val info = if (site == "one115") accounts.signature115(identity, generation) else null
            checkSession(site, session)
            val draft = buildJsonObject {
                put("attemptId", attempt); put("providerId", site); put("accountBinding", binding)
                put("resource", uri); put("carNum", number)
                put("resourceType", if (file == null) "magnet" else "ed2k")
                retry?.attemptId?.let { put("retryOf", it) }
                if (previous.isNotEmpty()) put("previousTasks", JsonArray(previous.map(::JsonPrimitive)))
                if (template != null) put("renameTemplate", template)
                put("work", work.portableFields())
                put("state", "pending"); put("at", Instant.now().toEpochMilli())
                resolved?.id?.let { put("resolutionId", it.content) }
            }
            enqueueVerification()
            checkSession(site, session)
            receipts.put(ReceiptRow(key, draft.toString()))
            val submitted = requireNotNull(downloadReceipt(key, draft))
            onPersisted(submitted)
            history(draft, "pending", "unknown")
            diagnostics?.record(DiagnosticEvent.CLOUD_SUBMIT)
            val result = try {
                submissionResponse(site) {
                    checkSession(site, session)
                    if (info == null) {
                        val request = CloudDownloadProtocol.submit123(requireNotNull(resolved))
                        panRaw("/b/api/v2/offline_download/task/submit", request, identity, generation)
                    } else cloudPayload(site) {
                        http.session(site, "https://115.com/web/lixian/?ct=lixian&ac=add_task_url", "POST", form,
                            encoded("url" to uri, "wp_path_id" to "", "uid" to identity,
                                "sign" to info.sign, "time" to info.time), expectedGeneration = generation)
                    }
                }
            } catch (failure: CloudSessionFailure) {
                if (failure.status == CloudSessionStatus.UNCERTAIN_DISPATCH) throw failure
                rejected(key, draft)
                onPersisted(null)
                if (failure is CloudAccessRequired) throw failure
                return@withLock SubmissionResult(failure.status.description,
                    submitted.copy(state = DownloadState.FAILED, retryable = true), failure.status)
            }
            when (CloudDownloadProtocol.submission(site, result)) {
                SubmissionStatus.REJECTED -> {
                    rejected(key, draft)
                    onPersisted(null)
                    val status = CloudAccountProtocol.failure(site, result)
                    if (status == CloudSessionStatus.AUTH_EXPIRED) throw CloudAccessRequired(site)
                    return@withLock SubmissionResult(status?.description ?: "$legacySite 拒绝了任务，请在云盘核对原因。",
                        submitted.copy(state = DownloadState.FAILED, retryable = true), status)
                }
                SubmissionStatus.UNKNOWN -> return@withLock SubmissionResult("$legacySite 任务结果待核实。", submitted,
                    CloudSessionStatus.UNCERTAIN_DISPATCH)
                SubmissionStatus.ACCEPTED -> Unit
            }
            val sent = if (info != null) {
                val evidence = buildJsonObject {
                    CloudDownloadProtocol.identifier(result["task_id"])?.let { put("taskId", it) }
                    CloudDownloadProtocol.taskHash(result["info_hash"])?.let { put("responseHash", it) }
                }
                // A later lookup can discover taskId too. Only an actual creation response authorizes a rename.
                JsonObject(draft + evidence + ("acknowledged115" to JsonPrimitive(evidence.isNotEmpty())))
            } else {
                CloudDownloadProtocol.identifier(result["data"].objectValue()["task_id"])?.let {
                    JsonObject(draft + ("taskId" to JsonPrimitive(it)))
                } ?: draft
            }
            // The generation-bound POST already succeeded. Do not make acceptance depend
            // on a second network read, which could time out or observe a later account.
            withContext(NonCancellable) { confirm(key, sent) }
            SubmissionResult("$legacySite 云盘已接收任务", submitted.copy(state = DownloadState.SUBMITTED))
        }
    }

    override suspend fun pending(): List<Pair<String, JsonObject>> = receipts.list().mapNotNull { row ->
        val saved = runCatching { Json.parseToJsonElement(row.value).objectValue() }.getOrNull()
        if (saved?.string("state") == "pending") row.key to saved else null
    }

    override suspend fun verify(key: String): Boolean = withContext(Dispatchers.IO) {
        val row = receipt(key) ?: error("回执已更新。")
        if (row.string("resourceType") == "subtitle") return@withContext mutex.withLock {
            val latest = receipt(key)?.takeIf { it.string("state") == "pending" } ?: error("回执已更新。")
            verifySubtitle(key, latest)
        }
        val item = downloadReceipt(key, row) ?: error("回执缺少云盘来源。")
        check(item.canVerify) { "此旧回执缺少任务标识，请到对应云盘手动核对。" }
        when (verifyDownload(item)) {
            Verification.VERIFIED -> true
            Verification.ACCOUNT -> error("请切换到该回执对应的云盘账号。")
            Verification.STALE -> error("回执已更新。")
            else -> false
        }
    }

    override suspend fun verifyDownload(item: DownloadReceipt): Verification {
        if (!item.canVerify) return Verification.LEGACY
        if (!item.queued) return Verification.STALE
        return reconcile(item.site, listOf(item)).issue ?: Verification.VERIFIED
    }

    override suspend fun refresh(site: String, page: Int): DownloadPage {
        val rows = downloads.first().filter { it.site == site && it.queued }
        if (rows.isEmpty()) return DownloadPage(tasks(site, page))
        return reconcile(site, rows, displayPage = page)
    }

    private suspend fun reconcile(site: String, rows: List<DownloadReceipt>, displayPage: Int? = null): DownloadPage {
        val session = sessionStamp(site)
        return withContext(Dispatchers.IO) {
            mutex.withLock { reconcileLocked(site, rows, displayPage, session) }
        }
    }

    private suspend fun reconcileLocked(
        site: String, rows: List<DownloadReceipt>, displayPage: Int?, session: SessionStamp,
    ): DownloadPage {
        checkSession(site, session)
        val generation = session.generation
        suspend fun activeRows() = receipts.list().mapNotNull { stored ->
            val key = stored.key
            val row = stored.decode() ?: return@mapNotNull null
            val item = downloadReceipt(key, row) ?: return@mapNotNull null
            if (!item.queued || item.site != site) return@mapNotNull null
            item to row
        }
        val active = submissions.withLock { activeRows() }
        val expected = rows.mapTo(hashSetOf()) { it.target }
        val current = active.filter { it.first.target in expected }
        if (current.isEmpty() && displayPage == null) return DownloadPage(emptyList(), Verification.STALE)
        val identity = identity(site)
        val bindings = accountBindings(site, identity) + legacyBinding(if (site == "one115") "115" else "123", identity)
        val drafts = active.filter { it.second.string("accountBinding") in bindings }
        val requested = drafts.filter { it.first.target in expected }.mapTo(hashSetOf()) { it.first.key }
        var issue: Verification? = when {
            current.size != expected.size -> Verification.STALE
            requested.size < current.size -> Verification.ACCOUNT
            else -> null
        }
        val pages = mutableMapOf<Int, TaskPage>()
        val remote = if (requested.isEmpty()) emptyList() else taskSnapshot(site, generation, identity, pages)
        val display = displayPage?.let { pages[it] ?: taskPage(site, it, generation, identity) }?.items.orEmpty()
        checkSession(site, session)
        if (remote == null) issue = Verification.INCOMPLETE
        val matches = if (remote == null) emptyList() else uniqueMatches(drafts, remote, requested) {
            if (issue == null || it == Verification.AMBIGUOUS) issue = it
        }
        if (matches.isNotEmpty() || displayPage != null) {
            check(http.sessionGeneration(site) == generation && identity(site) == identity) { "账号已切换，请重新核对云盘任务。" }
        }
        // The slow task pages above and rename reads below never own the submission lock.
        // Recheck the entire candidate set so a new receipt cannot steal a task match.
        val renames = mutableListOf<suspend () -> Unit>()
        if (matches.isNotEmpty()) submissions.withLock {
            checkSession(site, session)
            if (activeRows() != active) return DownloadPage(display, Verification.STALE)
            for ((item, row, task) in matches) {
                currentCoroutineContext().ensureActive()
                val job = if (site == "one115") task.target115?.taskId else task.id
                if (item.state == task.progress && (job == null || job == row.string("taskId"))) continue
                val state = task.progress.name.lowercase(Locale.ROOT)
                val work = completedWork(item, row, task, enabled = true)
                val template = row.string("renameTemplate")?.takeIf { site == "one115" && work != null }
                val updated = buildJsonObject {
                    row.forEach { (name, value) -> put(name, value) }
                    put("state", state)
                    put("submissionOutcome", "confirmed")
                    job?.let { put("taskId", it) }
                    // A crash after dispatch must not cause a second rename on the next worker run.
                    if (template != null) put("renameResult", RenameResult.UNCONFIRMED.name)
                }.withAcceptedEffect(item.state)
                checkSession(site, session)
                receipts.put(ReceiptRow(item.key, updated.toString()))
                applyAcceptedEffect(item.key, updated)
                if (item.attemptId != null && item.state != task.progress) recordOutcome(row, state, "confirmed")
                if (template != null && work != null) renames.add {
                    checkSession(site, session)
                    val result = try {
                        renameCompleted(row, task, work, template, identity, generation)
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (error: Exception) {
                        diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, error)
                        RenameResult.UNCONFIRMED
                    }
                    submissions.withLock {
                        checkSession(site, session)
                        val latest = receipt(item.key)
                        if (latest != null && latest.string("attemptId") == item.attemptId) {
                            val renamed = JsonObject(latest + ("renameResult" to JsonPrimitive(result.name)))
                            receipts.put(ReceiptRow(item.key, renamed.toString()))
                        }
                    }
                }
            }
        }
        for (rename in renames) rename()
        checkSession(site, session)
        return DownloadPage(display, issue)
    }

    private data class SessionStamp(val generation: Int, val revision: Long)
    private fun sessionStamp(site: String) = SessionStamp(http.sessionGeneration(site), if (site == "pan123") tokenRevision else 0L)

    private fun checkSession(site: String, session: SessionStamp) {
        // The batch already re-read the account. Avoid decrypting the token again for every receipt.
        check(sessionStamp(site) == session) { "账号已切换，请重新核对云盘任务。" }
    }

    private suspend fun renameCompleted(
        row: JsonObject, task: CloudTask, work: Work, template: String, account: String, generation: Int,
    ): RenameResult {
        val target = task.target115 ?: return RenameResult.SKIPPED
        val id = target.fileId ?: return RenameResult.SKIPPED
        // Old imports and unknown submissions have no provider-issued evidence of a job we created.
        if (!authorizedRename115(row, accountBinding("one115", account), renameTemplate())) return RenameResult.SKIPPED
        suspend fun read(path: String) = http.session("one115", "https://webapi.115.com/files$path",
            expectedGeneration = generation).requireSuccess().text
        suspend fun detail(fid: String) = CloudDownloadProtocol.details(read("/file?file_id=$fid"), fid, account)
        val output = detail(id)
        val folder = if (output.folder) id else output.parent
        val entries = mutableListOf<RemoteFile115>()
        var total: Int? = null
        for (page in 1..10) {
            val batch = CloudDownloadProtocol.directory(
                read("?cid=$folder&offset=${entries.size}&limit=100&show_dir=1&format=json"), folder, account)
            if (total != null && batch.total != total || batch.entries.isEmpty()) return RenameResult.SKIPPED
            total = batch.total
            entries += batch.entries
            if (entries.size >= total) break
        }
        if (entries.size != total) return RenameResult.SKIPPED
        val plan = Rename115.plan(target, work, row.string("resource").orEmpty(), template, output, entries)
            ?: return RenameResult.SKIPPED
        return plan.execute(::detail, { checkAccount115(account, generation) }, { renameTemplate() == template }) { fid, name ->
            edit115(fid, name, generation)
        }
    }

    private suspend fun receipt(key: String): JsonObject? = receipts.get(key)?.let {
        runCatching { Json.parseToJsonElement(it).objectValue() }.getOrNull()
    }

    private suspend fun confirm(key: String, draft: JsonObject) {
        val accepted = JsonObject(draft + mapOf("state" to JsonPrimitive("submitted"),
            "submissionOutcome" to JsonPrimitive("confirmed"))).withAcceptedEffect(DownloadState.PENDING)
        receipts.put(ReceiptRow(key, accepted.toString()))
        applyAcceptedEffect(key, accepted)
        recordOutcome(draft, "submitted", "confirmed")
    }

    private suspend fun rejected(key: String, draft: JsonObject) {
        val failed = JsonObject(draft + mapOf("state" to JsonPrimitive("failed"),
            "submissionOutcome" to JsonPrimitive("rejected")))
        receipts.put(ReceiptRow(key, failed.toString()))
        recordOutcome(draft, "failed", "rejected")
    }

    // The authoritative receipt is already durable. A history write cannot change the
    // provider outcome or make an accepted submission appear uncertain to the caller.
    private suspend fun recordOutcome(row: JsonObject, state: String, outcome: String) {
        try { history(row, state, outcome) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { diagnostics?.record(DiagnosticEvent.CLOUD_FAILURE, error) }
    }

    private suspend fun history(draft: JsonObject, state: String, outcome: String) = library.atomic {
        val old = domain("offline_history").arrayValue()
        val id = requireNotNull(draft.string("attemptId"))
        val record = buildJsonObject {
            put("id", id); put("createdAt", Instant.ofEpochMilli(draft.number("at") ?: Instant.now().toEpochMilli()).toString())
            put("providerId", if (draft.string("providerId") in setOf("one115", "115")) "115" else "123")
            put("status", state); put("submissionOutcome", outcome)
            put("resourceType", draft.string("resourceType") ?: "magnet")
            draft.string("retryOf")?.let { put("retryOf", it) }
            draft["carNum"]?.let { put("carNum", it) }; draft["resource"]?.let { put("resource", it) }
        }
        store("offline_history", JsonArray((old.filter { it.objectValue().string("id") != id } + record).takeLast(2000)))
        store("data_version", JsonPrimitive(PortableData.VERSION))
    }

    private suspend fun identity(site: String): String = when (site) {
        "one115" -> accounts.identity115()
        "pan123" -> token()
        else -> error("未知的云盘来源。")
    }

    private suspend fun panRaw(path: String, input: JsonObject, token: String, generation: Int? = null): JsonObject {
        check(this.token() == token) { "账号已切换，请重新核对云盘任务。" }
        val now = Instant.now()
        val chinaTime = now.plusSeconds(8 * 3600)
        val dateKey = china.format(now).map { alphabet[it.digitToInt()] }.joinToString("")
        val pathKey = crc32(dateKey)
        val nonce = random.nextInt(10_000_000)
        val timestamp = chinaTime.epochSecond
        val signature = crc32("$timestamp|$nonce|$path|web|3|$pathKey")
        val url = "https://yun.123pan.com$path?$pathKey=$timestamp-$nonce-$signature"
        return cloudPayload("pan123") {
            http.session("pan123", url, "POST", mapOf(
                "Content-Type" to "application/json", "Authorization" to "Bearer $token", "App-Version" to "3",
                "platform" to "web", "Origin" to "https://yun.123pan.com", "Referer" to "https://yun.123pan.com/",
            ), input.toString(), expectedGeneration = generation)
        }
    }

    private fun crc32(value: String): Long = CRC32().apply { update(value.encodeToByteArray()) }.value
    private fun success(value: JsonElement?) = value == JsonPrimitive(true) || value == JsonPrimitive(1)
    private fun accountBindings(site: String, identity: String) = setOf(
        accountBinding(site, identity), binding("jhs-mobile-account-v1", site, identity),
    )

    private fun accountBinding(site: String, identity: String): String {
        if (site == "pan123") CloudAccountProtocol.panAccountHint(identity)?.let {
            return binding("jhs-mobile-account-v2", site, it)
        }
        return binding("jhs-mobile-account-v1", site, identity)
    }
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
