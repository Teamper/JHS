package io.github.teamper.jhs.design

import android.view.MotionEvent
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.teamper.jhs.model.GlassMode
import kotlin.math.abs

private val trackWidth = 48.dp
private val trackHeight = 22.dp
private val thumbWidth = 30.dp
private val thumbInset = 1.5.dp
private val travel = trackWidth - thumbWidth - thumbInset * 2
private val settle = spring<Float>(dampingRatio = .82f, stiffness = 680f, visibilityThreshold = .001f)

@Composable
fun JhsSwitch(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier,
              enabled: Boolean = true) {
    val motion = remember { SwitchMotion(checked) }
    val target = if (onCheckedChange == null) modifier else modifier
        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
        .switchInput(motion, checked, enabled, change = onCheckedChange)
    Box(target, contentAlignment = Alignment.Center) { SwitchFace(motion, checked, enabled) }
}

@Stable
internal class SwitchMotion(checked: Boolean) : LifecycleEventObserver {
    var progress by mutableFloatStateOf(if (checked) 1f else 0f)
    var contact by mutableStateOf(Offset.Zero)
    var pressed by mutableStateOf(false)
    var releases by mutableIntStateOf(0)
        private set

    override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
        if (event == Lifecycle.Event.ON_PAUSE) end(source.lifecycle)
    }

    fun end(lifecycle: Lifecycle) {
        lifecycle.removeObserver(this)
        if (!pressed) return
        pressed = false
        // Down and up can arrive in one frame, including a drag that the caller rejects.
        releases++
    }
}

@Composable
internal fun Modifier.switchInput(
    motion: SwitchMotion, checked: Boolean, enabled: Boolean, endInset: Dp? = null, change: (Boolean) -> Unit,
): Modifier {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val haptics = LocalHapticFeedback.current
    val window = LocalWindowInfo.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val available = enabled && !LocalGlassInputBlocked.current && window.isWindowFocused
    val latestChange by rememberUpdatedState(change)

    // The inner handler owns touch from down. toggleable supplies one merged role, keyboard and
    // accessibility activation for the entire row (or the standalone 48 dp target).
    return toggleable(checked, available, role = Role.Switch) {
        if (available && lifecycle.currentState == Lifecycle.State.RESUMED) latestChange(it)
    }.pointerInput(motion, checked, available, rtl, lifecycle, endInset) {
        awaitEachGesture {
            val down = awaitFirstDown()
            down.consume()
            if (!available || lifecycle.currentState != Lifecycle.State.RESUMED ||
                (currentEvent.motionEvent?.pointerCount ?: currentEvent.changes.size) != 1) return@awaitEachGesture

            val bounds = size
            val half = trackWidth.toPx() / 2f
            val x = if (endInset == null) size.width / 2f else {
                val fromEnd = endInset.roundToPx() + half
                if (rtl) fromEnd else size.width - fromEnd
            }
            val center = Offset(x, size.height / 2f)
            val start = down.position - center
            val onTrack = abs(start.x) <= half && abs(start.y) <= half
            val gesture = SwitchGesture(checked, motion.progress, travel.toPx(), rtl, onTrack, viewConfiguration.touchSlop)
            motion.contact = if (onTrack) start else Offset.Zero
            motion.pressed = true
            // Only the active press needs an observer, even on pages with many switches.
            lifecycle.addObserver(motion)
            try {
                while (motion.pressed) {
                    val event = awaitPointerEvent()
                    val pointer = event.changes.singleOrNull() ?: break
                    if (!motion.pressed || !window.isWindowFocused || lifecycle.currentState != Lifecycle.State.RESUMED ||
                        pointer.id != down.id || pointer.isConsumed || size != bounds ||
                        (event.motionEvent?.pointerCount ?: 1) != 1 || event.motionEvent?.actionMasked == MotionEvent.ACTION_CANCEL) break

                    val delta = pointer.position - down.position
                    gesture.move(delta.x, delta.y)
                    if (gesture.phase == SwitchGesture.Phase.ENDED) break
                    if (gesture.phase == SwitchGesture.Phase.PRESS &&
                        (pointer.position.x !in 0f..size.width.toFloat() || pointer.position.y !in 0f..size.height.toFloat())) break
                    if (onTrack) {
                        motion.progress = gesture.progress
                        motion.contact = pointer.position - center
                    }
                    if (pointer.changedToUp()) {
                        pointer.consume()
                        gesture.release()?.let { value ->
                            haptics.performHapticFeedback(if (value) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
                            latestChange(value)
                        }
                        break
                    }
                    if (gesture.phase == SwitchGesture.Phase.DRAG) pointer.consume()
                    else if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed }) break
                }
            } finally {
                motion.end(lifecycle)
            }
        }
    }
}

