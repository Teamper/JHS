package io.github.teamper.jhs.data

import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.diagnostics.DavNode
import io.github.teamper.jhs.diagnostics.DavStep
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.sync.WebDavHttpException
import io.github.teamper.jhs.sync.WebDavIoException
import java.io.IOException
import kotlinx.coroutines.CancellationException
import org.junit.Assert.*
import org.junit.Test

class WebDavDiagnosticsTest {
    @Test fun redirectRejectionRetainsTheActualStepNodeAndReason() {
        val reasons = listOf(
            DavFailure.INSECURE_LOCATION, DavFailure.UNSUPPORTED_PORT, DavFailure.UNSUPPORTED_HOST,
            DavFailure.UNSUPPORTED_LOCATION, DavFailure.INVALID_LOCATION, DavFailure.REDIRECT_LOOP,
        )
        for (reason in reasons) {
            val logger = DiagnosticsLogger()
            val error = WebDavHttpException(302, DavStep.READ, anonymous = true, downloadNode = true,
                reason = reason, redirects = 2)
            logger.recordWebDavFailure(error)
            assertEquals("WebDAV 下载快照失败（HTTP 302）。${reason.label}", webDavError(error))
            val summary = "WebDAV 同步异常 · 下载快照（GET） · 下载节点 · 已跳转 2 次 · HTTP 302 · ${reason.label}"
            assertEquals(summary, logger.entries.value.single().summary)
            assertTrue(logger.report().endsWith(summary))
        }
    }

    @Test fun anAnonymousReturnToTheOriginIsNotMisidentifiedAsADownloadNode() {
        val logger = DiagnosticsLogger()
        val error = WebDavHttpException(404, DavStep.PROBE, anonymous = true, downloadNode = false, redirects = 2)
        logger.recordWebDavFailure(error)
        val entry = logger.entries.value.single()
        assertEquals(DavNode.ORIGIN, entry.dav?.node)
        assertEquals("WebDAV 同步异常 · 检查待上传快照（GET） · 原站 · 已跳转 2 次 · HTTP 404", entry.summary)
        assertTrue(webDavError(error).orEmpty().contains("下载链接不可用"))
    }

    @Test fun ioFailuresHaveNoInventedHttpStatusAndUnknownErrorsRetainNoRemoteText() {
        val logger = DiagnosticsLogger()
        val io = WebDavIoException(DavStep.READ_BACK, anonymous = true, downloadNode = true,
            reason = DavFailure.TIMEOUT, redirects = 1)
        logger.recordWebDavFailure(io)
        assertEquals("WebDAV 回读上传快照失败。连接超时。", webDavError(io))
        assertEquals("WebDAV 同步异常 · 回读上传快照（GET） · 下载节点 · 已跳转 1 次 · 连接超时。",
            logger.entries.value.single().summary)
        val message = "fixture message https://user:password@fixture.invalid/private?token=fixture"
        logger.recordWebDavFailure(CancellationException(message))
        logger.recordWebDavFailure(IOException(message))
        logger.recordWebDavFailure(HttpStatusException(404))
        assertEquals(3, logger.entries.value.size)
        assertEquals("WebDAV 同步异常 · HTTP 404", logger.entries.value.last().summary)
        assertFalse(logger.report().contains("fixture"))
        assertFalse(webDavError(IOException(message)).orEmpty().contains("fixture"))
    }
}
