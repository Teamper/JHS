package io.github.teamper.jhs.design

import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContrastTest {
    @Test fun systemTintsAndGroupedSurfacesUseSeparateReadableInks() {
        val light = palette(false, AccentMode.INDIGO)
        val dark = palette(true, AccentMode.INDIGO)
        assertEquals(Color(0xFFF2F2F7), light.canvas)
        assertEquals(Color.White, light.surface)
        assertEquals(Color(0xFF007AFF), light.tint)
        assertEquals(Color.Black, dark.canvas)
        assertEquals(Color(0xFF1C1C1E), dark.surface)
        assertEquals(Color(0xFF0A84FF), dark.tint)
        for (colors in listOf(light, dark)) {
            assertTrue(contrast(colors.tint, colors.canvas) >= 3.0)
            assertTrue(contrast(colors.tint, colors.surface) >= 3.0)
            for (background in listOf(colors.canvas, colors.surface)) {
                val selected = colors.tint.copy(alpha = if (colors.dark) .17f else .11f).compositeOver(background)
                assertTrue(contrast(colors.accent, selected) >= 4.5)
            }
        }
    }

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

    @Test fun translucentGlassKeepsTextLegibleOverLightAndDarkArtwork() {
        val modes = GlassMode.entries.filterNot { it == GlassMode.SOLID }
        val states = listOf(false, true)
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, Color(0xFF8E8E8E))
            for (mode in modes) for (kind in GlassKind.entries) {
                for (active in states) for (hasBackdrop in states) for (shader in states) {
                    val tint = kind.surfaceColor(colors, mode, active, hasBackdrop, shader)
                    val context = "dark=$dark mode=$mode kind=$kind active=$active backdrop=$hasBackdrop shader=$shader"
                    assertTrue(context, tint.alpha < if (kind == GlassKind.SHEET) .96f else .86f)
                    for (cover in listOf(Color.White, Color.Black, Color.Gray, Color.Red, Color.Green, Color.Blue,
                        Color.Yellow, Color.Cyan, Color.Magenta)) {
                        val background = kind.glassOver(cover, colors, mode, active, hasBackdrop, shader)
                        assertTrue("$context cover=$cover", contrast(colors.text, background) >= 4.5)
                    }
                }
            }
        }
    }

    @Test fun bothDockLabelsStayReadableOnTheFloatingSurface() {
        val samples = listOf(Color.White, Color.Black, Color.Gray, Color.Red, Color.Green, Color.Blue,
            Color.Yellow, Color.Cyan, Color.Magenta)
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, if (dark) Color(0xFFBFAAFF) else Color(0xFF683678))
            for (mode in GlassMode.entries) for (cover in samples) {
                val stops = colors.tabCoating(mode)
                for (wash in stops) {
                    if (mode == GlassMode.SOLID) assertEquals(1f, wash.alpha)
                    else assertTrue("selection must preserve the BAR", wash.alpha <= .12f)
                }
                for ((backdrop, shader) in listOf(false to false, true to false, true to true)) {
                    val background = GlassKind.BAR.glassOver(cover, colors, mode,
                        hasBackdrop = backdrop, runtimeShader = shader)
                    val context = "dark=$dark accent=$accent mode=$mode cover=$cover backdrop=$backdrop shader=$shader"
                    val glow = colors.accent.copy(alpha = .16f).compositeOver(background)
                    assertTrue("status $context", contrast(colors.glassToggleInk(true), glow) >= 4.5)
                    // Both glyphs can intersect the lens as it passes through the midpoint.
                    val selected = stops.map { it.compositeOver(background) }
                    for (surface in listOf(background) + selected + selected.map { colors.tabGlint().compositeOver(it) }) {
                        for (weight in listOf(0f, .5f, 1f)) {
                            val ink = androidx.compose.ui.graphics.lerp(colors.dockInk(false), colors.dockInk(true), weight)
                            val ratio = contrast(ink, surface)
                            assertTrue("lens $context weight=$weight ink=$ink surface=$surface ratio=$ratio", ratio >= 4.5)
                        }
                    }
                }
            }
        }
    }

    @Test fun dockKeepsLowContrastDynamicAccentsReadable() {
        for (dark in listOf(false, true)) {
            val dynamic = if (dark) Color(0xFF939393) else Color(0xFF686868)
            val colors = palette(dark, AccentMode.DYNAMIC, dynamic)
            assertEquals(dynamic, colors.accent)
            val cover = if (dark) Color.White else Color.Black
            for (mode in GlassMode.entries) for (shader in listOf(false, true)) {
                val background = GlassKind.BAR.glassOver(cover, colors, mode, runtimeShader = shader)
                for (stop in colors.tabCoating(mode)) {
                    val seat = stop.compositeOver(background)
                    for (surface in listOf(seat, colors.tabGlint().compositeOver(seat))) {
                        val ratio = contrast(colors.dockInk(true), surface)
                        assertTrue("dark=$dark mode=$mode shader=$shader ratio=$ratio", ratio >= 4.5)
                    }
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
        assertTrue(GlassKind.PILL.optics(43f).blur in 2f..4f)
        assertTrue(GlassKind.BAR.optics(52f).blur in 3f..5f)
        assertTrue(GlassKind.SHEET.optics(72f).blur in 12f..14f)
        assertTrue(GlassKind.SHEET.optics(220f).blur in 12f..14f)
    }
}