@Composable
internal fun SwitchFace(motion: SwitchMotion, checked: Boolean, enabled: Boolean) {
    val colors = jhsPalette
    val solid = LocalGlassMode.current == GlassMode.SOLID
    val lifted by animateFloatAsState(if (motion.pressed) 1f else 0f, settle, label = "switch-lift")
    // The parent may ask for confirmation or refuse a change. Always settle to its current value.
    LaunchedEffect(motion, checked, motion.pressed, motion.releases) {
        val target = if (checked) 1f else 0f
        if (!motion.pressed && motion.progress != target) {
            animate(motion.progress, target, animationSpec = settle) { value, _ ->
                if (!motion.pressed) motion.progress = value
            }
        }
    }
    Spacer(Modifier.size(trackWidth, trackHeight).drawWithCache {
        val off = if (colors.dark) Color(0xFF3C3C42) else Color(0xFFCACAD0)
        val green = if (colors.dark) Color(0xFF30D158) else Color(0xFF34C759)
        val thumb = if (colors.dark) Color(0xFFD3D4D8) else Color.White
        val rim = Stroke(.65.dp.toPx().coerceAtLeast(1f))
        val inset = thumbInset.toPx()
        val width = thumbWidth.toPx() / 2f
        val height = size.height / 2f - inset
        val stride = (size.width / 2f - width - inset) * (if (layoutDirection == LayoutDirection.Rtl) -1f else 1f)
        var lens: PressedLens? = null
        onDrawBehind {
            if (height <= 0f || size.width < size.height) return@onDrawBehind
            val progress = motion.progress
            val fraction = progress.coerceIn(0f, 1f)
            val fill = when (fraction) {
                0f -> off
                1f -> green
                else -> lerp(off, green, fraction)
            }
            val track = if (enabled) fill else lerp(colors.surface, fill, .48f)
            val lift = lifted.coerceIn(0f, 1f)
            val stretch = 4f * fraction * (1f - fraction)
            val offset = Offset((2f * progress - 1f) * stride, -.8.dp.toPx() * lift)
            val origin = center + offset
            val radii = Offset(width * (1f + lift * (.20f + .10f * stretch)),
                height * (1f + lift * (.52f - .05f * stretch)))
            val topLeft = origin - radii
            val bounds = Size(radii.x * 2f, radii.y * 2f)
            val curve = CornerRadius(radii.y)
            val active = if (solid || lift == 0f) null else lens ?: PressedLens(size).also { lens = it }
            if (active == null) {
                lens = null
                drawRoundRect(track, cornerRadius = CornerRadius(size.height / 2f))
            } else {
                drawPath(active.refract(origin, radii, lift), track)
            }
            if (solid) {
                drawRoundRect(thumb, topLeft, bounds, curve)
                drawRoundRect(lerp(track, Color.Black, .28f), topLeft, bounds, curve, style = rim)
                return@onDrawBehind
            }

            drawRoundRect(Color.Black, topLeft + Offset(0f, .8.dp.toPx()), bounds, curve, alpha = .10f)
            drawRoundRect(thumb, topLeft, bounds, curve, alpha = 1f - .88f * lift)
            if (active != null) {
                drawRoundRect(Color.White, topLeft, bounds, curve, alpha = .78f * lift, style = rim)
                val contact = motion.contact - offset
                val lightX = (contact.x * .45f).coerceIn(-radii.x * .38f, radii.x * .38f)
                val lightY = (contact.y * .22f).coerceIn(-radii.y * .16f, radii.y * .16f) - radii.y * .4f
                withTransform({
                    translate(origin.x + lightX, origin.y + lightY)
                    scale(1f, .33f, Offset.Zero)
                }) { drawCircle(active.glint, active.radius, Offset.Zero, alpha = lift) }
            }
        }
    })
}

/** Allocated for a press and its spring return only. */
private class PressedLens(size: Size) {
    private val lens = SwitchLens(size)
    private val path = Path()
    val radius = size.height * .31f
    val glint = Brush.radialGradient(
        listOf(Color.White, Color(0x00FFFFFF)), center = Offset.Zero, radius = radius,
    )

    fun refract(origin: Offset, radii: Offset, lift: Float): Path {
        path.rewind()
        var first = true
        lens.trace(origin, radii, lift) { point ->
            if (first) path.moveTo(point.x, point.y) else path.lineTo(point.x, point.y)
            first = false
        }
        path.close()
        return path
    }
}
