package io.github.teamper.jhs.diagnostics

import io.github.teamper.jhs.session.HttpStatusException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import java.time.Instant
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

enum class DiagnosticEvent(val label: String) {
    NETWORK_FAILURE("网络请求失败"),
    WEBDAV_FAILURE("WebDAV 同步异常"),
    CLOUD_SUBMIT("提交云盘任务"),
    CLOUD_FAILURE("云盘提交异常"),
    PARSE_FAILURE("响应解析失败"),
}

enum class DiagnosticReason(val label: String) {
    DNS("地址解析失败"),
    TLS("安全连接失败"),
    TIMEOUT("连接超时或中断"),
    IO("读写异常"),
    INVALID_DATA("格式无效"),
    OTHER("操作异常"),
}

enum class DavStep(val method: String, val label: String) {
    TEST("PROPFIND", "测试连接"),
    DIRECTORY("PROPFIND", "检查同步目录"),
    CREATE("MKCOL", "创建同步目录"),
    LIST("PROPFIND", "列出同步快照"),
    READ("GET", "下载快照"),
    PROBE("GET", "检查待上传快照"),
    UPLOAD("PUT", "上传快照"),
    READ_BACK("GET", "回读上传快照"),
}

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

enum class DavNode(val label: String) { ORIGIN("原站"), DOWNLOAD("下载节点") }

data class DavDiagnostic(
    val step: DavStep,
    val node: DavNode,
    val redirects: Int?,
    val reason: DavFailure?,
)

data class DiagnosticEntry(
    val at: Instant,
    val event: DiagnosticEvent,
    val httpStatus: Int?,
    val reason: DiagnosticReason?,
    val dav: DavDiagnostic? = null,
) {
    val summary: String get() = listOfNotNull(
        event.label, dav?.step?.let { "${it.label}（${it.method}）" }, dav?.node?.label,
        dav?.redirects?.let { "已跳转 ${it} 次" }, httpStatus?.let { "HTTP $it" }, dav?.reason?.label, reason?.label,
    ).joinToString(" · ")
}

class DiagnosticsLogger(versionName: String? = null, versionCode: Int? = null) {
    private val title = buildString {
        append("JHS Android 诊断报告 · 格式 2")
        if (versionName != null && versionName.matches(Regex("""[0-9]{1,6}(\.[0-9]{1,6}){1,3}"""))) append(" · v$versionName")
        if (versionCode != null && versionCode > 0) append(" · 构建 $versionCode")
    }
    private val recent = MutableStateFlow(emptyList<DiagnosticEntry>())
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
        val entry = DiagnosticEntry(Instant.now(), event, code?.takeIf { it in 100..599 }, reason, dav)
        recent.update { (it + entry).takeLast(100) }
    }

    fun clear() { recent.value = emptyList() }

    fun report(): String = recent.value.asReversed().joinToString("\n", prefix = "$title\n") {
        "${it.at}  ${it.summary}"
    }
}
