package io.github.teamper.jhs.sync

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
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
            parse("sync_v1_${replica}_${sequence.toString().padStart(16, '0')}_${date.format(time)}_${sha256(content)}.json")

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
fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }

class WebDavSyncService(private val store: LibraryStore, private val backup: PortableBackupService, private val http: JhsHttp) {
    private val lock = Mutex()

    suspend fun test(profile: WebDavProfile) = withContext(Dispatchers.IO) { client(profile).verify() }

    suspend fun history(profile: WebDavProfile): List<SyncFile> = client(profile).files().sortedByDescending { it.createdAt }

    suspend fun hasPendingChanges(profile: WebDavProfile): Boolean = withContext(Dispatchers.IO) {
        store.atomic {
            val state = domain(STATE).objectValue()
            if (state.string("binding") != profile.binding || !state.bool("joined") || state["pending"] is JsonObject) return@atomic true
            val local = JsonObject(data())
            PortableData.version(local)
            val frontiers = state["model"].objectValue()["frontiers"].objectValue()
            val layout = local["setting"].objectValue().filterKeys { it in SyncModel.layoutFields }
            SyncModel.project(local, frontiers) != state["shadow"].objectValue() || JsonObject(layout) != state["layout"].objectValue()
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
            val client = client(profile)
            client.ensureDirectory()
            val binding = profile.binding
            val saved = store.atomic {
                val native = domain(STATE).objectValue()
                val legacy = domain("jhs_webdav_sync_state_v1").objectValue()
                when {
                    native.string("binding") == binding -> native
                    native.isEmpty() && legacy.string("binding") == binding && legacy.bool("joined") -> legacy
                    else -> buildJsonObject { put("binding", binding); put("replicaId", UUID.randomUUID().toString()) }
                }
            }

            val pending = saved["pending"] as? JsonObject
            val recovered = if (pending != null && pending.string("content") != null) {
                val file = SyncFile.parse(requireNotNull(pending.string("name")))
                client.publish(file, requireNotNull(pending.string("content")))
                JsonObject(saved + mapOf(
                    "pending" to JsonNull,
                    "confirmed" to JsonObject(saved["confirmed"].objectValue() + (file.replicaId to proof(file))),
                )).also { state -> store.atomic { store(STATE, state) } }
            } else saved

            val remote = client.files()
            val newest = remote.groupBy { it.replicaId }.mapValues { (_, group) ->
                val head = group.maxBy { it.sequence }
                require(group.count { it.sequence == head.sequence } == 1) { "同一副本序号存在多份快照。" }
                head
            }
            val confirmed = recovered["confirmed"].objectValue()
            for ((id, value) in confirmed) {
                val prior = value.objectValue()
                val head = newest[id] ?: error("同步目录暂未列出已确认版本。")
                val priorSeq = requireNotNull(prior.number("seq"))
                require(head.sequence > priorSeq || head.sequence == priorSeq && head.name == prior.string("name")) {
                    "同步目录暂未列出已确认版本。"
                }
            }
            val updates = newest.values.filter { it.name != confirmed[it.replicaId].objectValue().string("name") }
            val models = updates.map { client.read(it).getValue("state").objectValue() }
            val replica = requireNotNull(recovered.string("replicaId"))
            val next = store.atomic {
                val data = JsonObject(data())
                PortableData.version(data)
                val old = recovered["model"] as? JsonObject ?: SyncModel.empty()
                SyncModel.validate(old)
                val maximum = (models + old).maxOf(SyncModel::maxVersion)
                check(maximum < SyncModel.maxClock) { "同步逻辑版本超出范围。" }
                val projection = SyncModel.project(data, old["frontiers"].objectValue())
                val version = JsonArray(listOf(JsonPrimitive(maximum + 1), JsonPrimitive(replica)))
                val updated = SyncModel.diff(old, recovered["shadow"].objectValue(), projection, version)
                val joined = SyncModel.prune(models.fold(updated.model, SyncModel::join), Instant.now())
                SyncModel.validate(joined)
                val eligible = (operations().filterNot { it.undone }.map { it.id } +
                    recovered["undoEligible"].arrayValue().mapNotNull { it.stringValue() }).toSet()
                val materialized = SyncModel.materialize(joined, data, eligible)
                val now = Instant.now()
                val layout = data["setting"].objectValue().filterKeys { it in SyncModel.layoutFields }
                val lastSeq = maxOf(recovered.number("seq") ?: 0, newest[replica]?.sequence ?: 0)
                val shouldPublish = updated.changed || old != joined || recovered["layout"].objectValue() != JsonObject(layout) || lastSeq == 0L
                val plan = if (shouldPublish) {
                    require(lastSeq < SyncModel.maxClock)
                    val fields = buildJsonObject {
                        put("schema", 1); put("dataVersion", PortableData.VERSION)
                        put("replicaId", replica); put("seq", lastSeq + 1)
                        put("createdAt", SyncFile.timestamp(now)); put("state", joined)
                        put("recovery", buildJsonObject { put("layout", JsonObject(layout)) })
                    }
                    val content = PortableCrypto.encrypt(fields.toString())
                    SyncFile.create(replica, lastSeq + 1, now, content) to content
                } else null
                val nextState = buildJsonObject {
                    put("binding", binding); put("replicaId", replica)
                    put("seq", plan?.first?.sequence ?: lastSeq); put("joined", true)
                    put("model", joined); put("layout", JsonObject(layout))
                    put("shadow", SyncModel.project(materialized, joined["frontiers"].objectValue()))
                    put("confirmed", JsonObject(newest.mapValues { proof(it.value) }))
                    put("undoEligible", JsonArray(eligible.map(::JsonPrimitive)))
                    put("pending", if (plan == null) JsonNull else buildJsonObject {
                        put("name", plan.first.name); put("content", plan.second)
                    })
                }
                if (PortableData.keys.any { data[it] != materialized[it] }) {
                    apply(materialized + ("data_version" to JsonPrimitive(PortableData.VERSION)))
                }
                store(STATE, nextState)
                plan
            }
            if (next != null) {
                client.publish(next.first, next.second)
                store.atomic {
                    val state = domain(STATE).objectValue()
                    check(state["pending"].objectValue().string("name") == next.first.name)
                    store(STATE, JsonObject(state + mapOf(
                        "pending" to JsonNull,
                        "confirmed" to JsonObject(state["confirmed"].objectValue() + (replica to proof(next.first))),
                        "lastSuccessAt" to JsonPrimitive(Instant.now().toEpochMilli()),
                    )))
                }
            }
            updates.size
        }
    }

