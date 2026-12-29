package io.github.teamper.jhs.android

import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import android.os.Build
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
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
        val barPx = with(compose.density) { 48.dp.roundToPx() }
        compose.runOnIdle {
            val ime = WindowInsetsCompat.Type.ime()
            val nav = WindowInsetsCompat.Type.navigationBars()
            ViewCompat.dispatchApplyWindowInsets(ownerView, WindowInsetsCompat.Builder()
                .setInsets(nav, Insets.of(0, 0, 0, barPx)).setVisible(nav, true)
                .setInsets(ime, Insets.of(0, 0, 0, heightPx)).setVisible(ime, true).build())
        }
        val sheet = compose.onNodeWithTag("jhs-sheet").getUnclippedBoundsInRoot()
        val root = compose.onRoot().getUnclippedBoundsInRoot()
        assertEquals(210f, (root.bottom - sheet.bottom).value, 1f)
        val save = action.performScrollTo().assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(save.bottom < initial - 100.dp && save.bottom <= sheet.bottom)
    }

    @Test fun narrowFloatingSheetKeepsTheHandleAndLastActionReachableWithLargeText() {
        var saved = false
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 1.8f)) {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                    Box(Modifier.fillMaxSize().safeDrawingPadding(), contentAlignment = Alignment.Center) {
                        GlassRoot(Modifier.size(280.dp, 210.dp).testTag("viewport"), surface = {}, overlay = {
                            GlassSheet({}) {
                                repeat(12) { SectionTitle("第 ${it + 1} 项设置与说明") }
                                Pill("确认保存", { saved = true }, active = true)
                            }
                        })
                    }
                }
            }
        }
        val viewport = compose.onNodeWithTag("viewport").getUnclippedBoundsInRoot()
        val sheet = compose.onNodeWithTag("jhs-sheet").getUnclippedBoundsInRoot()
        for (edge in listOf(sheet.left - viewport.left, viewport.right - sheet.right,
            sheet.top - viewport.top, viewport.bottom - sheet.bottom)) {
            assertEquals(10f, edge.value, 1f)
        }
        val handle = compose.onNodeWithTag("jhs-sheet-handle")
        val before = handle.getUnclippedBoundsInRoot()
        val action = compose.onNodeWithText("确认保存").performScrollTo().assertIsDisplayed()
        assertEquals(before, handle.getUnclippedBoundsInRoot())
        val bounds = action.getUnclippedBoundsInRoot()
        assertTrue(bounds.top >= before.bottom && bounds.bottom <= sheet.bottom)
        action.performTouchInput { click() }
        compose.runOnIdle { assertTrue(saved) }
    }

    @Test fun nestedGlassRootsShareOneScrimAndOneInteractiveSheet() {
        var upper by mutableStateOf(false)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    GlassRoot(Modifier.fillMaxSize(), surface = {
                        Box(Modifier.fillMaxSize().background(Color.White))
                    }, overlay = {
                        GlassSheet({}) { SectionTitle("详情面板") }
                    })
                }, overlay = {
                    if (upper) GlassSheet({ upper = false }) { SectionTitle("外层面板") }
                })
            }
        }
        fun sample(): Float {
            val pixels = compose.onRoot().captureToImage().toPixelMap()
            return pixels[pixels.width / 2, pixels.height / 4].red
        }
        compose.onNodeWithText("详情面板").assertIsDisplayed()
        val single = sample()
        assertEquals(.78f, single, .04f)
        compose.runOnIdle { upper = true }
        compose.onNodeWithText("详情面板").assertDoesNotExist()
        compose.onNodeWithText("外层面板").assertIsDisplayed()
        assertEquals(single, sample(), .02f)
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithText("详情面板").assertIsDisplayed()
    }

    @Test fun nestedSheetDismissesFromTheOuterGutterWithoutActivatingTheLowerSheet() {
        var lowerClicks = 0
        compose.setContent {
            var upper by remember { mutableStateOf(true) }
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.CLEAR) {
                GlassRoot(Modifier.fillMaxSize(), surface = {}, overlay = {
                    GlassSheet({}) { Pill("底层面板", { lowerClicks++ }) }
                    if (upper) GlassSheet({ upper = false }) { Pill("上层面板", {}) }
                })
            }
        }
        compose.onNodeWithText("底层面板").assertDoesNotExist()
        val sheet = compose.onNodeWithTag("jhs-sheet").getUnclippedBoundsInRoot()
        val gutter = with(compose.density) { Offset((sheet.left - 5.dp).toPx(), (sheet.top + sheet.bottom).toPx() / 2f) }
        compose.onRoot().performTouchInput { click(gutter) }
        compose.onNodeWithText("上层面板").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, lowerClicks) }
        compose.onNodeWithText("底层面板").performTouchInput { click() }
        compose.runOnIdle { assertEquals(1, lowerClicks) }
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
