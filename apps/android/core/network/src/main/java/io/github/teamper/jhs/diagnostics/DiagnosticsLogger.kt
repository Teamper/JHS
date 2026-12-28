package io.github.teamper.jhs.diagnostics

import io.github.teamper.jhs.session.HttpStatusException
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
enum class DiagnosticEvent(val label: String) {
    SYNC_STAGE("WebDAV 同步"),
    FATAL("未捕获异常"),
    PROCESS_EXIT("上次进程退出"),
    NETWORK_FAILURE("网络请求失败"),
    WEBDAV_FAILURE("WebDAV 同步异常"),
    CLOUD_SUBMIT("提交云盘任务"),
    CLOUD_FAILURE("云盘提交异常"),
    PARSE_FAILURE("响应解析失败"),
    LIBRARY_SKIP("片库补全 · 无有效番号或无需补全"),
    LIBRARY_CACHE("片库补全 · 命中缓存"),
    LIBRARY_COOLDOWN("片库补全 · 失败冷却中"),
    LIBRARY_DETAIL_MISS("片库补全 · 详情失败或身份不符"),
    LIBRARY_SEARCH_FAILURE("片库补全 · 搜索失败"),
    LIBRARY_NO_MATCH("片库补全 · 无精确候选"),
    LIBRARY_COVER_REJECTED("片库补全 · 封面地址已过滤"),
}

@Serializable
enum class DiagnosticReason(val label: String) {
    DNS("地址解析失败"),
    TLS("安全连接失败"),
    TIMEOUT("连接超时或中断"),
    IO("读写异常"),
    INVALID_DATA("格式无效"),
    OTHER("操作异常"),
}

@Serializable
enum class DavStep(val method: String, val label: String) {
    TEST("PROPFIND", "测试连接"),
    DIRECTORY("PROPFIND", "检查同步目录"),
    CREATE("MKCOL", "创建同步目录"),
    LIST("PROPFIND", "列出同步快照"),
    READ("GET", "下载快照"),
    HEAD_PROBE("HEAD", "检查待上传快照"),
    PROBE("GET", "检查待上传快照"),
    UPLOAD("PUT", "上传快照"),
    READ_BACK("GET", "回读上传快照"),
}

@Serializable
enum class DavFailure(val label: String) {
    INVALID_DIRECTORY("服务未返回有效的 WebDAV 目录信息。"),
    DIRECTORY_DENIED("请核对账号及目录读取权限。"),
    RESPONSE_URL("响应地址与请求不一致。"),
    REDIRECT_FORBIDDEN("此操作不允许跳转，请检查 WebDAV 地址。"),
    TOO_MANY_REDIRECTS("下载跳转次数超过限制。"),
    MISSING_LOCATION("下载跳转缺少唯一的地址。"),
    INVALID_LOCATION("下载跳转地址无效。"),
    INSECURE_LOCATION("禁止从 HTTPS 跳转到非安全地址。"),
    OUTSIDE_DIRECTORY("下载地址超出同步目录。"),
    UNSUPPORTED_LOCATION("下载地址不受支持。"),
    UNSUPPORTED_HOST("下载节点域名不受支持。"),
    UNSUPPORTED_PORT("下载端口不受支持。"),
    UNSUPPORTED_PATH("下载节点路径不受支持。"),
    REDIRECT_LOOP("下载跳转形成循环。"),
    TLS("安全连接失败，请检查 HTTPS 证书。"),
    TIMEOUT("连接超时。"),
    DNS("无法连接主机。"),
    IO("读取失败，请检查网络和同步目录。"),
}

@Serializable
enum class DavNode(val label: String) { ORIGIN("原站"), DOWNLOAD("下载节点") }

@Serializable
data class DavDiagnostic(
    val step: DavStep,
    val node: DavNode,
    val redirects: Int?,
    val reason: DavFailure?,
)

@Serializable
enum class SyncStage {
    LIST, PENDING, GET, VERIFY, DECRYPT, PARSE, MERGE, MATERIALIZE, ENCRYPT, DB_COMMIT, PROBE, PUT, READ_BACK, FINALIZE,
}

@Serializable
data class SyncProgress(
    val stage: SyncStage, val elapsedMs: Long, val bytes: Long?, val records: Int?,
    val freeHeap: Long, val maxHeap: Long,
)

