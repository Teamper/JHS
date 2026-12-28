package io.github.teamper.jhs.design

import kotlin.math.abs

/** One pointer sequence. Distances are measured from down, so reversing a drag is lossless. */
internal class SwitchGesture(
    private val checked: Boolean,
    private val start: Float,
    private val travel: Float,
    private val rtl: Boolean,
    private val onTrack: Boolean,
    private val slop: Float,
) {
    enum class Phase { PRESS, DRAG, ENDED }

    var phase = Phase.PRESS
        private set
    var progress = start
        private set

    fun move(dx: Float, dy: Float) {
        if (phase == Phase.PRESS && maxOf(abs(dx), abs(dy)) > slop) {
            phase = if (onTrack && abs(dx) > abs(dy)) Phase.DRAG else Phase.ENDED
        }
        if (!onTrack || phase == Phase.ENDED) return
        // Ease in under touch slop without claiming the scroll or jumping 8 dp at once.
        val drag = if (phase == Phase.PRESS && slop > 0f) dx * abs(dx) / slop else dx
        val raw = start + (if (rtl) -drag else drag) / travel
        val edge = raw.coerceIn(0f, 1f)
        val excess = raw - edge
        // Asymptotically limit pull past either end to 8% of the thumb travel.
        progress = edge + excess / (1f + abs(excess) / .08f)
    }

    fun release(): Boolean? {
        val target = when (phase) {
            Phase.PRESS -> !checked
            Phase.DRAG -> if (checked) progress >= .5f else progress > .5f
            Phase.ENDED -> return null
        }
        phase = Phase.ENDED
        return target.takeIf { it != checked }
    }
}