    private fun client(profile: WebDavProfile) = DavClient(profile, http)
    private fun proof(file: SyncFile) = buildJsonObject { put("seq", file.sequence); put("name", file.name) }

    private companion object { const val STATE = "jhs_native_webdav_sync_v1" }
}

internal fun restoreInput(model: JsonObject, local: JsonObject, includeLayout: Boolean): JsonObject {
    val input = SyncModel.materialize(model.getValue("state").objectValue(), local).toMutableMap()
    input["data_version"] = JsonPrimitive(PortableData.VERSION)
    if (includeLayout) input["setting"] = JsonObject(input["setting"].objectValue() +
        model["recovery"].objectValue()["layout"].objectValue().filterKeys { it in SyncModel.layoutFields })
    return JsonObject(input)
}

internal class DavClient(profile: WebDavProfile, http: JhsHttp) {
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

    suspend fun readVerifiedContent(file: SyncFile, step: DavStep = DavStep.READ): String {
        val content = transfer.request(fileUrl(file), step).text
        if (sha256(content) != file.hash) throw RestoreChangedException()
        return content
    }

    suspend fun read(file: SyncFile, step: DavStep = DavStep.READ): JsonObject {
        val content = readVerifiedContent(file, step)
        val decoded = Json.parseToJsonElement(PortableCrypto.decrypt(content)) as? JsonObject ?: error("同步快照格式无效。")
        require(decoded.number("schema") == 1L && decoded.number("dataVersion") in 0L..PortableData.VERSION.toLong()) {
            "同步快照来自不支持的数据版本。"
        }
        require(decoded.string("replicaId") == file.replicaId && decoded.number("seq") == file.sequence &&
            decoded.string("createdAt") == file.createdAt) { "同步文件名与内容不一致。" }
        SyncModel.validate(decoded.getValue("state").objectValue())
        return decoded
    }

    suspend fun publish(file: SyncFile, content: String) {
        val target = fileUrl(file)
        val existing = transfer.request(target, DavStep.PROBE, accepted = 404)
        if (existing.code == 404) {
            transfer.request(target, DavStep.UPLOAD, mapOf("If-None-Match" to "*", "Content-Type" to "text/plain"),
                content, accepted = 412)
        } else require(sha256(existing.text) == file.hash) { "远端已有不同内容的同步文件。" }
        read(file, DavStep.READ_BACK)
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
