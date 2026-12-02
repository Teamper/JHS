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

data class DiagnosticEntry(
    val at: Instant,
    val event: DiagnosticEvent,
    val httpStatus: Int?,
    val reason: DiagnosticReason?,
) {
    val summary: String get() = listOfNotNull(event.label, httpStatus?.let { "HTTP $it" }, reason?.label).joinToString(" · ")
}

class DiagnosticsLogger {
    private val recent = MutableStateFlow(emptyList<DiagnosticEntry>())
    val entries = recent.asStateFlow()

    fun record(event: DiagnosticEvent, error: Throwable? = null, httpStatus: Int? = null) {
        if (error is CancellationException) return
        val code = (httpStatus ?: (error as? HttpStatusException)?.code)?.takeIf { it in 100..599 }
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
        val entry = DiagnosticEntry(Instant.now(), event, code, reason)
        recent.update { (it + entry).takeLast(100) }
    }

    fun clear() { recent.value = emptyList() }

    fun report(): String = recent.value.asReversed().joinToString("\n", prefix = "JHS Android 诊断报告\n") {
        "${it.at}  ${it.summary}"
    }
}
