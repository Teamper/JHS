package io.github.teamper.jhs.android

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LiquidSwitchDeviceTest {
    private var motionScale = 1f
    @get:Rule val compose = createComposeRule(effectContext = object : MotionDurationScale {
        override val scaleFactor get() = motionScale
    })
    private var checked by mutableStateOf(false)
    private var enabled by mutableStateOf(true)
    private val changes = mutableListOf<Boolean>()
    private val toggle = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Switch)
    private val control get() = compose.onNode(toggle)
    private val distance get() = with(compose.density) { 12.dp.toPx() }
    private val rowEnd get() = with(compose.density) { 38.dp.toPx() }
    private fun accept(value: Boolean) { changes += value; checked = value }

    @Test fun pressedThumbBendsOnlyTheNearTrackEdgeAndSolidModeStaysOpaque() {
        motionScale = 0f
        var mode by mutableStateOf(GlassMode.AUTO)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, mode) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    JhsSwitch(true, ::accept, Modifier.background(Color.Magenta))
                }
            }
        }
        fun press() = control.performTouchInput { down(Offset(width * .66f, center.y)) }
        press()
        val image = control.captureToImage().toPixelMap()
        // Just inside the upper edge of the green track. The far side stays green,
        // while the near side exposes the magenta background under the lifted thumb.
        val y = (image.height * .295f).toInt()
        val x = (image.width * .66f).toInt()
        val far = image[image.width / 4, y]
        val near = image[x, y]
        val center = image[x, image.height / 2]
        assertTrue(far.green > far.red + .25f)
        assertTrue(near.red > near.green + .25f)
        assertTrue(center.green > center.red + .25f)
        control.performTouchInput { cancel() }

        compose.runOnIdle { mode = GlassMode.SOLID }
        press()
        val opaque = control.captureToImage().toPixelMap()[x, y]
        assertTrue(opaque.red > .7f && opaque.green > .7f && opaque.blue > .7f)
        control.performTouchInput { cancel() }
        compose.runOnIdle { assertTrue(changes.isEmpty()) }
    }

    @Test fun rowHasOneAccessibleTargetAndOnlyTheSwitchStartsADrag() {
        lateinit var input: InputModeManager
        compose.setContent {
            input = LocalInputModeManager.current
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                ToggleRow("自动翻页", checked, Glyph.DOWN, "滚动到列表末尾时加载", ::accept)
            }
        }
        compose.onAllNodes(toggle, useUnmergedTree = true).assertCountEquals(1)
        val row = compose.onNodeWithText("自动翻页").assert(toggle).assertHasClickAction()
            .assertHeightIsAtLeast(48.dp).assertIsOff()
        row.performTouchInput { click(Offset(width * .25f, center.y)) }
        row.assertIsOn().performTouchInput { swipe(center, centerLeft, 180) }
        compose.runOnIdle { assertEquals(listOf(true), changes) }

        row.performTouchInput {
            val track = Offset(width - rowEnd, center.y)
            down(track + Offset(distance, 0f))
            moveTo(track - Offset(distance, 0f))
        }
        row.assertIsOn()
        compose.runOnIdle { assertEquals(listOf(true), changes) }
        row.performTouchInput { up() }
        row.assertIsOff().performSemanticsAction(SemanticsActions.OnClick)
        compose.runOnIdle { input.requestInputMode(InputMode.Keyboard) }
        row.assertIsOn().requestFocus().assertIsFocused().performKeyInput { pressKey(Key.Enter) }
        row.assertIsOff()
        compose.runOnIdle { assertEquals(listOf(true, false, true, false), changes) }
    }

    @Test fun standaloneDragAndTapRespectTheOwnerAndDoNotWriteOnDownOrReversal() {
        var confirm = false
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                JhsSwitch(checked, { if (confirm) accept(it) else changes += it }, Modifier.testTag("standalone"))
            }
        }
        compose.onAllNodes(toggle, useUnmergedTree = true).assertCountEquals(1)
        val node = compose.onNodeWithTag("standalone").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        node.performTouchInput { down(centerLeft); moveTo(centerRight) }
        compose.runOnIdle { assertTrue(changes.isEmpty()) }
        node.performTouchInput { up() }
        node.assertIsOff()
        compose.runOnIdle { assertEquals(listOf(true), changes); confirm = true }
        node.performTouchInput { down(centerLeft); moveTo(centerRight); moveTo(centerLeft); up() }
        node.assertIsOff().performTouchInput { swipeRight() }
        node.assertIsOn().performTouchInput { swipeRight() }
        node.assertIsOn().performTouchInput { swipeLeft() }
        node.assertIsOff().performTouchInput { click() }
        node.assertIsOn()
        compose.runOnIdle { assertEquals(listOf(true, true, false, true), changes) }
    }

    @Test fun rtlSolidRowMirrorsTheTrailingHitAreaAndTravelWithAnimationsOff() {
        motionScale = 0f
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    ToggleRow("自动翻页", checked, change = ::accept)
                }
            }
        }
        control.performTouchInput {
            swipe(Offset(rowEnd + distance, center.y), Offset(rowEnd - distance, center.y), 200)
        }
        control.assertIsOn().performTouchInput {
            swipe(Offset(rowEnd - distance, center.y), Offset(rowEnd + distance, center.y), 200)
        }
        control.assertIsOff()
        compose.runOnIdle { assertEquals(listOf(true, false), changes) }
    }

    @Test fun verticalGestureFromTrackScrollsItsParentWithoutChangingTheRow() {
        val scroll = ScrollState(0)
        compose.setContent {
            Column(Modifier.fillMaxWidth().height(200.dp).verticalScroll(scroll)) {
                Spacer(Modifier.height(96.dp))
                ToggleRow("自动翻页", checked, change = ::accept)
                Spacer(Modifier.height(400.dp))
            }
        }
        control.performTouchInput {
            val track = Offset(width - rowEnd, center.y)
            swipe(track, track - Offset(0f, distance * 7), 300)
        }
        compose.runOnIdle { assertTrue(scroll.value > 0); assertTrue(changes.isEmpty()) }
    }

    @Test fun cancelSecondFingerExternalChangeAndDisableDiscardThePreview() {
        compose.setContent { JhsSwitch(checked, ::accept, enabled = enabled) }
        control.performTouchInput { down(centerLeft); moveTo(centerRight); cancel() }
        control.performTouchInput {
            down(0, centerLeft)
            moveTo(0, centerRight)
            down(1, center)
            up(1)
            up(0)
        }
        control.performTouchInput { down(centerLeft); moveTo(centerRight) }
        compose.runOnIdle { checked = true }
        control.assertIsOn().performTouchInput { moveTo(centerLeft); up() }
        control.assertIsOn().performTouchInput { down(centerRight); moveTo(centerLeft) }
        compose.runOnIdle { enabled = false }
        control.assertIsNotEnabled().performTouchInput { up(); click(); swipeLeft() }
        compose.runOnIdle { assertTrue(changes.isEmpty()); enabled = true }
        control.assertIsEnabled().performTouchInput { swipeLeft() }
        control.assertIsOff()
        compose.runOnIdle { assertEquals(listOf(false), changes) }
    }

    @Test fun losingWindowFocusOrPausingMidDragRequiresAFreshDownEvenAfterResume() {
        var focused by mutableStateOf(true)
        val owner = compose.runOnUiThread {
            object : LifecycleOwner {
                override val lifecycle = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
            }
        }
        compose.setContent {
            val original = LocalWindowInfo.current
            val window = remember(original) {
                object : WindowInfo by original { override val isWindowFocused get() = focused }
            }
            CompositionLocalProvider(LocalWindowInfo provides window, LocalLifecycleOwner provides owner) {
                JhsSwitch(checked, ::accept)
            }
        }
        control.performTouchInput { down(centerLeft); moveTo(centerRight) }
        compose.runOnIdle { focused = false }
        control.assertIsNotEnabled()
        compose.runOnIdle { focused = true }
        control.assertIsEnabled().performTouchInput { up() }
        control.performTouchInput { down(centerLeft); moveTo(centerRight) }
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        control.performTouchInput { up() }
        compose.runOnIdle { assertTrue(changes.isEmpty()) }
        control.performTouchInput { click() }
        control.assertIsOn()
        compose.runOnIdle { assertEquals(listOf(true), changes) }
    }

    @Test fun sheetInterruptsTheUnderlyingDragAndKeepsItsOwnSwitchInteractive() {
        var open by mutableStateOf(false)
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    JhsSwitch(checked, ::accept, Modifier.testTag("behind"))
                }, overlay = {
                    if (open) GlassSheet({ open = false }) {
                        ToggleRow("前景开关", checked, change = ::accept)
                    }
                })
            }
        }
        compose.onNodeWithTag("behind").performTouchInput { down(centerLeft); moveTo(centerRight) }
        compose.runOnIdle { open = true }
        compose.onNodeWithText("前景开关").assertIsEnabled()
        compose.runOnIdle { open = false }
        compose.onNodeWithTag("behind").performTouchInput { up() }
        compose.runOnIdle { assertTrue(changes.isEmpty()); open = true }
        compose.onNodeWithText("前景开关").performTouchInput { click() }
        compose.runOnIdle { assertEquals(listOf(true), changes); open = false }
        compose.onNodeWithTag("behind").assertIsOn().performTouchInput { click() }
        compose.runOnIdle { assertEquals(listOf(true, false), changes) }
    }
}
