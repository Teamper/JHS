package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.data.DavSyncStatus
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.data.SyncRepository
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.mine.WebDavScreen
import io.github.teamper.jhs.mine.WebDavViewModel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.WebDavProfile
import java.lang.reflect.Proxy
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.flowOf
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class WebDavSettingsDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun directoryAccessAndPreviousSyncFailureHaveSeparateTimesAndResetWhenChangingAccount() {
        val saved = WebDavProfile.from("https://dav.invalid/files", "fixture", "")
        val previous = Instant.parse("2024-04-12T15:00:00Z")
        val sync = object : SyncRepository by unused<SyncRepository>() {
            override val status = flowOf(DavSyncStatus(DavPhase.FAILED, previous.toEpochMilli(),
                error = "读取快照失败（HTTP 302）", binding = saved.binding))
            override suspend fun profile() = saved
            override suspend fun test(profile: WebDavProfile) = Unit
        }
        val prefs = object : PreferencesRepository by unused<PreferencesRepository>() {
            override val values = flowOf(Preferences())
        }
        val model = compose.runOnUiThread { WebDavViewModel(sync, prefs) {} }
        try {
            compose.setContent {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    WebDavScreen(model, PaddingValues())
                }
            }
            compose.waitUntilAtLeastOneExists(hasText("同步失败"), 5_000)
            compose.onNodeWithText("测试目录").performScrollTo().performClick()
            compose.waitUntilAtLeastOneExists(hasText("目录可访问"), 5_000)
            val format = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.systemDefault())
            val testedAt = requireNotNull(model.state.value.directoryTest?.at)
            compose.onNodeWithText("目录连接测试").assertExists()
            compose.onNodeWithText(format.format(Instant.ofEpochMilli(testedAt)) + "\n仅检查目录，未读写快照").assertExists()
            compose.onNodeWithText("上次同步").assertExists()
            compose.onNodeWithText("同步失败").assertExists()
            compose.onNodeWithText(format.format(previous) + "\n读取快照失败（HTTP 302）").assertExists()
            compose.onNodeWithText("WebDAV 连通").assertDoesNotExist()
            compose.onNodeWithText("同步完成").assertDoesNotExist()

            compose.onNode(hasSetTextAction() and hasText("fixture")).performTextReplacement("other")
            compose.waitUntilAtLeastOneExists(hasText("尚未同步"), 5_000)
            compose.onNodeWithText("尚未测试").assertExists()
            compose.onNodeWithText("目录可访问").assertDoesNotExist()
            compose.onNodeWithText("HTTP 302", substring = true).assertDoesNotExist()
        } finally {
            compose.runOnUiThread { model.viewModelScope.cancel() }
        }
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> throw AssertionError("Unexpected call: $method")
    } as T
}
