package io.github.teamper.jhs.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.AnnotatedString
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.FormField
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.design.SearchField
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FoundationFieldsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun searchSubmitsFromImeAndCanClearInput() {
        var submitted = ""
        compose.setContent {
            var value by remember { mutableStateOf("") }
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                SearchField(value, { value = it }, "搜索作品", Modifier.testTag("search"),
                    search = true, onSearch = { submitted = value })
            }
        }
        val input = compose.onNodeWithTag("search")
        input.performTextInput("ABC-123")
        input.performImeAction()
        compose.runOnIdle { assertEquals("ABC-123", submitted) }
        compose.onNodeWithContentDescription("清除搜索内容").performClick()
        compose.onNodeWithText("ABC-123").assertDoesNotExist()
    }

    @Test fun formsShowValidationAndCanRevealAndHidePassword() {
        val sample = "sample-password"
        compose.setContent {
            var address by remember { mutableStateOf("") }
            var secret by remember { mutableStateOf(sample) }
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                Column {
                    FormField(address, { address = it }, "地址", Modifier.testTag("address"), validate = {
                        "请输入完整 HTTPS 地址。".takeIf { _ -> !it.startsWith("https://") }
                    })
                    FormField(secret, { secret = it }, "密码", Modifier.testTag("password"), secret = true)
                }
            }
        }
        compose.onNodeWithTag("address").performTextInput("http://example.test")
        compose.onNodeWithText("请输入完整 HTTPS 地址。").assertExists()
        val password = compose.onNodeWithTag("password")
        compose.onNodeWithContentDescription("显示内容").performClick()
        password.assert(SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString(sample)))
        compose.onNodeWithContentDescription("隐藏内容").performClick()
        password.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        password.assert(SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString("•".repeat(sample.length))))
    }
}
