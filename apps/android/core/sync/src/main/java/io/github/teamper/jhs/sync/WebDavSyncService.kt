package io.github.teamper.jhs.sync

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.diagnostics.SyncStage
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.w3c.dom.Element
import org.xml.sax.InputSource

data class WebDavProfile(val url: HttpUrl, val username: String, val password: String) {
    val binding: String
        get() = sha256(JsonArray(listOf(JsonPrimitive(url.toString().trimEnd('/')), JsonPrimitive(username))).toString())

    companion object {
        fun from(raw: String, username: String, password: String): WebDavProfile {
            val url = SessionBoundary.https(raw.trim())?.takeIf { it.query == null && it.fragment == null }
                ?: error("请输入 HTTPS WebDAV 地址，连接凭证请分别填写。")
            return WebDavProfile(url, username, password)
        }
    }
}

data class SyncFile(val name: String, val replicaId: String, val sequence: Long, val createdAt: String, val hash: String) {
    companion object {
        private val pattern = Regex("sync_v(\\d+)_([a-f0-9-]{36})_(\\d{16})_(\\d{8}T\\d{9}Z)_([a-f0-9]{64})\\.json")
        private val date = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmssSSS'Z'").withZone(ZoneOffset.UTC)
        private val iso = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

        fun create(replica: String, sequence: Long, time: Instant, content: String): SyncFile =
            fromHash(replica, sequence, time, sha256(content))

        internal fun fromHash(replica: String, sequence: Long, time: Instant, hash: String): SyncFile =
            parse("sync_v1_${replica}_${sequence.toString().padStart(16, '0')}_${date.format(time)}_${hash}.json")

        fun timestamp(time: Instant): String = iso.format(time)

        fun parse(name: String): SyncFile {
            val match = pattern.matchEntire(name) ?: error("同步文件名称异常。")
            val (schema, replica, seq, compact, hash) = match.destructured
            require(schema == "1") { "同步目录包含更新的协议，请更新 JHS。" }
            require(SyncModel.uuid.matches(replica) && seq.toLong() in 1..SyncModel.maxClock)
            val time = Instant.from(date.parse(compact))
            require(date.format(time) == compact)
            return SyncFile(name, replica, seq.toLong(), iso.format(time), hash)
        }
    }
}

fun sha256(text: String): String = sha256(text.encodeToByteArray())
fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()

class WebDavSyncService(
    private val store: LibraryStore, private val backup: PortableBackupService, private val http: JhsHttp,
    directory: File, private val diagnostics: DiagnosticsLogger? = null,
) {
    private val storage = SyncFiles(directory)
    private val lock = Mutex()

    suspend fun test(profile: WebDavProfile) = withContext(Dispatchers.IO) { client(profile).verify() }

    suspend fun history(profile: WebDavProfile): List<SyncFile> = client(profile).files().sortedByDescending { it.createdAt }

    suspend fun hasPendingChanges(profile: WebDavProfile): Boolean = withContext(Dispatchers.IO) {
        lock.withLock {
            store.atomic {
                val state = domainBytes(STATE)?.let(::decodeState).objectValue()
                if (state.string("binding") != profile.binding || !state.bool("joined") || state["pending"] is JsonObject) return@atomic true
                val local = syncData()
                PortableData.version(local)
                val frontiers = state["model"].objectValue()["frontiers"].objectValue()
                val layout = local["setting"].objectValue().filterKeys { it in SyncModel.layoutFields }
                SyncModel.project(local, frontiers) != state["shadow"].objectValue() || JsonObject(layout) != state["layout"].objectValue()
            }
        }
    }

    suspend fun previewRestore(
        profile: WebDavProfile, selected: SyncFile, includeLayout: Boolean, checkConnection: suspend () -> Unit = {},
    ): RestorePreview = withContext(Dispatchers.IO) {
        require(SyncFile.parse(selected.name) == selected)
        val remote = client(profile)
        val model = lock.withLock { remote.read(selected) }
        checkConnection()
        backup.prepare(RestoreSource.WEBDAV, includeLayout, verify = {
            checkConnection()
            lock.withLock { remote.readVerifiedContent(selected) }
        }) { local -> restoreInput(model, local, includeLayout) }
    }

    suspend fun sync(profile: WebDavProfile): Int = withContext(Dispatchers.IO) {
        lock.withLock {
            val trace = SyncTrace(diagnostics)
            try {
                SyncEngine(RoomSyncStore(store), storage, trace).sync(profile.binding, DavClient(profile, http, trace, storage))
            } catch (error: Error) {
                // Record before coroutine unwinding clears the active stage, including supervised workers.
                runCatching { diagnostics?.fatal(error) }
                throw error
            } finally { diagnostics?.finishSync() }
        }
    }

    private fun client(profile: WebDavProfile) = DavClient(profile, http, storage = storage)
}

