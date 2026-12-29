package io.github.teamper.jhs.design

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Reference output under a label, with [cover] representing the blurred / refracted sample. */
internal fun GlassKind.glassOver(
    cover: Color, colors: JhsTokens, mode: GlassMode, active: Boolean = false,
    hasBackdrop: Boolean = true, runtimeShader: Boolean = true,
): Color {
    val tint = surfaceColor(colors, mode, active, hasBackdrop, runtimeShader)
    val background = when {
        !hasBackdrop || mode == GlassMode.SOLID || mode == GlassMode.CLEAR -> cover
        mode == GlassMode.AUTO && runtimeShader -> tone(colors.dark).mapSample(cover)
        else -> {
            // Backdrop colorControls uses the Android color matrix in working RGB.
            val y = .213f * cover.red + .715f * cover.green + .072f * cover.blue
            fun channel(v: Float) = (y + (v - y) * 1.25f).coerceIn(0f, 1f)
            Color(channel(cover.red), channel(cover.green), channel(cover.blue))
        }
    }
    return tint.compositeOver(background)
}

private fun GlassTone.mapSample(sample: Color): Color {
    val linear = sample.convert(ColorSpaces.LinearSrgb)
    val y = sample.luminance()
    val mapped = low + (high - low) * y / (knee + (1f - knee) * y)
    val down = y - minOf(linear.red, linear.green, linear.blue)
    val up = maxOf(linear.red, linear.green, linear.blue) - y
    val chroma = minOf(.85f, 1.4f * mapped / maxOf(.0001f, y))
    val gain = minOf(chroma, mapped / maxOf(.0001f, down), (1f - mapped) / maxOf(.0001f, up))
    fun channel(v: Float) = (mapped + (v - y) * gain).coerceIn(0f, 1f)
    return Color(channel(linear.red), channel(linear.green), channel(linear.blue),
        colorSpace = ColorSpaces.LinearSrgb).convert(ColorSpaces.Srgb)
}

class GlassMaterialTest {
    @Test fun onlyUniformCornersEnterTheLens() {
        val size = Size(400f, 100f)
        val density = Density(2f)
        assertEquals(50f, RoundedCornerShape(50).lensRadius(size, density))
        assertEquals(44f, RoundedCornerShape(22.dp).lensRadius(size, density))
        assertEquals(50f, RoundedCornerShape(90.dp).lensRadius(size, density))
        assertEquals(0f, RoundedCornerShape(0.dp).lensRadius(size, density))
        assertEquals(0f, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp).lensRadius(size, density))
        assertEquals(0f, RoundedCornerShape(20.dp, 20.dp, 19.dp, 20.dp).lensRadius(size, density))
    }

    @Test fun automaticGlassPreservesArtworkHueAndMidtoneStructure() {
        for (dark in listOf(false, true)) for (kind in GlassKind.entries) {
            val colors = palette(dark, AccentMode.INDIGO)
            val tint = kind.surfaceColor(colors, GlassMode.AUTO, active = false, hasBackdrop = true)
            assertTrue(tint.alpha <= if (kind == GlassKind.SHEET) .20f else .12f)
            fun through(color: Color) = kind.glassOver(color, colors, GlassMode.AUTO)
            val red = through(Color.Red)
            val blue = through(Color.Blue)
            val separation = if (kind == GlassKind.SHEET) .06f else .23f
            assertTrue("$kind $dark $red", red.red - red.blue > separation)
            assertTrue("$kind $dark $blue", blue.blue - blue.red > separation)
            val neutral = through(Color(0xFFF2F2F7))
            assertTrue("$kind $dark $neutral", kotlin.math.abs(neutral.blue - neutral.red) < .04f)
            val samples = listOf(Color.Black, Color.DarkGray, Color.Gray, Color.LightGray, Color.White)
                .map { through(it).luminance() }
            assertTrue("$kind $dark $samples", samples.zipWithNext().all { (a, b) -> b > a })
        }
    }

    @Test fun darkSheetsStayElevatedOverAnEmptyOrBlackPage() {
        val colors = palette(true, AccentMode.INDIGO)
        for (mode in GlassMode.entries) for (shader in listOf(false, true)) for (capture in listOf(false, true)) {
            val sheet = GlassKind.SHEET.glassOver(Color.Black, colors, mode, hasBackdrop = capture, runtimeShader = shader)
            assertTrue("$mode $shader $capture $sheet", sheet.luminance() >= .015f)
        }
    }

    @Test fun sampledSheetSupportsSecondaryLabelsAndActions() {
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, if (dark) Color(0xFFBFAAFF) else Color(0xFF683678))
            for (mode in GlassMode.entries) for (shader in listOf(false, true)) {
                for (cover in listOf(Color.White, Color.Black, Color.Red, Color.Green, Color.Blue)) {
                    val sheet = GlassKind.SHEET.glassOver(cover, colors, mode, runtimeShader = shader)
                    for (ink in listOf(colors.secondary, colors.accent, colors.danger)) {
                        assertTrue("$mode $dark $cover $sheet $ink", contrast(ink, sheet) >= 4.5)
                    }
                }
            }
        }
    }
}
