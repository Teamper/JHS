package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.GlassRoot
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.diagnostics.DavStep
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.mine.DiagnosticsScreen
import io.github.teamper.jhs.mine.DiagnosticsViewModel
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DiagnosticsDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun showsCopiesAndClearsOnlyTheRedactedReport() {
        val logger = DiagnosticsLogger(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)
        logger.record(DiagnosticEvent.PARSE_FAILURE, IllegalArgumentException("https://fixture:fixture-password@example.invalid"))
        logger.recordWebDav(DavStep.READ, true, 1, DavFailure.UNSUPPORTED_HOST, 302)
        val davSummary = "WebDAV 同步异常 · 下载快照（GET） · 下载节点 · 已跳转 1 次 · HTTP 302 · 下载节点域名不受支持。"
        val model = DiagnosticsViewModel(logger)
        var copied = ""
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(surface = {
                    DiagnosticsScreen(model, PaddingValues(top = 32.dp)) { copied = it }
                }, overlay = {})
            }
        }

        compose.onNodeWithText("响应解析失败 · 格式无效").assertIsDisplayed()
        compose.onNodeWithText(davSummary).assertIsDisplayed()
        compose.onNodeWithText("复制报告").performClick()
        compose.runOnIdle {
            assertTrue(copied.contains("响应解析失败"))
            assertTrue(copied.startsWith("JHS Android 诊断报告 · 格式 2 · v${BuildConfig.VERSION_NAME} · 构建 ${BuildConfig.VERSION_CODE}"))
            assertTrue(copied.contains(davSummary))
            assertFalse(copied.contains("fixture-password"))
        }
        compose.onNodeWithText("清空日志").performClick()
        compose.onNodeWithText("确认").performClick()
        compose.onNodeWithText("暂无诊断记录").assertIsDisplayed()
        compose.onNodeWithText("复制报告").assertIsNotEnabled()
    }
}
