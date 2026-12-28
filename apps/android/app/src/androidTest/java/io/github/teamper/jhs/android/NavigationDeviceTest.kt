package io.github.teamper.jhs.android

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.WindowManager
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.WindowCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class NavigationDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun nightModeKeepsTheThemeSheetAndHonorsTheSavedChoiceForBothBars() {
        compose.waitUntilAtLeastOneExists(hasContentDescription("设置"), timeoutMillis = 25_000)
        val activity = compose.activity
        val info = activity.packageManager.getActivityInfo(activity.componentName, 0)
        assertTrue(info.configChanges and ActivityInfo.CONFIG_UI_MODE != 0)
        val repository = (activity.application as JhsApplication).graph.preferences
        val original = runBlocking { repository.values.first().theme }
        val initial = Configuration(activity.resources.configuration)
        val systemDark = initial.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val manual = if (systemDark) ThemeMode.LIGHT else ThemeMode.DARK
        val theme = hasText("主题") and hasClickAction()

        // Exercise Compose and edge-to-edge without changing the device-wide night setting.
        fun night(dark: Boolean) = compose.runOnIdle {
            val mode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            val next = Configuration(initial).apply { uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode }
            activity.window.decorView.dispatchConfigurationChanged(next)
        }
        fun checkBars(dark: Boolean) = compose.waitUntil(8_000) {
            compose.runOnIdle {
                val window = compose.activity.window
                val bars = WindowCompat.getInsetsController(window, window.decorView)
                bars.isAppearanceLightStatusBars == !dark && bars.isAppearanceLightNavigationBars == !dark
            }
        }
        fun checkSummary(dark: Boolean) {
            val detail = if (dark) "系统当前为深色" else "系统当前为浅色"
            compose.waitUntilAtLeastOneExists(theme and hasText("跟随系统") and hasText(detail), 8_000)
        }
        try {
            runBlocking { repository.update { it.copy(theme = manual) } }
            compose.onNodeWithContentDescription("设置").performClick()
            compose.waitUntilAtLeastOneExists(theme and hasText(manual.label), 8_000)
            compose.onNode(theme).performClick()
            night(!systemDark)
            checkBars(!systemDark)
            night(systemDark)
            compose.onNode(hasText("跟随系统") and hasText("系统开启夜间模式时", substring = true)).performClick()
            checkSummary(systemDark)
            checkBars(!systemDark)
            assertEquals(ThemeMode.SYSTEM, saveSettings().theme)
            checkBars(systemDark)
            night(!systemDark)
            checkSummary(!systemDark)
            checkBars(!systemDark)
            night(systemDark)
            checkSummary(systemDark)
            checkBars(systemDark)
            compose.activityRule.scenario.recreate()
            checkSummary(systemDark)
            checkBars(systemDark)
        } finally {
            runBlocking { repository.update { it.copy(theme = original) } }
        }
    }

    @Test fun settingsDestinationAndItsBackStackSurviveActivityRecreation() {
        compose.waitUntilAtLeastOneExists(hasContentDescription("设置"), timeoutMillis = 25_000)
        compose.onNode(hasContentDescription("设置")).performClick()
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("账号会话"))
        compose.onNode(hasText("账号会话") and hasClickAction()).performClick()
        compose.onNodeWithText("123 云盘").assertExists()

        compose.activityRule.scenario.recreate()
        compose.waitUntilAtLeastOneExists(hasText("123 云盘"), timeoutMillis = 25_000)
        compose.onNodeWithText("123 云盘").assertExists()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNode(hasText("账号会话") and hasClickAction()).assertExists()
    }

    @Test fun dualNavigationKeepsTasksSettingsAndFollowManagementOffTheDock() {
        compose.waitUntilAtLeastOneExists(hasTestTag("main-dock"), timeoutMillis = 25_000)
        compose.onAllNodesWithText("发现").assertCountEquals(1)
        compose.onNodeWithTag("main-search").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithText("我的").assertDoesNotExist()
        compose.onNodeWithText("追新").assertDoesNotExist()
        for (label in listOf("最新", "热门", "关注", "FC2")) compose.onNodeWithText(label).assertIsDisplayed()
        compose.onNodeWithText("关注").performClick()
        compose.onNodeWithText("扫新").assertIsDisplayed()
        compose.onNodeWithText("管理关注演员").performClick()
        compose.onNodeWithTag("main-dock").assertDoesNotExist()
        compose.onNodeWithText("追新管理").performClick()
        compose.onNodeWithTag("follow-results").assertExists()
        repeat(2) { compose.onNodeWithContentDescription("返回").performClick() }
        compose.onNodeWithText("关注").assertIsSelected()
        compose.onNode(hasText("片库") and hasClickAction()).performClick()
        compose.onNodeWithTag("discover-toolbar").assertDoesNotExist()
        compose.onNodeWithTag("main-search").assertDoesNotExist()
        compose.onNodeWithTag("library-toolbar").assertIsDisplayed()
        compose.onNodeWithTag("library-search").assertIsDisplayed().assert(hasAnyAncestor(hasTestTag("main-header")))
        compose.onNodeWithContentDescription("下载任务").performClick()
        compose.onNodeWithTag("main-dock").assertDoesNotExist()
        compose.onNodeWithText("下载任务").assertExists()
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.onNodeWithTag("main-dock").assertDoesNotExist()
        val theme = changePreference("主题", "浅色", "深色")
        val glass = changePreference("玻璃特效", "模糊", "自动")
        val saved = saveSettings()
        assertEquals(theme, saved.theme.label)
        assertEquals(glass, saved.glass.label)
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("隐私遮罩"))
        compose.onNodeWithText("隐私遮罩").assertExists()
        compose.runOnIdle { assertTrue(compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE == 0) }
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("账号会话"))
        compose.onNode(hasText("账号会话") and hasClickAction()).performClick()
        compose.onNodeWithText("123 云盘").assertExists()
        repeat(2) { compose.onNodeWithContentDescription("返回").performClick() }
        val search = compose.onNodeWithTag("library-search")
        search.performTouchInput { click() }
        search.assertIsFocused()
    }

    private fun saveSettings(): Preferences {
        compose.onNodeWithText("保存设置").performClick()
        compose.waitUntilDoesNotExist(hasText("保存设置"), timeoutMillis = 8_000)
        compose.onNodeWithText("设置已保存").assertDoesNotExist()
        val repository = (compose.activity.application as JhsApplication).graph.preferences
        return runBlocking { repository.values.first() }
    }

    private fun changePreference(label: String, preferred: String, alternate: String): String {
        val setting = hasText(label) and hasClickAction()
        val current = compose.onAllNodes(setting and hasText(preferred)).fetchSemanticsNodes()
        val option = if (current.isEmpty()) preferred else alternate
        compose.onNode(setting).performClick()
        compose.onNode(hasText(option) and !hasText(label) and hasClickAction()).performClick()
        val updated = setting and hasText(option)
        compose.waitUntilAtLeastOneExists(updated, timeoutMillis = 8_000)
        compose.onNode(updated).assertExists()
        return option
    }

    @Test fun librarySearchAndLongPressUseTheNativeWorkCard() {
        compose.waitUntilAtLeastOneExists(hasText("片库") and hasClickAction(), timeoutMillis = 25_000)
        val library = (compose.activity.application as JhsApplication).graph.store
        val number = "ABC-981726"
        val title = "北岸光影验证"
        val row = Work("fixture", Source.JAVDB, number, title).portableFields()
        runBlocking {
            library.atomic {
                val old = data()["car_list"].arrayValue()
                require(old.none { it.objectValue().string("carNum") == number })
                apply(mapOf("car_list" to JsonArray(old + row)))
            }
        }
        try {
            compose.onNode(hasText("片库") and hasClickAction()).performClick()
            compose.onNodeWithTag("library-search").performTextInput("北岸")
            compose.onNodeWithTag("library-search").performImeAction()
            compose.waitUntil(6_000) { compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(title).performClick()
            compose.onNodeWithContentDescription("返回").assertIsDisplayed()
            compose.onNodeWithTag("detail-actions").assertIsDisplayed()
            compose.onNodeWithText("发现").assertDoesNotExist()
            compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
            compose.onNodeWithText(title).assertIsDisplayed()
            compose.onNodeWithContentDescription("快捷标记").performClick()
            compose.onNodeWithText("复制番号").assertExists()
            compose.onNodeWithText("暂缓 1 天").assertDoesNotExist()
            compose.onNodeWithText("跳过").assertDoesNotExist()
            compose.onNodeWithText("个人评分与备注").performClick()
            compose.onNodeWithText("5").performScrollTo().performClick()
            compose.onNodeWithText("保存").performScrollTo().performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("撤销").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("撤销").performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("已撤销").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(title).performTouchInput { longClick() }
            compose.onNodeWithText("已选 1 项").assertIsDisplayed()
            compose.onNodeWithText("全选").performClick()
            compose.onNodeWithText("移出").performClick()
            compose.onNodeWithText("移出 1 部作品").assertExists()
            compose.onNodeWithText("取消").performClick()
        } finally {
            runBlocking {
                library.atomic {
                    val kept = data()["car_list"].arrayValue().filterNot { it.objectValue().string("carNum") == number }
                    apply(mapOf("car_list" to JsonArray(kept)))
                }
            }
        }
    }

    @Test fun searchReceivesFocusAndWritesReusableHistory() {
        compose.waitUntilAtLeastOneExists(hasContentDescription("搜索"), timeoutMillis = 25_000)
        compose.onNodeWithContentDescription("搜索").performClick()
        val input = compose.onNodeWithTag("catalog-search")
        input.assertIsFocused()
        val query = "ABC-1234567"
        input.performTextInput(query)
        input.performImeAction()
        compose.waitUntilAtLeastOneExists(hasTestTag("search-results"), timeoutMillis = 8_000)
        compose.onNodeWithText("本地片库").assertExists()
        compose.onNodeWithTag("main-dock").assertDoesNotExist()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithContentDescription("搜索").performClick()
        compose.waitUntilAtLeastOneExists(hasText(query), timeoutMillis = 8_000)
        compose.onNodeWithContentDescription("移除 $query").performClick()
        compose.waitUntilDoesNotExist(hasText(query), timeoutMillis = 8_000)
    }
}
