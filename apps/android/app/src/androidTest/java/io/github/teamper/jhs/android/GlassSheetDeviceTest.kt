package io.github.teamper.jhs.android

import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import android.os.Build
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GlassSheetDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private var backgroundClicks = 0
    private lateinit var ownerView: View

    @Test fun sameWindowSheetBlocksBackgroundAndClosesWithScrimBackAndDrag() {
        content(ThemeMode.LIGHT)
        open()
        compose.runOnIdle { assertSame(compose.activity.window.decorView, ownerView.rootView) }
        compose.onNodeWithText("底层动作").assertDoesNotExist()
        compose.onNodeWithContentDescription("关闭底部面板").performTouchInput { click(Offset(center.x, height * .10f)) }
        compose.onNodeWithTag("jhs-sheet").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, backgroundClicks) }

        open()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("jhs-sheet").assertDoesNotExist()

        open()
        val dragPx = with(compose.density) { 110.dp.toPx() }
        compose.onNodeWithTag("jhs-sheet-handle").performTouchInput {
            swipe(center, center + Offset(0f, dragPx), durationMillis = 320)
        }
        compose.onNodeWithTag("jhs-sheet").assertDoesNotExist()
        compose.onNodeWithText("底层动作").assertExists()
    }

    @Test fun sheetMovesActionsAboveImeInsetsInDarkTheme() {
        assumeTrue(Build.VERSION.SDK_INT >= 30)
        content(ThemeMode.DARK)
        open()
        val action = compose.onNodeWithText("保存测试")
        val initial = action.getUnclippedBoundsInRoot().bottom
        val heightPx = with(compose.density) { 200.dp.roundToPx() }
        compose.runOnIdle {
            val ime = WindowInsetsCompat.Type.ime()
            ViewCompat.dispatchApplyWindowInsets(ownerView, WindowInsetsCompat.Builder()
                .setInsets(ime, Insets.of(0, 0, 0, heightPx)).setVisible(ime, true).build())
        }
        assertTrue(action.getUnclippedBoundsInRoot().bottom < initial - 100.dp)
        action.assertIsDisplayed()
    }

    private fun content(theme: ThemeMode) {
        compose.runOnUiThread { compose.activity.enableEdgeToEdge() }
        compose.setContent {
            var open by remember { mutableStateOf(false) }
            var note by remember { mutableStateOf("") }
            JhsTheme(theme, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    Column(Modifier.align(Alignment.TopCenter).statusBarsPadding()) {
                        Pill("打开测试表单", { open = true })
                        Pill("底层动作", { backgroundClicks++ })
                    }
                }, overlay = {
                    if (open) GlassSheet({ open = false }) {
                        val view = LocalView.current
                        SideEffect { ownerView = view }
                        SectionTitle("评分备注")
                        SearchField(note, { note = it }, "备注")
                        Pill("保存测试", { open = false }, active = true)
                    }
                })
            }
        }
    }

    private fun open() {
        compose.onNodeWithText("打开测试表单").performClick()
        compose.onNodeWithTag("jhs-sheet").assertIsDisplayed()
    }
}
