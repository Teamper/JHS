package io.github.teamper.jhs.android

import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.GlassKind
import io.github.teamper.jhs.design.GlassRoot
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.design.LiquidGlassSurface
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GlassMaterialDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val theme = mutableStateOf(ThemeMode.LIGHT)
    private val mode = mutableStateOf(GlassMode.AUTO)
    private val art = mutableStateOf(Color(0xFF808080))

    @Test fun hardwareBarMapsActualSamplesAcrossThemeAndContentChanges() {
        mount()
        requireShader()
        assertCenter(Color(0xFFCBCBCB))
        compose.runOnIdle { theme.value = ThemeMode.DARK }
        assertCenter(Color(0xFF353535))
        compose.runOnIdle { art.value = Color.Red }
        assertCenter(Color(0xFF6F0303))
        compose.runOnIdle { art.value = Color.Blue }
        assertCenter(Color(0xFF030385))
    }

    @Test fun reenabledCaptureUsesTheCurrentFrameWithoutASecondDraw() {
        theme.value = ThemeMode.DARK
        // A moving grid item has its own layer and can change without redrawing its parent.
        mount(layer = true)
        requireShader()
        assertCenter(Color(0xFF353535))
        compose.runOnIdle { mode.value = GlassMode.SOLID }
        assertCenter(Color(0xFF242426))
        compose.runOnIdle { mode.value = GlassMode.AUTO }
        assertCenter(Color(0xFF353535))
        compose.runOnIdle { art.value = Color.Red }
        assertCenter(Color(0xFF6F0303))
        compose.runOnIdle { art.value = Color.Blue }
        assertCenter(Color(0xFF030385))
    }

    @Test fun onlyAutomaticRefractionBendsTheRedStripeIntoTheBlueEdge() {
        art.value = Color.Red
        mode.value = GlassMode.BLUR
        mount(stripe = true)
        requireShader()
        val blur = sample(edge = true)
        assertTrue("blurred edge $blur", blur.blue > blur.red)
        compose.runOnIdle { mode.value = GlassMode.AUTO }
        val lens = sample(edge = true)
        assertTrue("refracted edge $lens", lens.red > lens.blue)
    }

    @Test fun solidModeIsIndependentOfThePage() {
        mode.value = GlassMode.SOLID
        mount()
        assertCenter(Color(0xFFFCFCFF))
        compose.runOnIdle { art.value = Color.Black }
        assertCenter(Color(0xFFFCFCFF))
    }

    private fun mount(stripe: Boolean = false, layer: Boolean = false) {
        compose.setContent {
            JhsTheme(theme.value, AccentMode.INDIGO, mode.value) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    Canvas(Modifier.fillMaxSize().then(if (layer) Modifier.graphicsLayer() else Modifier)) {
                        drawRect(art.value)
                        // The first 6 dp inside the bar are blue. At 2.5 dp the depth lens
                        // samples the red area further in, beyond the reflected outline.
                        if (stripe) drawRect(Color.Blue, size = Size(size.width, center.y - 22.dp.toPx()))
                    }
                }, overlay = {
                    LiquidGlassSurface(Modifier.align(Alignment.Center).size(220.dp, 56.dp)
                        .testTag("sample-bar"), kind = GlassKind.BAR) {}
                })
            }
        }
    }

    private fun requireShader() {
        assumeTrue(Build.VERSION.SDK_INT >= 33)
        compose.runOnIdle { assumeTrue(compose.activity.window.decorView.isHardwareAccelerated) }
    }

    private fun sample(edge: Boolean = false): Color {
        val pixels = compose.onNodeWithTag("sample-bar").captureToImage().toPixelMap()
        val y = if (edge) with(compose.density) { 2.5.dp.roundToPx() } else pixels.height / 2
        return pixels[pixels.width / 2, y]
    }

    private fun assertCenter(expected: Color) {
        val actual = sample()
        val message = "mode=${mode.value} theme=${theme.value} art=${art.value} expected=$expected actual=$actual"
        assertEquals(message, expected.red, actual.red, .03f)
        assertEquals(message, expected.green, actual.green, .03f)
        assertEquals(message, expected.blue, actual.blue, .03f)
    }
}
