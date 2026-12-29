package io.github.teamper.jhs.design

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.kyant.backdrop.BackdropEffectScope
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.colorControls
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.effects.runtimeShaderEffect
import io.github.teamper.jhs.model.GlassMode

internal data class GlassOptics(val blur: Float, val height: Float, val refraction: Float)

internal fun GlassKind.optics(shortSideDp: Float): GlassOptics = when (this) {
    GlassKind.PILL -> GlassOptics(minOf(3.5f, shortSideDp * .085f), minOf(10f, shortSideDp * .27f), minOf(9f, shortSideDp * .23f))
    GlassKind.BAR -> GlassOptics(minOf(4.8f, shortSideDp * .09f), minOf(16f, shortSideDp * .31f), minOf(14f, shortSideDp * .26f))
    GlassKind.SHEET -> GlassOptics(minOf(13f, shortSideDp * .18f), minOf(20f, shortSideDp * .25f), minOf(16f, shortSideDp * .20f))
}

internal fun GlassKind.surfaceColor(
    colors: JhsTokens, mode: GlassMode, active: Boolean, hasBackdrop: Boolean, runtimeShader: Boolean = true,
): Color {
    if (mode == GlassMode.SOLID) return colors.elevated
    val adaptive = mode == GlassMode.AUTO && hasBackdrop && runtimeShader
    val crisp = !hasBackdrop || mode == GlassMode.CLEAR
    val alpha = when {
        adaptive -> if (this == GlassKind.SHEET) .18f else .09f
        this == GlassKind.SHEET && colors.dark -> .95f
        this == GlassKind.SHEET -> if (crisp) .94f else .91f
        crisp -> .79f
        else -> .74f
    }
    val base = when {
        colors.dark && this == GlassKind.SHEET -> colors.elevated
        colors.dark && !adaptive -> colors.surface.copy(alpha = .3f).compositeOver(colors.canvas)
        else -> colors.surface
    }
    val tint = if (active) colors.tint.copy(alpha = if (adaptive) .36f else .04f).compositeOver(base) else base
    return tint.copy(alpha = alpha)
}

// The shader works in linear sRGB. Sheets carry secondary and accent text as well as primary text.
internal data class GlassTone(val low: Float, val high: Float, val knee: Float)

internal fun GlassKind.tone(dark: Boolean) = when {
    dark && this == GlassKind.SHEET -> GlassTone(.019f, .037f, .21f)
    dark -> GlassTone(.0018f, .068f, .21f)
    else -> GlassTone(if (this == GlassKind.SHEET) .80f else .445f, 1f, 1f)
}

// Backdrop 2.0.1 chooses the lens quadrant before centring its coordinates. Check resolved
// corner sizes, including percentage corners, rather than guessing from the type of control.
internal fun RoundedCornerShape.lensRadius(size: Size, density: Density): Float {
    val radius = topStart.toPx(size, density)
    if (radius != topEnd.toPx(size, density) || radius != bottomStart.toPx(size, density) ||
        radius != bottomEnd.toPx(size, density)) return 0f
    return minOf(radius, size.minDimension / 2f)
}

internal fun BackdropEffectScope.glassMaterial(
    kind: GlassKind, outline: RoundedCornerShape, dark: Boolean, adaptive: Boolean,
) {
    if (size == Size.Unspecified || size.minDimension <= 0f) return
    val optics = kind.optics(size.minDimension / density)
    // Blur first so Clamp samples the actual bounds. No synthetic padding enters the lens.
    blur(optics.blur.dp.toPx())
    if (!adaptive) {
        colorControls(saturation = 1.25f)
        return
    }
    val radius = outline.lensRadius(size, this)
    if (radius > 0f) lens(optics.height.dp.toPx(), optics.refraction.dp.toPx(), depthEffect = true)
    val tone = kind.tone(dark)
    val feather = minOf(5.dp.toPx(), size.minDimension * .11f)
    // Backdrop caches the program on the draw node. Resize/theme changes only update uniforms.
    runtimeShaderEffect("JhsGlassTone", GlassToneShader, "scene") {
        setFloatUniform("halfSize", size.width / 2f, size.height / 2f)
        setFloatUniform("radius", radius)
        setFloatUniform("feather", feather)
        setFloatUniform("tone", tone.low, tone.high, tone.knee)
        setColorUniform("midGray", Color(0xFF808080))
    }
}

