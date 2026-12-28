package io.github.teamper.jhs.design

import android.view.MotionEvent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState

internal enum class TabStyle(val height: Dp) {
    Dock(dockHeight), Channel(48.dp), Segment(44.dp)
}

@Composable
fun <T> ChannelSelector(
    values: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit, modifier: Modifier = Modifier,
) {
    LiquidTabs(values, selected, label, onSelect, modifier, TabStyle.Channel)
}

@Composable
internal fun <T> LiquidTabs(
    values: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit,
    modifier: Modifier, style: TabStyle, icon: ((T, Boolean) -> Glyph)? = null,
) {
    val index = values.indexOf(selected)
    if (index < 0) return
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val resumed by lifecycle.currentStateAsState()
    val window = LocalWindowInfo.current
    val enabled = !LocalGlassInputBlocked.current && window.isWindowFocused && resumed == Lifecycle.State.RESUMED
    val motion = remember(values, rtl, enabled, LocalConfiguration.current.orientation) { TabMotion(index) }
    val lift = key(motion) { rememberTabLift(motion, index) }
    val optics = remember(motion, lift) { TabOptics(values.size, rtl, motion, lift) }
    val haptics = LocalHapticFeedback.current
    val commit by rememberUpdatedState { choice: Int ->
        if (enabled && window.isWindowFocused && lifecycle.currentState == Lifecycle.State.RESUMED && index != choice) {
            onSelect(values[choice])
        }
    }

    // Only the real track handles touch. Its selectable children retain native key and accessibility actions.
    Box(modifier.fillMaxWidth().height(style.height)
        .selectableGroup().pointerInput(motion, index, enabled, lifecycle, style) {
            if (!enabled) {
                awaitEachGesture { awaitFirstDown(pass = PointerEventPass.Initial).consume() }
            } else detectTabSelection(motion, index, values.size, rtl, lifecycle,
                tick = { haptics.performHapticFeedback(HapticFeedbackType.SegmentTick) },
                choose = { commit(it) })
        }, contentAlignment = Alignment.CenterStart) {
        TabLens(optics, style)
        Row(Modifier.fillMaxSize()) {
            values.forEachIndexed { slot, value ->
                val active = slot == index
                Box(Modifier.weight(1f).fillMaxHeight()
                    .selectable(active, enabled = enabled, role = Role.Tab) { commit(slot) },
                    contentAlignment = Alignment.Center) {
                    TabLabel(style, label(value), icon?.invoke(value, active), slot, optics)
                }
            }
        }
    }
}

@Composable
private fun TabLabel(
    style: TabStyle, label: String, glyph: Glyph?, index: Int, optics: TabOptics,
) {
    val colors = jhsPalette
    val resting = colors.dockInk(false)
    val active = colors.dockInk(true)
    val ink = ColorProducer { lerp(resting, active, optics.motion.weight(index)) }
    val font = when (style) {
        TabStyle.Dock -> 11.sp
        TabStyle.Channel -> 14.sp
        TabStyle.Segment -> 13.sp
    }
    val protection = if (style == TabStyle.Dock) Modifier.dockLabelProtection() else Modifier
    Column(Modifier.padding(horizontal = 4.dp, vertical = 5.dp).graphicsLayer {
        val zoom = optics.labelScale(index, size, this)
        scaleX = zoom
        scaleY = zoom
        translationY = -1.dp.toPx() * optics.pressure * optics.motion.weight(index)
    }.then(protection),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        if (glyph != null) {
            // Give the measured line priority at large type. Draw the vector into
            // the same layer as the text so a tint change cannot drop a child layer.
            val vector = painterResource(glyph.drawable)
            Canvas(Modifier.weight(1f, fill = false).sizeIn(maxWidth = 24.dp, maxHeight = 24.dp).aspectRatio(1f)) {
                with(vector) { draw(size, colorFilter = ColorFilter.tint(ink())) }
            }
        }
        BasicText(label, style = TextStyle(fontSize = font, lineHeight = 1.2.em,
            fontWeight = FontWeight.SemiBold),
            color = ink, autoSize = TextAutoSize.StepBased(9.sp, font),
            maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis)
    }
}

private suspend fun PointerInputScope.detectTabSelection(
    motion: TabMotion, selected: Int, count: Int, rtl: Boolean, lifecycle: Lifecycle,
    tick: () -> Unit, choose: (Int) -> Unit,
) {
    awaitEachGesture {
        val down = awaitFirstDown(pass = PointerEventPass.Initial)
        down.consume() // do not let a cancelled drag turn into an independent child click
        if (currentEvent.multiplePointers() || lifecycle.currentState != Lifecycle.State.RESUMED) return@awaitEachGesture
        val bounds = size
        val gesture = TabDrag.begin(down.position.x, down.position.y, bounds.width, bounds.height,
            count, rtl, viewConfiguration.touchSlop, capsule = true) ?: return@awaitEachGesture
        val tracker = VelocityTracker()
        tracker.addPointerInputChange(down)
        motion.touch = down.position
        motion.target = TabTarget.Press(gesture.pressed)
        var releaseVelocity = 0f
        // Pause and resume can arrive before the next composition.
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) motion.release()
        }
        lifecycle.addObserver(observer)
        try {
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                if (event.multiplePointers()) {
                    event.changes.forEach { if (it.changedToDown()) it.consume() }
                    break
                }
                val change = event.changes.single()
                if (motion.target is TabTarget.Release || size != bounds || change.id != down.id || change.isConsumed ||
                    event.motionEvent?.actionMasked == MotionEvent.ACTION_CANCEL) break
                val previous = gesture.detent
                if (!gesture.move(change.position.x, change.position.y)) break
                tracker.addPointerInputChange(change)
                motion.touch = change.position
                if (gesture.dragging) {
                    motion.target = TabTarget.Drag
                    motion.position = gesture.position
                    // A quick move followed by a stationary hold is a drop, not a flick.
                    val paused = !change.pressed && change.uptimeMillis - motion.lastMove > 80L
                    motion.velocity = if (paused) 0f else gesture.velocity(tracker.calculateVelocity().x)
                    motion.lastMove = change.uptimeMillis
                    if (gesture.detent != previous && change.pressed) tick()
                }
                if (change.changedToUp()) {
                    change.consume()
                    if (gesture.dragging) releaseVelocity = motion.velocity
                    gesture.finish(selected, releaseVelocity)?.let(choose)
                    break
                }
                if (gesture.dragging) change.consume()
                else if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed }) break
            }
        } finally {
            lifecycle.removeObserver(observer)
            motion.release(releaseVelocity)
        }
    }
}

private fun PointerEvent.multiplePointers() = changes.size != 1 || (motionEvent?.pointerCount ?: 1) > 1
