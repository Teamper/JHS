package io.github.teamper.jhs.android

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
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
class LiquidTabsDeviceTest {
    private var animationScale = 1f
    @get:Rule val compose = createComposeRule(effectContext = object : MotionDurationScale {
        override val scaleFactor get() = animationScale
    })
    private val tab = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
    private var selected by mutableStateOf(DockTab.DISCOVER)
    private val calls = mutableListOf<DockTab>()
    private val discover get() = compose.onNodeWithText("发现")
    private val library get() = compose.onNodeWithText("片库")

    @Composable
    private fun Dock() = BottomBar(selected, { calls += it; selected = it })

    @Test fun narrowLargeTypeKeepsTwoLinesOfNavigationAndFourReadableChannels() {
        val channels = listOf("最新", "热门", "关注", "FC2")
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.CLEAR) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f)) {
                    Column(Modifier.width(224.dp)) {
                        ChannelSelector(channels, channels.first(), { it }, {})
                        Box(Modifier.width(144.dp)) { Dock() }
                    }
                }
            }
        }
        compose.onAllNodes(tab, useUnmergedTree = true).assertCountEquals(6)
        for (label in channels + DockTab.entries.map { it.label }) {
            val channel = label in channels
            val target = compose.onNodeWithText(label)
                .assertHeightIsEqualTo(if (channel) 48.dp else 60.dp).assertHasClickAction()
            val text = compose.onNodeWithText(label, useUnmergedTree = true)
            val layout = mutableListOf<TextLayoutResult>()
            text.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
            assertTrue(label, !layout.single().hasVisualOverflow)
            if (!channel) {
                val bounds = target.getUnclippedBoundsInRoot()
                val glyph = text.getUnclippedBoundsInRoot()
                assertTrue(label, glyph.top + glyph.bottom > bounds.top + bounds.bottom)
            }
        }
    }

    @Test fun raisedLensHasOneSetOfLabelsAndNeverCommitsOnPressAcrossGlassModes() {
        var mode by mutableStateOf(GlassMode.AUTO)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.CORAL, mode) {
                GlassRoot(Modifier.fillMaxSize(), surface = {}, overlay = { Dock() })
            }
        }
        for (glass in GlassMode.entries) {
            compose.runOnIdle { mode = glass }
            discover.performTouchInput { down(center); moveBy(Offset(width * .75f, 0f)) }
            compose.waitForIdle()
            compose.onAllNodes(tab, useUnmergedTree = true).assertCountEquals(2)
            compose.onAllNodes(hasText("片库"), useUnmergedTree = true).assertCountEquals(1)
            library.assertIsNotSelected()
            discover.assertIsSelected().performTouchInput { cancel() }
            compose.runOnIdle { assertTrue(calls.isEmpty()) }
        }
    }

    @Test fun aMovingLensPreservesThePaintedStrokesOnBothSidesOfItsEdge() {
        var mode by mutableStateOf(GlassMode.AUTO)
        val channels = listOf("最新", "热门", "关注", "FC2")
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, mode) {
                GlassRoot(Modifier.fillMaxSize(), surface = {}, overlay = {
                    Column(Modifier.width(280.dp).padding(top = 16.dp)) {
                        ChannelSelector(channels, channels.first(), { it }, {})
                        Spacer(Modifier.height(12.dp))
                        Dock()
                    }
                })
            }
        }
        // Semantics survived the original clipping bug. Measure the painted text
        // itself against the same device's resting glyphs, independent of typeface.
        fun painted(label: String): Int {
            val pixels = compose.onNodeWithText(label, useUnmergedTree = true).captureToImage().toPixelMap()
            var strokes = 0
            for (y in 0 until pixels.height) for (x in 0 until pixels.width) {
                if (pixels[x, y].green > .5f) strokes++
            }
            return strokes
        }
        for (glass in listOf(GlassMode.AUTO, GlassMode.CLEAR)) {
            compose.runOnIdle { mode = glass }
            for (labels in listOf(channels.take(2), DockTab.entries.map { it.label })) {
                val rest = labels.associateWith(::painted)
                val first = compose.onNodeWithText(labels.first())
                first.performTouchInput { down(center) }
                for (step in 1..3) {
                    first.performTouchInput { moveTo(center + Offset(width * step / 4f, 0f), 90) }
                    for ((label, before) in rest) {
                        val after = painted(label)
                        assertTrue("$glass $label step=$step before=$before after=$after",
                            before > 0 && after >= before * .8f)
                    }
                }
                first.performTouchInput { cancel() }
            }
        }
    }

    @Test fun tapKeyboardAndAccessibilityAllUseTheSameTwoTabSelection() {
        lateinit var input: InputModeManager
        compose.setContent {
            input = LocalInputModeManager.current
            Dock()
        }
        compose.onAllNodes(tab, useUnmergedTree = true).assertCountEquals(2)
        compose.onAllNodes(tab and isSelected()).assertCountEquals(1)
        discover.assertIsSelected().assertHasClickAction().performTouchInput { click() }
        library.assertIsNotSelected().performTouchInput { click() }
        library.assertIsSelected().performSemanticsAction(SemanticsActions.OnClick)
        compose.runOnIdle { input.requestInputMode(InputMode.Keyboard) }
        discover.requestFocus().assertIsFocused().performKeyInput { pressKey(Key.Enter) }
        discover.assertIsSelected()
        library.performSemanticsAction(SemanticsActions.OnClick).assertIsSelected()
        compose.onAllNodes(tab and isSelected()).assertCountEquals(1)
        compose.runOnIdle { assertEquals(listOf(DockTab.LIBRARY, DockTab.DISCOVER, DockTab.LIBRARY), calls) }
    }

    @Test fun reversalCancelSecondPointerAndExternalSelectionDiscardThePreview() {
        compose.setContent { Dock() }
        discover.performTouchInput {
            down(center)
            moveTo(center + Offset(width.toFloat(), 0f))
            moveTo(center)
            up()
        }
        discover.performTouchInput { down(center); moveBy(Offset(width.toFloat(), 0f)); cancel() }
        discover.performTouchInput {
            down(0, center)
            moveTo(0, center + Offset(width.toFloat(), 0f))
            down(1, center + Offset(width.toFloat(), 0f))
            up(1)
            up(0)
        }
        discover.assertIsSelected().performTouchInput { down(center); moveBy(Offset(width.toFloat(), 0f)) }
        compose.runOnIdle { assertTrue(calls.isEmpty()); selected = DockTab.LIBRARY }
        library.assertIsSelected()
        discover.performTouchInput { moveTo(center); up() }
        compose.runOnIdle { assertTrue(calls.isEmpty()) }
    }

    @Test fun shortFlickCanAdvanceButSlowTravelInsideTheFirstTabDoesNot() {
        compose.setContent { Dock() }
        discover.performTouchInput { swipe(center, center + Offset(width * .38f, 0f), 500) }
        fun shortDrag(pause: Boolean) = discover.assertIsSelected().performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(width * .095f, 0f), 10) }
            if (pause) advanceEventTime(180)
            up()
        }
        shortDrag(pause = true)
        shortDrag(pause = false)
        library.assertIsSelected()
        compose.runOnIdle { assertEquals(listOf(DockTab.LIBRARY), calls) }
    }

    @Test fun rtlSegmentsAllowParentScrollAndMirrorHorizontalDraggingAtLargeFontScale() {
        animationScale = 0f
        val scroll = ScrollState(0)
        val changes = mutableListOf<Boolean>()
        var actors by mutableStateOf(false)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl,
                    LocalDensity provides Density(LocalDensity.current.density, 1.8f)) {
                    Column(Modifier.height(220.dp).width(160.dp).verticalScroll(scroll)) {
                        Spacer(Modifier.height(120.dp))
                        SegmentedTabs(listOf(false, true), actors, { if (it) "演员" else "新作" }, {
                            changes += it
                            actors = it
                        })
                        Spacer(Modifier.height(320.dp))
                    }
                }
            }
        }
        val releases = compose.onNodeWithText("新作")
        val people = compose.onNodeWithText("演员")
        releases.assertIsSelected().performTouchInput { swipe(center, center - Offset(width.toFloat(), 0f), 240) }
        people.assertIsSelected().performTouchInput { swipe(center, center - Offset(0f, 90.dp.toPx()), 280) }
        compose.runOnIdle {
            assertTrue(scroll.value > 0)
            assertEquals(listOf(true), changes)
        }
    }

    @Test fun focusPauseAndSheetInterruptionRequireAFreshDown() {
        var focus by mutableStateOf(true)
        var sheet by mutableStateOf(false)
        val owner = compose.runOnUiThread {
            object : LifecycleOwner {
                override val lifecycle = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
            }
        }
        compose.setContent {
            val system = LocalWindowInfo.current
            val window = remember(system) { object : WindowInfo by system {
                override val isWindowFocused get() = focus
            } }
            CompositionLocalProvider(LocalLifecycleOwner provides owner, LocalWindowInfo provides window) {
                GlassRoot(Modifier.fillMaxSize(), surface = {}, overlay = {
                    Dock()
                    if (sheet) GlassSheet({ sheet = false }) { SectionTitle("浮层") }
                })
            }
        }
        fun begin() = discover.performTouchInput { down(center); moveBy(Offset(width.toFloat(), 0f)) }
        begin()
        compose.runOnIdle { focus = false }
        discover.assertIsNotEnabled()
        compose.runOnIdle { focus = true }
        discover.assertIsEnabled().performTouchInput { up() }
        begin()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        discover.performTouchInput { up() }
        begin()
        compose.runOnIdle { sheet = true }
        compose.onNodeWithText("浮层").assertIsDisplayed()
        compose.runOnIdle { sheet = false }
        discover.assertIsSelected().performTouchInput { up() }
        compose.runOnIdle { assertTrue(calls.isEmpty()) }
        library.performTouchInput { click() }
        compose.runOnIdle { assertEquals(listOf(DockTab.LIBRARY), calls) }
    }
}