@Serializable
data class DiagnosticEntry(
    val timestamp: Long,
    val event: DiagnosticEvent,
    val httpStatus: Int?,
    val reason: DiagnosticReason?,
    val dav: DavDiagnostic? = null,
    val progress: SyncProgress? = null,
    val exceptionClass: String? = null,
    val exitReason: Int? = null,
) {
    val at: Instant get() = Instant.ofEpochMilli(timestamp)
    val summary: String get() = listOfNotNull(
        event.label, exceptionClass, exitReason?.let {
            when (it) {
                2 -> "信号终止"
                3 -> "系统内存不足"
                4 -> "应用崩溃"
                5 -> "原生崩溃"
                6 -> "应用无响应"
                9 -> "资源占用过高"
                else -> "系统原因码 $it"
            }
        },
        progress?.stage?.name, progress?.let { "累计 ${it.elapsedMs} ms" },
        progress?.bytes?.let { "$it B" }, progress?.records?.let { "$it 条" },
        progress?.let { "堆可用/上限 ${it.freeHeap / 1048576}/${it.maxHeap / 1048576} MiB" },
        dav?.step?.let { "${it.label}（${it.method}）" }, dav?.node?.label,
        dav?.redirects?.let { "已跳转 ${it} 次" }, httpStatus?.let { "HTTP $it" }, dav?.reason?.label, reason?.label,
    ).joinToString(" · ")
}

@Serializable
private data class Journal(val lastExit: Long = 0, val entries: List<DiagnosticEntry> = emptyList())

class DiagnosticsLogger(versionName: String? = null, versionCode: Int? = null, private val file: File? = null) {
    private val title = buildString {
        append("JHS Android 诊断报告 · 格式 2")
        if (versionName != null && versionName.matches(Regex("""[0-9]{1,6}(\.[0-9]{1,6}){1,3}"""))) append(" · v$versionName")
        if (versionCode != null && versionCode > 0) append(" · 构建 $versionCode")
    }
    private var journal = try {
        if (file != null && file.length() in 1..131072) Json.decodeFromString<Journal>(file.readText())
        else Journal()
    } catch (_: Exception) { Journal() }
    @Volatile private var current: SyncProgress? = null
    private val recent = MutableStateFlow(journal.entries.takeLast(100))
    val entries = recent.asStateFlow()

    fun record(event: DiagnosticEvent, error: Throwable? = null, httpStatus: Int? = null) {
        if (error is CancellationException) return
        val code = httpStatus ?: (error as? HttpStatusException)?.code
        // Only fixed categories and status codes enter the buffer.
        val reason = when (error) {
            null, is HttpStatusException -> null
            is UnknownHostException -> DiagnosticReason.DNS
            is SSLException -> DiagnosticReason.TLS
            is InterruptedIOException -> DiagnosticReason.TIMEOUT
            is IOException -> DiagnosticReason.IO
            is IllegalArgumentException -> DiagnosticReason.INVALID_DATA
            else -> DiagnosticReason.OTHER
        }
        append(event, code, reason)
    }

    fun recordWebDav(step: DavStep, downloadNode: Boolean, redirects: Int, reason: DavFailure?, httpStatus: Int? = null) {
        val node = if (downloadNode) DavNode.DOWNLOAD else DavNode.ORIGIN
        val dav = DavDiagnostic(step, node, redirects.takeIf { it in 0..5 }, reason)
        append(DiagnosticEvent.WEBDAV_FAILURE, httpStatus, null, dav)
    }

    private fun append(event: DiagnosticEvent, code: Int?, reason: DiagnosticReason?, dav: DavDiagnostic? = null) {
        add(DiagnosticEntry(System.currentTimeMillis(), event, code?.takeIf { it in 100..599 }, reason, dav))
    }

    fun stage(stage: SyncStage, elapsedMs: Long, bytes: Long? = null, records: Int? = null) {
        val runtime = Runtime.getRuntime()
        val progress = SyncProgress(stage, elapsedMs, bytes, records,
            runtime.maxMemory() - runtime.totalMemory() + runtime.freeMemory(), runtime.maxMemory())
        current = progress
        add(DiagnosticEntry(System.currentTimeMillis(), DiagnosticEvent.SYNC_STAGE, null, null, progress = progress))
    }

    fun finishSync() { current = null }

    @Synchronized fun processExit(timestamp: Long, reason: Int) {
        if (timestamp <= journal.lastExit) return
        journal = journal.copy(lastExit = timestamp)
        add(DiagnosticEntry(timestamp, DiagnosticEvent.PROCESS_EXIT, null, null, exitReason = reason))
    }

    fun fatal(error: Throwable) {
        // Never serialize a Throwable, message, stack, cause or system exit description.
        val name = error.javaClass.simpleName.take(96).takeIf { it.all(Char::isJavaIdentifierPart) }
        add(DiagnosticEntry(System.currentTimeMillis(), DiagnosticEvent.FATAL, null, null,
            progress = current, exceptionClass = name))
    }

    @Synchronized private fun add(entry: DiagnosticEntry) = save((recent.value + entry).takeLast(100))

    @Synchronized fun clear() = save(emptyList())

    private fun save(entries: List<DiagnosticEntry>) {
        recent.value = entries
        journal = journal.copy(entries = entries)
        if (file == null) return
        try {
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.outputStream().use {
                it.write(Json.encodeToString(journal).encodeToByteArray())
                it.fd.sync()
            }
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) { /* Logging must not disrupt sync or replace the last good journal. */ }
    }

    fun report(): String = recent.value.asReversed().joinToString("\n", prefix = "$title\n") {
        "${it.at}  ${it.summary}"
    }
}
