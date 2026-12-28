package io.github.teamper.jhs.diagnostics

import io.github.teamper.jhs.session.JhsHttp
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class DiagnosticsLoggerTest {
    @Test fun diskJournalSurvivesRestartDeduplicatesExitsAndNeverWritesMessages() {
        val dir = kotlin.io.path.createTempDirectory().toFile()
        try {
            val file = dir.resolve("diagnostics.json")
            val logger = DiagnosticsLogger(file = file)
            val secret = "https://fixture-user:fixture-password@fixture.invalid/?sig=fixture&number=ABC-123"
            repeat(101) { logger.record(DiagnosticEvent.CLOUD_FAILURE, IOException(secret)) }
            logger.recordWebDav(DavStep.READ_BACK, true, 2, DavFailure.TIMEOUT, 504)
            logger.stage(SyncStage.DECRYPT, 125, 12345, 222)
            logger.fatal(OutOfMemoryError(secret))
            logger.processExit(123456, 3)
            dir.resolve("diagnostics.json.tmp").writeText("{")
            val restarted = DiagnosticsLogger(file = file)
            restarted.processExit(123456, 3)
            assertEquals(100, restarted.entries.value.size)
            assertEquals(logger.entries.value, restarted.entries.value)
            assertEquals(1, restarted.entries.value.count { it.event == DiagnosticEvent.PROCESS_EXIT })
            assertTrue(restarted.report().contains("OutOfMemoryError · DECRYPT"))
            assertTrue(restarted.report().contains("系统内存不足"))
            for (text in listOf(file.readText(), restarted.report())) {
                for (token in listOf("fixture", "https", "sig=", "ABC-123")) assertFalse(text.contains(token))
            }
            restarted.clear()
            val cleared = DiagnosticsLogger(file = file)
            cleared.processExit(123456, 3)
            assertTrue(cleared.entries.value.isEmpty())
        } finally { dir.deleteRecursively() }
    }

    @Test fun nonIoResponseFailureResumesCaller() = runBlocking {
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().protocol(Protocol.HTTP_1_1).request(chain.request())
                .code(200).message("fixture").body("bytes".toResponseBody()).build()
        }.build()
        val result = runCatching {
            JhsHttp(transport).request("https://fixture.invalid/".toHttpUrl(), { true },
                receive = { _, _ -> error("fixture") })
        }
        assertTrue(result.exceptionOrNull() is IllegalStateException)
    }

    @Test fun reportFormatAndWebDavSummaryUseOnlyKnownFields() {
        val logger = DiagnosticsLogger("1.0.1", 30)
        logger.recordWebDav(DavStep.READ, downloadNode = true, redirects = 1, DavFailure.UNSUPPORTED_PORT, 302)
        val summary = "WebDAV 同步异常 · 下载快照（GET） · 下载节点 · 已跳转 1 次 · HTTP 302 · 下载端口不受支持。"
        assertEquals(summary, logger.entries.value.single().summary)
        val lines = logger.report().lines()
        assertEquals("JHS Android 诊断报告 · 格式 2 · v1.0.1 · 构建 30", lines.first())
        assertTrue(lines.last().endsWith(summary))

        val invalid = DiagnosticsLogger("1.0.1\nhttps://fixture.invalid?token=fixture", -1)
        invalid.recordWebDav(DavStep.TEST, false, 145678, DavFailure.INVALID_DIRECTORY, 654321)
        assertEquals("JHS Android 诊断报告 · 格式 2", invalid.report().lines().first())
        assertEquals("WebDAV 同步异常 · 测试连接（PROPFIND） · 原站 · 服务未返回有效的 WebDAV 目录信息。",
            invalid.entries.value.single().summary)
    }

    @Test fun deferringWebDavDiagnosticsNeverHidesUnrelated404s() = runBlocking {
        val logger = DiagnosticsLogger()
        val url = "https://fixture.invalid/private?sig=fixture-signature".toHttpUrl()
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().protocol(Protocol.HTTP_1_1).request(chain.request())
                .code(404).message("fixture-server-message").body("fixture-body".toResponseBody()).build()
        }.build()
        val http = JhsHttp(transport, logger)
        for (method in listOf("PROPFIND", "GET")) {
            assertEquals(404, http.request(url, { it == url }, method, reportNetworkFailure = false).code)
        }
        assertTrue(logger.entries.value.isEmpty())
        assertEquals(404, http.request(url, { it == url }).code)
        assertEquals("网络请求失败 · HTTP 404", logger.entries.value.single().summary)
        assertFalse(logger.report().contains("fixture"))
    }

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