internal fun restoreInput(model: JsonObject, local: JsonObject, includeLayout: Boolean): JsonObject {
    val input = SyncModel.materialize(model.getValue("state").objectValue(), local).toMutableMap()
    input["data_version"] = JsonPrimitive(PortableData.VERSION)
    if (includeLayout) input["setting"] = JsonObject(input["setting"].objectValue() +
        model["recovery"].objectValue()["layout"].objectValue().filterKeys { it in SyncModel.layoutFields })
    return JsonObject(input)
}

internal class DavClient(
    profile: WebDavProfile, http: JhsHttp, private val trace: SyncTrace = SyncTrace(null),
    private val storage: SyncFiles? = null,
) {
    private val transfer = WebDavTransfer(profile, http)
    private val folder = transfer.base.newBuilder().addPathSegment("JHS-同步").addPathSegment("").build()

    suspend fun verify() {
        val result = propfind(transfer.base, DavStep.TEST)
        val root = try {
            parseDirectory(result.text)
        } catch (_: Exception) {
            throw WebDavHttpException(result.code, DavStep.TEST, false, reason = DavFailure.INVALID_DIRECTORY)
        }
        val statuses = root.getElementsByTagNameNS("DAV:", "status")
        if ((0 until statuses.length).none { success.containsMatchIn(statuses.item(it).textContent.orEmpty()) }) {
            throw WebDavHttpException(result.code, DavStep.TEST, false, reason = DavFailure.DIRECTORY_DENIED)
        }
    }

    suspend fun ensureDirectory() {
        if (propfind(folder, DavStep.DIRECTORY, accepted = 404).code == 404) {
            transfer.request(folder, DavStep.CREATE, accepted = 405)
            propfind(folder, DavStep.DIRECTORY)
        }
    }

    private fun parseDirectory(xml: String): Element {
        require(!Regex("<!\\s*(?:DOCTYPE|ENTITY)", RegexOption.IGNORE_CASE).containsMatchIn(xml)) { "同步目录 XML 无效。" }
        val builder = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }.newDocumentBuilder()
        builder.setEntityResolver { _, _ -> throw IOException("同步目录包含外部实体。") }
        val root = builder.parse(InputSource(xml.reader())).documentElement
        require(root.namespaceURI == "DAV:" && root.localName == "multistatus") { "同步目录列表格式无效。" }
        return root
    }

    private val success = Regex("\\s2\\d\\d(?:\\s|$)")

    suspend fun files(): List<SyncFile> {
        val root = parseDirectory(propfind(folder, DavStep.LIST).text)
        val directory = folder.pathSegments.dropLast(1)
        val files = linkedMapOf<String, SyncFile>()
        for (response in children(root, "response")) {
            val href = children(response, "href").singleOrNull()?.textContent?.trim().orEmpty()
            require(href.isNotEmpty() && !href.contains('\\'))
            val url = folder.resolve(href) ?: error("无法读取同步目录路径。")
            require(SessionBoundary.sameOrigin(url, folder) && url.query == null && url.fragment == null &&
                url.username.isEmpty() && url.password.isEmpty()) {
                "同步目录路径越界。"
            }
            // DAV may list the collection itself with or without its trailing slash.
            // Compare decoded segments so percent-escape case cannot change the path boundary.
            val path = url.pathSegments
            if (path == directory || path == folder.pathSegments) continue
            require(path.size == folder.pathSize && path.dropLast(1) == directory) { "同步目录包含非直接文件路径。" }
            val name = path.last()
            require('/' !in name && '\\' !in name)
            if (!name.startsWith("sync_v")) continue
            val okay = children(response, "propstat").any { status ->
                val code = children(status, "status").singleOrNull()?.textContent.orEmpty()
                val resource = children(status, "prop").singleOrNull()?.let { children(it, "resourcetype").singleOrNull() }
                success.containsMatchIn(code) && resource != null && (0 until resource.childNodes.length)
                    .none { resource.childNodes.item(it) is Element }
            }
            require(okay) { "WebDAV 未返回完整的同步文件类型。" }
            files[name] = SyncFile.parse(name)
        }
        return files.values.toList()
    }

    suspend fun readVerifiedContent(file: SyncFile, step: DavStep = DavStep.READ, output: OutputStream? = null) {
        val digest = MessageDigest.getInstance("SHA-256")
        trace.mark(if (step == DavStep.READ_BACK) SyncStage.READ_BACK else SyncStage.GET)
        val response = transfer.request(fileUrl(file), step, receive = { bytes, size ->
            digest.update(bytes, 0, size)
            output?.write(bytes, 0, size)
        })
        trace.mark(SyncStage.VERIFY, response.size.toLong())
        if (digest.digest().hex() != file.hash) throw RestoreChangedException()
    }

    suspend fun read(file: SyncFile): JsonObject {
        val tmp = storage?.temporary() ?: File.createTempFile("dav-", ".tmp")
        try {
            tmp.outputStream().buffered().use { readVerifiedContent(file, output = it) }
            return decodeSnapshot(file, tmp, trace)
        } finally { tmp.delete() }
    }

    suspend fun publish(upload: PendingUpload) = publish(upload.file, upload.body.asRequestBody(), upload.body.length())

    suspend fun publish(file: SyncFile, content: String) {
        require(sha256(content) == file.hash)
        publish(file, content.toRequestBody(), content.length.toLong())
    }

    private suspend fun missing(target: HttpUrl): Boolean {
        // 123 signs GET download hops. Close probe bodies immediately, including on a HEAD fallback.
        if (!transfer.pan123) {
            try {
                return transfer.request(target, DavStep.HEAD_PROBE, accepted = 404).code == 404
            } catch (e: WebDavHttpException) {
                if (e.code != 405 && e.code != 501 && e.reason != DavFailure.REDIRECT_FORBIDDEN) throw e
            }
        }
        return transfer.request(target, DavStep.PROBE, accepted = 404).code == 404
    }

    private suspend fun publish(file: SyncFile, body: RequestBody, length: Long) {
        val target = fileUrl(file)
        trace.mark(SyncStage.PROBE)
        if (missing(target)) {
            trace.mark(SyncStage.PUT, length)
            transfer.request(target, DavStep.UPLOAD, mapOf("If-None-Match" to "*", "Content-Type" to "text/plain"),
                accepted = 412, upload = body)
        }
        readVerifiedContent(file, DavStep.READ_BACK)
        trace.mark(SyncStage.LIST)
        check(files().any { it.name == file.name }) { "等待 WebDAV 列出已上传的快照。" }
    }

    private fun children(parent: Element, name: String): List<Element> =
        (0 until parent.childNodes.length).mapNotNull { parent.childNodes.item(it) as? Element }
            .filter { it.namespaceURI == "DAV:" && it.localName == name }

    private fun fileUrl(file: SyncFile) = folder.newBuilder().setPathSegment(folder.pathSize - 1, file.name).build()

    private suspend fun propfind(url: HttpUrl, step: DavStep, accepted: Int? = null) = transfer.request(url, step,
        mapOf("Depth" to (if (step == DavStep.LIST) "1" else "0"), "Content-Type" to "application/xml"),
        """<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>""",
        accepted,
    )
}
