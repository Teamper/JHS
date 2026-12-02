package io.github.teamper.jhs.design

import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContrastTest {
    @Test fun bothThemesAndAllAccentsReachAA() {
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val token = palette(dark, accent, Color(0xFF777777))
            assertEquals(5, token.surfaces.distinct().size)
            for (background in token.surfaces) {
                for (ink in listOf(token.text, token.secondary, token.accent, token.danger, token.success, token.warning)) {
                    assertTrue("dark=$dark accent=$accent ink=$ink background=$background", contrast(ink, background) >= 4.5)
                }
            }
            assertTrue(contrast(token.onAccent, token.accent) >= 4.5)
            for (kind in GlassKind.entries) {
                assertEquals(token.elevated, kind.surfaceColor(token, GlassMode.SOLID, active = false, hasBackdrop = true))
                assertEquals(token.elevated, kind.surfaceColor(token, GlassMode.SOLID, active = true, hasBackdrop = false))
            }
        }
    }

    @Test fun dynamicAccentMustClearTheHighestSurface() {
        val dim = Color(0xFF667FE8)
        val fallback = palette(true, AccentMode.INDIGO)
        assertTrue(contrast(dim, fallback.canvas) >= 4.5)
        assertTrue(contrast(dim, fallback.surfaceHighest) < 4.5)
        assertEquals(fallback.accent, palette(true, AccentMode.DYNAMIC, dim).accent)
        val bright = Color(0xFFC4B4FF)
        val dark = palette(true, AccentMode.DYNAMIC, bright)
        assertEquals(bright, dark.accent)
        assertTrue(contrast(dark.onAccent, bright) >= 4.5)
        val deep = Color(0xFF173882)
        val light = palette(false, AccentMode.DYNAMIC, deep)
        assertEquals(deep, light.accent)
        assertTrue(contrast(light.onAccent, deep) >= 4.5)
    }

    @Test fun transparentModesKeepBackdropVisible() {
        val modes = GlassMode.entries.filterNot { it == GlassMode.SOLID }
        val states = listOf(false, true)
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, Color(0xFF8E8E8E))
            for (mode in modes) for (kind in GlassKind.entries) {
                val tintRange = if (kind == GlassKind.SHEET) 0.50f..0.72f else 0.05f..0.08f
                for (active in states) for (hasBackdrop in states) {
                    val alpha = kind.surfaceColor(colors, mode, active, hasBackdrop).alpha
                    assertTrue("dark=$dark mode=$mode kind=$kind active=$active backdrop=$hasBackdrop alpha=$alpha", alpha in tintRange)
                }
            }
        }
    }

    @Test fun capsuleAndSheetOpticsFitTheirMeasuredBounds() {
        for (kind in GlassKind.entries) for (shortSide in listOf(1f, 24f, 36f, 43f, 61f, 72f, 220f)) {
            val optics = kind.optics(shortSide)
            assertTrue(optics.height > 0f && optics.height < shortSide / 2f)
            assertTrue(optics.refraction > 0f && optics.refraction < shortSide / 2f)
            assertTrue(optics.blur > 0f && optics.blur < shortSide / 2f)
        }
        assertTrue(GlassKind.PILL.optics(43f).height < GlassKind.BAR.optics(61f).height)
        assertTrue(GlassKind.SHEET.optics(72f).blur in 28f..34f)
        assertTrue(GlassKind.SHEET.optics(220f).blur in 28f..34f)
    }
}
