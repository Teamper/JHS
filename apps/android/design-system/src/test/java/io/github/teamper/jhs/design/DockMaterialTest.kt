package io.github.teamper.jhs.design

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.lerp
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class DockMaterialTest {
    @Test fun onlySampledAutomaticGlassWithShaderHasRefraction() {
        val colors = palette(false, AccentMode.INDIGO)
        for (sampled in listOf(true, false)) for (shader in listOf(true, false)) {
            fun material(mode: GlassMode) = colors.dockMaterial(mode, sampled, shader)
            val auto = material(GlassMode.AUTO)
            val blur = material(GlassMode.BLUR)
            val clear = material(GlassMode.CLEAR)
            val solid = material(GlassMode.SOLID)
            assertEquals(colors.elevated, solid.tint)
            assertEquals(GlassOptics(0f, 0f, 0f), solid.optics)
            assertEquals(solid.optics, clear.optics)
            assertEquals(0f, blur.optics.refraction)
            assertEquals(sampled && shader, auto.optics.refraction > 0)
            assertTrue(clear.tint.alpha < blur.tint.alpha && auto.tint.alpha < blur.tint.alpha)
            if (sampled) {
                assertTrue(auto.optics.blur in 1f..2.5f)
                assertTrue(blur.optics.blur > auto.optics.blur)
                if (shader) {
                    assertTrue(auto.optics.height < dockHeight.value / 2f)
                    assertTrue(auto.optics.refraction < auto.optics.height)
                }
            } else {
                assertEquals(clear.optics, auto.optics)
                assertEquals(clear.optics, blur.optics)
            }
        }
    }

    @Test fun selectedAndUnselectedAreasPreserveColorAndToneAwayFromInk() {
        val samples = listOf(Color.Black, Color.DarkGray, Color(0xFF1554C3), Color(0xFFDC3012), Color.White)
        fun distance(a: Color, b: Color) = abs(a.red - b.red) + abs(a.green - b.green) + abs(a.blue - b.blue)
        for (dark in listOf(false, true)) {
            val colors = palette(dark, AccentMode.INDIGO)
            for (mode in GlassMode.entries - GlassMode.SOLID) for (sampled in listOf(true, false)) {
                val material = colors.dockMaterial(mode, sampled, shader = true)
                val minimum = when {
                    mode == GlassMode.BLUR -> .70f
                    mode == GlassMode.CLEAR || sampled -> .85f
                    else -> .80f
                }
                for (stop in colors.dockCoating() + Color.Transparent) {
                    fun through(art: Color) = stop.compositeOver(material.tint.compositeOver(art))
                    for ((a, b) in samples.zipWithNext()) {
                        val ratio = distance(through(a), through(b)) / distance(a, b)
                        assertTrue("$mode sampled=$sampled dark=$dark stop=$stop $a → $b ratio=$ratio", ratio >= minimum)
                    }
                }
            }
        }
    }

    @Test fun underInkContrastCoversBothExtremesAndEveryStageOfTravel() {
        // Black and white bound every possible composite behind the mask, including
        // the rim and touch highlight. The device test checks its actual footprint.
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, if (dark) Color(0xFF939393) else Color(0xFF686868))
            for (art in listOf(Color.White, Color.Black)) {
                val background = colors.dockUnderInk().compositeOver(art)
                for (step in 0..10) {
                    val ink = lerp(colors.dockInk(false), colors.dockInk(true), step / 10f)
                    val ratio = contrast(ink, background)
                    assertTrue("dark=$dark accent=$accent art=$art step=$step ratio=$ratio", ratio >= 4.5)
                }
            }
        }
    }
}
