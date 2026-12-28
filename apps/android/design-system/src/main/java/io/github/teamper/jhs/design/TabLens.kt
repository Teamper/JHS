package io.github.teamper.jhs.design

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.*
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.kyant.backdrop.backdrops.rememberCanvasBackdrop
import com.kyant.backdrop.drawPlainBackdrop
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.isRuntimeShaderSupported
import io.github.teamper.jhs.model.GlassMode
import kotlin.math.abs
import kotlin.math.roundToInt

// Both the cutout and the raised element use the measured, pixel-rounded slot size.
// The source stays inside the track even when the finger pulls beyond the end stops.
internal class TabOptics(
    val count: Int, private val rtl: Boolean, val motion: TabMotion, private val lift: State<Float>,
) {
    val pressure get() = lift.value.coerceIn(0f, 1f)
    private val position get() = if (rtl) count - 1f - motion.position else motion.position
    val sourcePosition get() = position.coerceIn(0f, count - 1f)

    data class Frame(
        val center: Offset, val source: Offset, val scaleX: Float, val scaleY: Float, val zoom: Float,
    )

    // A real label is always a single, unmasked layer. The available padding limits
    // magnification for narrow cells and large fonts, independently of the glass edge.
    fun labelScale(index: Int, size: Size, density: Density): Float = with(density) {
        if (size == Size.Unspecified || size.minDimension <= 0f) return 1f
        val growth = minOf(.175f, 6.dp.toPx() / size.width, 7.dp.toPx() / size.height)
        1f + growth * pressure * motion.weight(index)
    }

    fun frame(slot: Size, density: Density): Frame = with(density) {
        val strength = pressure
        val speed = (motion.velocity / 10f).coerceIn(-1f, 1f) * if (rtl) -1f else 1f
        val stretch = abs(speed)
        val inset = 3.dp.toPx().coerceAtMost(slot.minDimension * .25f)
        val x = (position + .5f) * slot.width
        Frame(
            center = Offset(x + strength * speed * 1.5.dp.toPx(), slot.height * .5f - strength * 1.4.dp.toPx()),
            source = Offset((sourcePosition + .5f) * slot.width, slot.height * .5f),
            scaleX = 1f - inset * 2f / slot.width + (.11f + .085f * stretch) * strength,
            scaleY = 1f - inset * 2f / slot.height + (.21f - .07f * stretch) * strength,
            zoom = 1f + .175f * strength,
        )
    }
}

@Composable
internal fun BoxScope.TabLens(optics: TabOptics, style: TabStyle) {
    val raised by remember(optics) { derivedStateOf { optics.pressure > .001f } }
    val mode = LocalGlassMode.current
    val dock = style == TabStyle.Dock && mode != GlassMode.SOLID
    // Only the finished glass and its reflection enter the temporary sample.
    // The lens and real labels are both siblings of this layer.
    val capture = raised && (mode == GlassMode.AUTO || mode == GlassMode.BLUR) && LocalJhsBackdrop.current != null
    val track = if (capture) rememberGraphicsLayer() else null
    val colors = jhsPalette
    Box(Modifier.matchParentSize().then(if (raised) Modifier.lensCutout(optics, track) else Modifier)) {
        if (style == TabStyle.Dock) DockGlass(mode)
        else LiquidGlassSurface(Modifier.matchParentSize(), kind = GlassKind.BAR) {}
        Spacer(Modifier.matchParentSize().drawWithCache {
            val wash = Brush.verticalGradient(if (dock) colors.dockCoating() else colors.tabCoating(mode))
            val light = if (dock) Color.White.copy(alpha = .12f) else colors.tabGlint()
            val glint = Brush.radialGradient(listOf(light, Color.Transparent),
                center = Offset.Zero, radius = size.height.coerceAtLeast(1f))
            val slot = Size((size.width / optics.count).roundToInt().toFloat(), size.height)
            val inset = 3.dp.toPx().coerceAtMost(slot.minDimension * .25f)
            val panel = Size(slot.width - inset * 2, slot.height - inset * 2)
            val radius = CornerRadius(panel.minDimension / 2)
            onDrawBehind {
                val left = optics.sourcePosition * slot.width + inset
                val topLeft = Offset(left, inset)
                drawRoundRect(wash, topLeft, panel, radius)
                if (optics.pressure > 0f) {
                    val spot = optics.motion.touch
                    translate(spot.x, spot.y) {
                        drawRoundRect(glint, topLeft - spot, panel, radius, alpha = optics.pressure)
                    }
                }
            }
        })
    }
    if (raised) RaisedLens(optics, track, mode, dock)
}

