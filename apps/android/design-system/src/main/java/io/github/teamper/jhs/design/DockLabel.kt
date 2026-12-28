package io.github.teamper.jhs.design

import android.graphics.BlendMode
import android.graphics.BlendModeColorFilter
import android.graphics.ColorMatrixColorFilter
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.LayerOutsets
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.withSaveLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.GlassMode

internal fun JhsTokens.dockUnderInk() = if (dark) Color.Black.copy(alpha = .69f) else Color.White.copy(alpha = .70f)

// The mask is the actual icon and shaped text, including counters. Apply it to
// the single label inside its transform, after the moving lens has been drawn.
@Composable
internal fun Modifier.dockLabelProtection(): Modifier {
    if (LocalGlassMode.current == GlassMode.SOLID) return this
    val color = jhsPalette.dockUnderInk()
    if (Build.VERSION.SDK_INT < 31 || !LocalView.current.isHardwareAccelerated) return softOutline(color)
    val radius = with(LocalDensity.current) { 1.25.dp.toPx() }
    val effect = remember(color, radius) { inkEffect(color, radius) }
    return graphicsLayer {
        outsets = LayerOutsets(3.dp)
        renderEffect = effect
    }
}

@RequiresApi(31)
private fun inkEffect(color: Color, radius: Float): androidx.compose.ui.graphics.RenderEffect {
    // Expand the alpha of fine strokes, then taper the blur to zero within a
    // couple of dp. Tint only after clamping so dense text cannot overbrighten.
    val blur = RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.DECAL)
    val coverage = ColorMatrixColorFilter(floatArrayOf(
        0f, 0f, 0f, 0f, 0f,
        0f, 0f, 0f, 0f, 0f,
        0f, 0f, 0f, 0f, 0f,
        0f, 0f, 0f, 3.1f, -4f,
    ))
    val mask = RenderEffect.createColorFilterEffect(coverage, blur)
    val underlay = RenderEffect.createColorFilterEffect(BlendModeColorFilter(color.toArgb(), BlendMode.SRC_IN), mask)
    return RenderEffect.createBlendModeEffect(underlay, RenderEffect.createOffsetEffect(0f, 0f),
        BlendMode.SRC_OVER).asComposeRenderEffect()
}

// Pre-31 and software canvases can still expand the same alpha mask. Only the
// small label is recorded. Overlapping offsets are tinted once as a group.
private fun Modifier.softOutline(color: Color) = drawWithCache {
    val ink = obtainGraphicsLayer()
    val radius = .75.dp.toPx()
    val diagonal = radius * .707f
    val offsets = listOf(
        Offset(radius, 0f), Offset(-radius, 0f), Offset(0f, radius), Offset(0f, -radius),
        Offset(diagonal, diagonal), Offset(-diagonal, diagonal), Offset(diagonal, -diagonal), Offset(-diagonal, -diagonal),
    )
    val bounds = Rect(Offset.Zero, size).inflate(radius + 1f)
    val paint = Paint().apply { colorFilter = ColorFilter.tint(color) }
    onDrawWithContent {
        ink.record { this@onDrawWithContent.drawContent() }
        drawContext.canvas.withSaveLayer(bounds, paint) {
            for (offset in offsets) translate(offset.x, offset.y) { drawLayer(ink) }
        }
        drawLayer(ink)
    }
}