// Map luminance independently of hue. Keep near-whites neutral as their luminance falls,
// then limit chroma to the destination gamut. The rim transmits more of the original image.
private const val GlassToneShader = """
uniform shader scene;
uniform float2 halfSize;
uniform float radius;
uniform float feather;
uniform float3 tone;
layout(color) uniform half4 midGray;

half4 main(float2 p) {
    float4 src = scene.eval(p);
    float3 raw = src.rgb / max(src.a, 0.0001);
    // A managed sRGB gray converts to 0.216 in linear space, including on P3 displays.
    // On untagged Skia buffers the color intrinsics are identities and it stays at 0.502.
    bool untagged = toLinearSrgb(midGray.rgb).g > 0.36;
    float3 rgb = untagged
        ? mix(raw / 12.92, pow((max(raw, 0.0) + 0.055) / 1.055, float3(2.4)), step(0.04045, raw))
        : toLinearSrgb(raw);
    rgb = clamp(rgb, 0.0, 1.0);
    float y = dot(rgb, float3(0.2126, 0.7152, 0.0722));
    float mapped = mix(tone.x, tone.y, y / mix(tone.z, 1.0, y));
    float3 c = rgb - y;
    float down = max(0.0001, -min(c.r, min(c.g, c.b)));
    float up = max(0.0001, max(c.r, max(c.g, c.b)));
    float chroma = min(0.85, 1.4 * mapped / max(y, 0.0001));
    float gain = min(chroma, min(mapped / down, (1.0 - mapped) / up));
    float3 linear = clamp(mapped + c * gain, 0.0, 1.0);
    float3 safe = untagged
        ? mix(linear * 12.92, 1.055 * pow(linear, float3(1.0 / 2.4)) - 0.055, step(0.0031308, linear))
        : fromLinearSrgb(linear);
    float2 q = abs(p - halfSize) - halfSize + radius;
    float inset = radius - length(max(q, 0.0)) - min(max(q.x, q.y), 0.0);
    float rim = radius > 0.0 ? 0.48 * (1.0 - smoothstep(0.0, feather, inset)) : 0.0;
    return half4(mix(safe, raw, rim) * src.a, src.a);
}
"""

// Both strokes are clipped by the surface. The broad, faint internal reflection meets
// a narrow highlight at oblique angles. Nothing is painted across the text area.
internal fun Modifier.glassRim(shape: RoundedCornerShape, dark: Boolean) = drawWithCache {
    val outline = shape.createOutline(size, layoutDirection, this)
    val glint = Color.White.copy(alpha = if (dark) .33f else .82f)
    val shade = if (dark) Color.White.copy(alpha = .085f) else Color(0xFF1B2434).copy(alpha = .15f)
    val reflected = Color.White.copy(alpha = if (dark) .17f else .55f)
    val rim = Brush.sweepGradient(
        0f to shade, .085f to glint, .22f to reflected, .40f to shade, .51f to shade,
        .59f to glint, .76f to reflected, .92f to shade, 1f to shade,
    )
    val inside = Brush.verticalGradient(
        0f to Color.White.copy(alpha = if (dark) .055f else .20f),
        .32f to Color.Transparent,
        1f to Color.Black.copy(alpha = if (dark) .13f else .055f),
    )
    val reflection = Stroke(3.6.dp.toPx())
    val lip = Stroke(1.1.dp.toPx().coerceAtLeast(1.5f))
    onDrawBehind {
        drawOutline(outline, inside, style = reflection)
        drawOutline(outline, rim, style = lip)
    }
}
