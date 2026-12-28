package io.github.teamper.jhs.android

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.BottomBar
import io.github.teamper.jhs.design.DockTab
import io.github.teamper.jhs.design.GlassRoot
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

@RunWith(AndroidJUnit4::class)
class DockMaterialDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var dark by mutableStateOf(false)
    private var mode by mutableStateOf(GlassMode.AUTO)
    private var artwork by mutableStateOf(Color.White)
    private var selected by mutableStateOf(DockTab.DISCOVER)

    private fun mount() = compose.setContent {
        JhsTheme(if (dark) ThemeMode.DARK else ThemeMode.LIGHT, AccentMode.INDIGO, mode) {
            GlassRoot(Modifier.fillMaxSize(), surface = {
                Canvas(Modifier.fillMaxSize().graphicsLayer()) { drawRect(artwork) }
            }, overlay = {
                BottomBar(selected, { selected = it }, Modifier.align(Alignment.Center))
            })
        }
    }

    private fun tab(value: DockTab) = compose.onNodeWithText(value.label)
    private fun capture(color: Color): Map<DockTab, PixelMap> {
        compose.runOnIdle { artwork = color }
        return DockTab.entries.associateWith { tab(it).captureToImage().toPixelMap() }
    }

    @Test fun bothSidesOfEachSlotTransmitTheLiveArtworkExceptInSolidMode() {
        mount()
        val red = Color(0xFFD9381A)
        val blue = Color(0xFF133CB9)
        fun difference(a: Color, b: Color) = abs(a.red - b.red) + abs(a.green - b.green) + abs(a.blue - b.blue)
        for (night in listOf(false, true)) for (glass in GlassMode.entries + GlassMode.AUTO) {
            compose.runOnIdle { dark = night; mode = glass }
            val first = capture(red)
            val second = capture(blue)
            for ((tab, a) in first) for (left in listOf(true, false)) {
                val b = second.getValue(tab)
                val xs = if (left) a.width / 10 until a.width / 3 else a.width * 2 / 3 until a.width * 9 / 10
                val ys = a.height / 4 until a.height * 3 / 4
                var sum = 0.0
                for (y in ys) for (x in xs) sum += difference(a[x, y], b[x, y])
                val ratio = sum / (xs.count() * ys.count() * difference(red, blue))
                val expected = when (glass) {
                    GlassMode.SOLID -> ratio < .01
                    GlassMode.BLUR -> ratio > .60
                    else -> ratio > .70
                }
                assertTrue("night=$night $glass $tab left=$left transmitted=$ratio", expected)
            }
        }
    }

    @Test fun iconAndTextStayPaintedThroughTintChangesCancellationAndReselection() {
        mount()
        val start = tab(DockTab.DISCOVER)
        for (night in listOf(false, true)) {
            compose.runOnIdle { dark = night; selected = DockTab.DISCOVER }
            val paper = if (night) Color.Black else Color.White
            fun counts() = capture(paper).flatMap { (_, pixels) ->
                listOf(true, false).map { icon ->
                    var ink = 0
                    pixels.forEachPoint(icon) { x, y ->
                        val luminance = pixels[x, y].luminance()
                        if (if (night) luminance > .40f else luminance < .18f) ink++
                    }
                    ink
                }
            }
            val rest = counts()
            fun checkInk(phase: String, minimum: Float = .75f) {
                val now = counts()
                assertTrue("night=$night $phase rest=$rest now=$now",
                    rest.indices.all { rest[it] > 0 && now[it] >= rest[it] * minimum })
            }
            start.performTouchInput { down(center) }
            checkInk("press")
            for (step in 1..3) {
                start.performTouchInput { moveTo(center + Offset(width * step / 4f, 0f), 90) }
                checkInk("drag $step")
            }
            start.performTouchInput { cancel() }
            start.assertIsSelected()
            checkInk("cancel")
            tab(DockTab.LIBRARY).performTouchInput { click() }.assertIsSelected()
            checkInk("library", .5f) // Filled and outlined vectors have different areas.
        }
    }

    @Test fun actualStrokeEdgesRetainContrastOnOppositeArtwork() {
        mount()
        val radius = with(compose.density) { 1.5.dp.roundToPx() }
        for (night in listOf(false, true)) {
            compose.runOnIdle { dark = night }
            val paper = capture(if (night) Color.Black else Color.White)
            val inverse = capture(if (night) Color.White else Color.Black)
            for ((tab, reference) in paper) for (icon in listOf(true, false)) {
                // Locate real strokes on a friendly background. Measure only the
                // same edges after switching to artwork close to the ink color.
                val actual = inverse.getValue(tab)
                val ratios = mutableListOf<Float>()
                reference.forEachPoint(icon) { x, y ->
                    val luma = reference[x, y].luminance()
                    if (if (night) luma < .55f else luma > .08f) return@forEachPoint
                    val ink = actual[x, y].luminance()
                    var best = 0f
                    fun edge(i: Int, j: Int) {
                        val ground = reference[i, j].luminance()
                        if (if (night) ground > .07f else ground < .75f) return
                        val adjacent = actual[i, j].luminance()
                        val ratio = if (night) (ink + .05f) / (adjacent + .05f) else (adjacent + .05f) / (ink + .05f)
                        best = maxOf(best, ratio)
                    }
                    for (d in 1..radius) {
                        edge(x - d, y); edge(x + d, y); edge(x, y - d); edge(x, y + d)
                    }
                    if (best > 0f) ratios += best
                }
                ratios.sort()
                assertTrue("night=$night $tab icon=$icon edges=${ratios.size}", ratios.isNotEmpty())
                val median = ratios[ratios.size / 2]
                assertTrue("night=$night $tab icon=$icon median=$median", median >= 4.5f)
            }
        }
    }

    private fun PixelMap.forEachPoint(icon: Boolean, visit: (Int, Int) -> Unit) {
        val ys = if (icon) height / 10 until height * 11 / 20 else height * 3 / 5 until height * 9 / 10
        for (y in ys) for (x in width / 3 until width * 2 / 3) visit(x, y)
    }
}