private fun Modifier.lensCutout(optics: TabOptics, track: GraphicsLayer?) = drawWithCache {
    val path = Path()
    val slot = Size((size.width / optics.count).roundToInt().toFloat(), size.height)
    onDrawWithContent {
        if (slot.minDimension <= 0f) return@onDrawWithContent drawContent()
        val frame = optics.frame(slot, this)
        val bounds = Size(slot.width * frame.scaleX, slot.height * frame.scaleY)
        val radius = slot.minDimension / 2f
        path.rewind()
        path.addRoundRect(RoundRect(Rect(frame.center - Offset(bounds.width / 2f, bounds.height / 2f), bounds),
            CornerRadius(radius * frame.scaleX, radius * frame.scaleY)))
        // Exclusive masks avoid painting the translucent surface twice.
        if (track != null) {
            track.record { this@onDrawWithContent.drawContent() }
            clipPath(path, ClipOp.Difference) { drawLayer(track) }
        } else {
            // CLEAR, SOLID and software rendering replay the same children directly.
            clipPath(path, ClipOp.Difference) { this@onDrawWithContent.drawContent() }
            clipPath(path) {
                translate(frame.center.x - frame.source.x, frame.center.y - frame.source.y) {
                    scale(frame.zoom, frame.zoom, frame.source) { this@onDrawWithContent.drawContent() }
                }
            }
        }
    }
}

@Composable
private fun BoxScope.RaisedLens(optics: TabOptics, track: GraphicsLayer?, mode: GlassMode, dock: Boolean) {
    val transform: GraphicsLayerScope.() -> Unit = {
        if (size != Size.Unspecified && size.minDimension > 0f) {
            val frame = optics.frame(size, this)
            translationX = frame.center.x - size.width / 2f
            translationY = frame.center.y - size.height / 2f
            scaleX = frame.scaleX
            scaleY = frame.scaleY
            shadowElevation = optics.pressure * 4.dp.toPx()
            shape = CircleShape
            clip = true
        }
    }
    val lens = if (track == null) Modifier.graphicsLayer(transform) else {
        val sample = rememberCanvasBackdrop {
            if (size.minDimension > 0f) {
                val frame = optics.frame(size, this)
                // Deform the boundary without stretching the glyphs along with it.
                scale(frame.zoom / frame.scaleX, frame.zoom / frame.scaleY) {
                    translate(center.x - frame.source.x, center.y - frame.source.y) { drawLayer(track) }
                }
            }
        }
        Modifier.drawPlainBackdrop(sample, shape = { CircleShape }, layerBlock = transform, effects = {
            // Backdrop starts observing uniforms before the first measurement.
            val strength = optics.pressure
            if (mode == GlassMode.AUTO && isRuntimeShaderSupported() && size != Size.Unspecified && size.minDimension > 0f) {
                val short = size.minDimension
                lens(short * .15f, short * .075f * strength, depthEffect = true)
            }
        })
    }
    val dark = jhsPalette.dark
    Box(Modifier.align(AbsoluteAlignment.CenterLeft).fillMaxWidth(1f / optics.count).fillMaxHeight()
        .then(lens).drawWithCache {
            val rim = Brush.linearGradient(listOf(
                Color.White.copy(alpha = if (dark) .7f else .96f), Color.Transparent,
                Color.Black.copy(alpha = if (dark) .18f else .12f), Color.White.copy(alpha = .78f),
            ))
            val stroke = Stroke(if (dock) 1.35.dp.toPx() else 2.2.dp.toPx())
            onDrawBehind {
                drawRoundRect(rim, cornerRadius = CornerRadius(size.minDimension / 2f),
                    style = stroke, alpha = optics.pressure * if (dock) .66f else 1f)
            }
        })
}

internal fun JhsTokens.tabGlint() = Color.White.copy(alpha = if (dark) .025f else .29f)

internal fun JhsTokens.tabCoating(mode: GlassMode): List<Color> {
    val neutral = if (dark) Color.White else Color.Black
    val stops = if (dark) listOf(.055f, .075f) else listOf(.065f, .045f)
    return stops.map { alpha ->
        val shade = neutral.copy(alpha = alpha)
        if (mode == GlassMode.SOLID) shade.compositeOver(elevated) else shade
    }
}
