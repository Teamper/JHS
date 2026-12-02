package io.github.teamper.jhs.android

import android.view.WindowManager
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class NavigationDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun settingsDestinationAndItsBackStackSurviveActivityRecreation() {
        compose.waitUntilAtLeastOneExists(hasText("我的") and hasClickAction(), timeoutMillis = 25_000)
        compose.onNode(hasText("我的") and hasClickAction()).performClick()
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("账号会话"))
        compose.onNode(hasText("账号会话") and hasClickAction()).performClick()
        compose.onNodeWithText("123 云盘").assertExists()

        compose.activityRule.scenario.recreate()
        compose.waitUntilAtLeastOneExists(hasText("123 云盘"), timeoutMillis = 25_000)
        compose.onNodeWithText("123 云盘").assertExists()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNode(hasText("账号会话") and hasClickAction()).assertExists()
    }

    @Test fun bottomDockPagesApplyThemeGlassAndPrivacyImmediately() {
        compose.waitUntilAtLeastOneExists(hasText("我的") and hasClickAction(), timeoutMillis = 25_000)
        compose.onNode(hasText("追新") and hasClickAction()).performClick()
        compose.onNodeWithText("扫新").assertExists()
        compose.onNode(hasText("片库") and hasClickAction()).performClick()
        compose.onNodeWithText("片库暂无匹配作品").assertExists()
        compose.onNode(hasText("我的") and hasClickAction()).performClick()
        changePreference("主题", "浅色", "深色")
        changePreference("玻璃特效", "模糊", "自动")
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("隐私遮罩"))
        compose.onNodeWithText("隐私遮罩").assertExists()
        compose.runOnIdle { assertTrue(compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE == 0) }
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("账号会话"))
        compose.onNode(hasText("账号会话") and hasClickAction()).performClick()
        compose.onNodeWithText("123 云盘").assertExists()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNode(hasText("片库") and hasClickAction()).performClick()
        val search = compose.onNode(hasSetTextAction())
        search.performTouchInput { click() }
        search.assertIsFocused()
    }

    private fun changePreference(label: String, preferred: String, alternate: String) {
        val setting = hasText(label) and hasClickAction()
        val current = compose.onAllNodes(setting and hasText(preferred)).fetchSemanticsNodes()
        val option = if (current.isEmpty()) preferred else alternate
        compose.onNode(setting).performClick()
        compose.onNode(hasText(option) and !hasText(label) and hasClickAction()).performClick()
        val updated = setting and hasText(option)
        compose.waitUntilAtLeastOneExists(updated, timeoutMillis = 8_000)
        compose.onNode(updated).assertExists()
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
            compose.onNode(hasSetTextAction()).performTextInput("北岸")
            compose.waitUntil(6_000) { compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(title).performClick()
            compose.onNode(hasText("返回") and hasClickAction()).assertIsDisplayed()
            compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
            compose.onNodeWithText(title).assertIsDisplayed()
            compose.onNodeWithText(title).performTouchInput { longClick() }
            compose.onNodeWithText("复制番号").assertExists()
            compose.onNodeWithText("个人评分与备注").performClick()
            compose.onNodeWithText("5").performScrollTo().performClick()
            compose.onNodeWithText("保存").performScrollTo().performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("撤销").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("撤销").performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("已撤销").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(title).performTouchInput { longClick() }
            compose.onNodeWithText("多选").performScrollTo().performClick()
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
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithContentDescription("搜索").performClick()
        compose.waitUntilAtLeastOneExists(hasText(query), timeoutMillis = 8_000)
        compose.onNodeWithContentDescription("移除 $query").performClick()
        compose.waitUntilDoesNotExist(hasText(query), timeoutMillis = 8_000)
    }
}
