package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import com.kyant.backdrop.drawPlainBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.isRuntimeShaderSupported
import io.github.teamper.jhs.model.GlassMode

// Text contrast is applied at the ink, so artwork between the labels can pass
// through unchanged apart from a thin tint and a shallow bend at the perimeter.
internal data class DockMaterial(val tint: Color, val optics: GlassOptics)

internal fun JhsTokens.dockMaterial(mode: GlassMode, sampled: Boolean, shader: Boolean): DockMaterial {
    val base = if (dark) surface else Color.White
    val flat = GlassOptics(0f, 0f, 0f)
    return when (mode) {
        GlassMode.AUTO -> when {
            !sampled -> DockMaterial(base.copy(alpha = .10f), flat)
            shader -> DockMaterial(base.copy(alpha = .035f), GlassOptics(1.8f, 11f, 6f))
            else -> DockMaterial(base.copy(alpha = .06f), GlassOptics(2f, 0f, 0f))
        }
        GlassMode.BLUR -> if (sampled) DockMaterial(base.copy(alpha = .13f), GlassOptics(4.5f, 0f, 0f))
            else DockMaterial(base.copy(alpha = .20f), flat)
        GlassMode.CLEAR -> DockMaterial(base.copy(alpha = .04f), flat)
        GlassMode.SOLID -> DockMaterial(elevated, flat)
    }
}

@Composable
internal fun BoxScope.DockGlass(mode: GlassMode) {
    val colors = jhsPalette
    val backdrop = LocalJhsBackdrop.current.takeIf { mode == GlassMode.AUTO || mode == GlassMode.BLUR }
    val material = colors.dockMaterial(mode, backdrop != null, isRuntimeShaderSupported())
    val shadow = Shadow(5.dp, offset = DpOffset(0.dp, 1.5.dp),
        color = Color(0xFF0C1520).copy(alpha = if (colors.dark) .14f else .07f))
    // Keep the source replacement local to the glass. A gesture and its labels
    // must survive capture being enabled or a different page taking over.
    key(backdrop) {
        val glass = if (backdrop == null) Modifier.background(material.tint) else Modifier.drawPlainBackdrop(
            backdrop = backdrop,
            shape = { CircleShape },
            effects = {
                if (size != Size.Unspecified && size.minDimension > 0f) {
                    val optics = material.optics
                    blur(optics.blur.dp.toPx())
                    if (optics.refraction > 0f) lens(optics.height.dp.toPx(), optics.refraction.dp.toPx(), depthEffect = true)
                }
            },
            onDrawBackdrop = { drawRect(colors.canvas); it() },
            onDrawSurface = { drawRect(material.tint) },
        )
        Spacer(Modifier.matchParentSize().dropShadow(CircleShape, shadow).clip(CircleShape)
            .then(glass).dockRim(colors.dark))
    }
}

private fun Modifier.dockRim(dark: Boolean) = drawWithCache {
    val outline = CircleShape.createOutline(size, layoutDirection, this)
    val glint = Color.White.copy(alpha = if (dark) .37f else .58f)
    val shade = if (dark) Color.White.copy(alpha = .07f) else Color(0xFF182234).copy(alpha = .16f)
    val rim = Brush.sweepGradient(
        0f to shade, .095f to glint, .20f to shade, .43f to shade, .59f to glint, .73f to shade, 1f to shade,
    )
    val reflection = Brush.verticalGradient(
        0f to Color.White.copy(alpha = .11f), .26f to Color.Transparent,
        1f to Color.Black.copy(alpha = .065f),
    )
    val lip = Stroke(.95.dp.toPx().coerceAtLeast(1.5f))
    val inside = Stroke(2.8.dp.toPx())
    onDrawBehind {
        drawOutline(outline, reflection, style = inside)
        drawOutline(outline, rim, style = lip)
    }
}

internal fun JhsTokens.dockCoating(): List<Color> {
    val tint = if (dark) Color.White else Color(0xFF15263D)
    return listOf(tint.copy(alpha = if (dark) .065f else .045f), tint.copy(alpha = if (dark) .045f else .03f))
}
