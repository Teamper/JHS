package io.github.teamper.jhs.design

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.runtime.*
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlin.math.abs

internal sealed interface TabTarget {
    class Press(val index: Int) : TabTarget
    data object Drag : TabTarget
    class Release : TabTarget
}

@Stable
internal class TabMotion(initial: Int) {
    var target by mutableStateOf<TabTarget>(TabTarget.Release())
    var position by mutableFloatStateOf(initial.toFloat())
    var velocity by mutableFloatStateOf(0f)
    var touch by mutableStateOf(Offset.Zero)
    var lastMove by mutableLongStateOf(0L)

    fun release(speed: Float = 0f) {
        velocity = speed
        // A completed gesture needs a new spring even if down and up shared a frame.
        target = TabTarget.Release()
    }

    fun weight(index: Int): Float {
        val proximity = (1f - abs(position - index)).coerceIn(0f, 1f)
        return proximity * proximity * (3f - 2f * proximity)
    }
}

/** Pointer samples go straight to the layer. Only a press or release starts a travel spring. */
@Composable
internal fun rememberTabLift(motion: TabMotion, selected: Int): State<Float> {
    val target = motion.target
    val scale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f
    val held = target !is TabTarget.Release
    LaunchedEffect(motion, selected, target, scale) {
        if (target is TabTarget.Drag) {
            // Relax the stretch when the finger stops, without an idle frame clock.
            snapshotFlow { motion.lastMove }.collectLatest { sample ->
                delay(42)
                if (motion.velocity != 0f) animate(motion.velocity, 0f, animationSpec = tween(100)) { value, _ ->
                    if (motion.target === target && sample == motion.lastMove) motion.velocity = value
                }
            }
        } else {
            val end = ((target as? TabTarget.Press)?.index ?: selected).toFloat()
            val speed = motion.velocity
            if (scale == 0f || (motion.position == end && speed == 0f)) {
                motion.position = end
                motion.velocity = 0f
            } else {
                animate(motion.position, end, speed.coerceIn(-6f, 6f),
                    spring(dampingRatio = .76f, stiffness = 520f, visibilityThreshold = .001f)) { value, velocity ->
                    if (motion.target === target) {
                        motion.position = value
                        motion.velocity = velocity
                    }
                }
            }
        }
    }
    val lift = if (held) 1f else 0f
    if (scale == 0f) return rememberUpdatedState(lift)
    return animateFloatAsState(lift,
        spring(dampingRatio = .72f, stiffness = if (held) 680f else 440f), label = "tab-lift")
}
