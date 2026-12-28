package io.github.teamper.jhs.design

import kotlin.math.abs
import kotlin.math.roundToInt

/** A single pointer's travel in logical tab widths. Only finish() can produce a selection. */
internal class TabDrag private constructor(
    private val downX: Float,
    private val downY: Float,
    private val width: Float,
    private val height: Float,
    private val count: Int,
    rtl: Boolean,
    private val slop: Float,
) {
    private val stride = width / count
    private val direction = if (rtl) -1f else 1f
    private val start = (downX / stride).toInt().coerceIn(0, count - 1)
    val pressed = if (rtl) count - 1 - start else start
    private val grab = downX / stride - start - .5f
    private var ended = false
    var dragging = false
        private set
    var position = pressed.toFloat()
        private set
    var detent = pressed
        private set

    fun velocity(pixelsPerSecond: Float) = direction * pixelsPerSecond / stride

    fun move(x: Float, y: Float): Boolean {
        if (ended) return false
        val dx = x - downX
        val dy = abs(y - downY)
        if (!x.isFinite() || !y.isFinite() || y < 0f || y >= height ||
            (!dragging && dy > slop && dy >= abs(dx)) || dy > height * .65f) {
            ended = true
            return false
        }
        if (!dragging && abs(dx) <= slop) {
            if (x !in 0f..<width) ended = true
            return !ended
        }
        dragging = true

        // Preserve the grab point initially, then centre the lens under the finger.
        val travel = dx / stride
        val raw = pressed + direction * (travel + grab * (abs(travel) * 1.25f).coerceAtMost(1f))
        val bound = raw.coerceIn(0f, count - 1f)
        val excess = raw - bound
        position = bound + excess / (3f + 14f * abs(excess))
        if (abs(position - detent) > .57f) detent = nearest(position)
        return true
    }

    fun finish(selected: Int, velocity: Float): Int? {
        if (ended) return null
        ended = true
        // A flick can tip a close decision, never skip a centred tab or undo a reversal.
        val lead = if (abs(velocity) > 2.5f && (position - pressed) * velocity > 0f)
            (velocity * .052f).coerceIn(-.29f, .29f) else 0f
        val index = if (dragging) nearest(position + lead) else pressed
        return index.takeUnless { it == selected }
    }

    private fun nearest(value: Float) = value.roundToInt().coerceIn(0, count - 1)

    companion object {
        fun begin(
            x: Float, y: Float, width: Int, height: Int, count: Int, rtl: Boolean, slop: Float, capsule: Boolean = false,
        ): TabDrag? {
            if (count < 2 || x !in 0f..<width.toFloat() || y !in 0f..<height.toFloat()) return null
            if (capsule) {
                val radius = minOf(width, height) / 2f
                val dx = x - x.coerceIn(radius, width - radius)
                val dy = y - y.coerceIn(radius, height - radius)
                if (dx * dx + dy * dy > radius * radius) return null
            }
            return TabDrag(x, y, width.toFloat(), height.toFloat(), count, rtl, slop)
        }
    }
}
