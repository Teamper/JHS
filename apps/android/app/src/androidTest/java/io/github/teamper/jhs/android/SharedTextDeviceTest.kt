package io.github.teamper.jhs.android

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.parsers.SHARE_TEXT_LIMIT
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class SharedTextDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun send(text: String) = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_SEND)
        .setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)

    @Test fun onlyExplicitPlainTextIsConsumedAndHistoryIsNotANewRequest() {
        val text = "https://javdb.com/v/Abc"
        val valid = send(text).putExtra(Intent.EXTRA_SUBJECT, "作品标题")
        assertEquals("作品标题\n$text", valid.sharedText()?.text)
        val plainClip = send(text).apply {
            removeExtra(Intent.EXTRA_TEXT)
            clipData = ClipData.newPlainText("分享文本", text)
        }
        assertEquals(text, plainClip.sharedText()?.text)
        assertNull(valid.sharedText(restored = true))
        assertNull(send(text).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY).sharedText())
        assertNull(send(text).setAction(Intent.ACTION_VIEW).sharedText())
        for (invalid in listOf(send(text).setType("text/html"), send(text).setAction(Intent.ACTION_SEND_MULTIPLE),
            send(text).putExtra(Intent.EXTRA_STREAM, Uri.parse("content://test/secret")),
            send(text).apply { clipData = ClipData.newRawUri("uri", Uri.parse("content://test/secret")) },
            send("a".repeat(SHARE_TEXT_LIMIT + 1)), send(text).apply { removeExtra(Intent.EXTRA_TEXT) })) {
            val input = requireNotNull(invalid.sharedText())
            assertTrue(input.text.isEmpty())
            assertNotNull(input.error)
        }
    }

    @Test fun coldPreviewSurvivesRotationAndANewShareReplacesTheOldConfirmationWithoutAnyWrite() {
        val store = (context.applicationContext as JhsApplication).graph.store
        val before = runBlocking { store.data() }
        ActivityScenario.launch<MainActivity>(send("ＡＢＣ－１２３ abc-123 bad ABC-456")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use { scenario ->
            compose.waitUntilAtLeastOneExists(hasText("已选 2 项"), 20_000)
            compose.onNodeWithTag("main-dock").assertDoesNotExist()
            compose.onNodeWithText("有效 2 · 重复 1 · 无效 1").assertExists()
            compose.onNode(hasText("ABC-456") and hasClickAction()).performScrollTo().performClick()
            scenario.recreate()
            compose.waitUntilAtLeastOneExists(hasText("已选 1 项"), 20_000)
            compose.onNodeWithText("收藏").performScrollTo().performClick()
            compose.onNodeWithText("确认修改").assertExists()
            scenario.onActivity { it.startActivity(send("标题 https://javdb.com/v/sample")) }
            compose.waitUntilAtLeastOneExists(hasText("打开 JavDB 作品详情"), 10_000)
            compose.onNodeWithText("确认修改").assertDoesNotExist()
            compose.onNodeWithTag("share-text").performTextReplacement("FC2-1234567")
            compose.waitUntilAtLeastOneExists(hasText("识别为 FC2-PPV-1234567"), 8_000)
            compose.onNodeWithText("精确搜索").assertExists()
            compose.onNodeWithText("取消").performScrollTo().performClick()
            compose.waitUntilDoesNotExist(hasTestTag("share-review"), 8_000)
        }
        assertEquals(before, runBlocking { store.data() })
    }

    @Test fun warmShareWaitsForTheSettingsDraftAndDoesNotReappearAfterDismissal() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            compose.waitUntilAtLeastOneExists(hasContentDescription("设置"), 25_000)
            compose.onNodeWithContentDescription("设置").performClick()
            val theme = hasText("主题") and hasClickAction()
            val value = if (compose.onAllNodes(theme and hasText("浅色")).fetchSemanticsNodes().isEmpty()) "浅色" else "深色"
            compose.onNode(theme).performClick()
            compose.onNode(hasText(value) and !hasText("主题") and hasClickAction()).performClick()
            compose.waitUntilAtLeastOneExists(theme and hasText(value), 8_000)
            scenario.onActivity { it.startActivity(send("ABC-789")) }
            compose.waitForIdle()
            compose.onNodeWithTag("share-review").assertDoesNotExist()
            compose.onNode(theme and hasText(value)).assertExists()
            compose.onNodeWithContentDescription("返回").performClick()
            compose.onNodeWithText("放弃未保存的设置？").assertExists()
            compose.onNodeWithText("放弃修改").performClick()
            compose.waitUntilAtLeastOneExists(hasText("识别为 ABC-789"), 10_000)
            compose.onNodeWithText("取消").performClick()
            scenario.recreate()
            compose.waitUntilAtLeastOneExists(hasTestTag("main-dock"), 20_000)
            compose.onNodeWithTag("share-review").assertDoesNotExist()
        }
    }
}
