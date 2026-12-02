package io.github.teamper.jhs.diagnostics

import java.io.IOException
import kotlinx.coroutines.CancellationException
import org.junit.Assert.*
import org.junit.Test

class DiagnosticsLoggerTest {
    @Test fun reportsOnlyFixedMetadataFromFailures() {
        val diagnostics = DiagnosticsLogger()
        val secrets = listOf("fixture-bearer", "fixture-cookie", "fixture-api-key", "fixture-password", "fixture-url-user")
        val error = IOException(
            "Authorization: Bearer ${secrets[0]}\nCookie: session=${secrets[1]}\nX-API-Key: ${secrets[2]}",
            IllegalArgumentException("https://${secrets[4]}:${secrets[3]}@example.invalid/private"),
        )
        diagnostics.record(DiagnosticEvent.CLOUD_FAILURE, error, httpStatus = 503)
        diagnostics.record(DiagnosticEvent.PARSE_FAILURE, IllegalArgumentException(secrets[3]), httpStatus = -1)
        diagnostics.record(DiagnosticEvent.NETWORK_FAILURE, CancellationException(secrets[0]))

        val report = diagnostics.report()
        assertTrue(report.contains("云盘提交异常 · HTTP 503 · 读写异常"))
        assertTrue(report.contains("响应解析失败 · 格式无效"))
        for (secret in secrets + "example.invalid") assertFalse(report.contains(secret))
        assertEquals(2, diagnostics.entries.value.size)
    }

    @Test fun evictsOldEntriesAndClearsTheReport() {
        val diagnostics = DiagnosticsLogger()
        repeat(105) { diagnostics.record(DiagnosticEvent.NETWORK_FAILURE, httpStatus = 400 + it) }
        val entries = diagnostics.entries.value
        assertEquals(100, entries.size)
        assertEquals(405, entries.first().httpStatus)
        assertEquals(504, entries.last().httpStatus)
        assertTrue(diagnostics.report().lineSequence().drop(1).first().contains("HTTP 504"))
        diagnostics.clear()
        assertTrue(diagnostics.entries.value.isEmpty())
        assertFalse(diagnostics.report().contains("HTTP"))
    }
}
