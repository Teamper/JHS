package io.github.teamper.jhs.design

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * The source under the thumb is a uniformly filled stadium. Refracting its boundary
 * gives the same silhouette as remapping its pixels, without a texture or a shader.
 * Sample both straight sides too, since a moving lens bends these into curves.
 */
internal class SwitchLens(size: Size) {
    private val boundary = Array(4 * segments) { i ->
        val t = (i % segments).toFloat() / segments
        val radius = size.height / 2f
        val straight = size.width - size.height
        when (i / segments) {
            0 -> Offset(radius + t * straight, 0f)
            2 -> Offset(size.width - radius - t * straight, size.height)
            else -> {
                val angle = PI * (t - .5)
                val cap = Offset((radius * cos(angle)).toFloat(), (radius * sin(angle)).toFloat())
                if (i < 2 * segments) Offset(size.width - radius, radius) + cap
                else Offset(radius, radius) - cap
            }
        }
    }

    fun trace(center: Offset, radii: Offset, pressure: Float, vertex: (Offset) -> Unit) {
        for (source in boundary) {
            val delta = source - center
            val x = delta.x / radii.x
            val y = delta.y / radii.y
            // Inward radial displacement with zero slope where the lens meets the unchanged rail.
            val t = (1f - x * x - y * y).coerceAtLeast(0f)
            val bend = .54f * pressure * t * t * (3f - 2f * t)
            vertex(source - delta * bend)
        }
    }

    private companion object {
        const val segments = 32
    }
}
