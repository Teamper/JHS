package io.github.teamper.jhs.design

import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.Density
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TabOpticsTest {
    private val density = Density(2f)

    @Test fun wholeLabelsShareMagnificationAtHalfTravelWithinTheirOwnPadding() {
        val motion = TabMotion(0)
        val optics = TabOptics(2, false, motion, mutableFloatStateOf(1f))
        val label = Size(60f, 78f)
        val large = Size(128f, 100f)
        for (step in 0..4) {
            motion.position = step / 4f
            val first = optics.labelScale(0, label, density)
            val second = optics.labelScale(1, label, density)
            assertEquals(2.175f, first + second, .001f)
            if (step == 2) assertEquals(first, second, .001f)
            for (slot in 0..1) {
                val scale = optics.labelScale(slot, large, density)
                assertTrue(scale >= 1f)
                assertTrue(large.width * scale <= large.width + 12f)
                assertTrue(large.height * scale <= large.height + 14f)
            }
        }
    }

    @Test fun aPressLiftsPastTheShellButKeepsTheMagnifiedSourceInside() {
        for (style in TabStyle.entries) {
            val slot = Size(160f, with(density) { style.height.toPx() })
            val lift = mutableFloatStateOf(0f)
            val motion = TabMotion(0)
            val optics = TabOptics(2, false, motion, lift)
            val rest = optics.frame(slot, density)
            assertEquals(1f, rest.zoom)
            assertTrue(rest.scaleX < 1f && rest.scaleY < 1f)
            lift.floatValue = 1f
            val raised = optics.frame(slot, density)
            assertTrue(raised.center.y < rest.center.y)
            assertTrue(raised.scaleY > 1f && raised.zoom > raised.scaleY)
            motion.velocity = 12f
            val pulled = optics.frame(slot, density)
            assertTrue(pulled.scaleX > raised.scaleX && pulled.scaleY < raised.scaleY)
            assertTrue(pulled.zoom > pulled.scaleX)
        }
    }

    @Test fun mirroredDragAndOverscrollMoveTheLensWithoutSamplingBeyondTheEdge() {
        val slot = Size(140f, 96f)
        val motion = TabMotion(0)
        val lift = mutableFloatStateOf(1f)
        val ltr = TabOptics(4, false, motion, lift)
        val rtl = TabOptics(4, true, motion, lift)
        for (position in listOf(-.07f, 0f, .6f, 1.7f, 3f, 3.07f)) {
            motion.position = position
            motion.velocity = 6f
            val left = ltr.frame(slot, density)
            val right = rtl.frame(slot, density)
            assertEquals(slot.width * 4, left.center.x + right.center.x, .001f)
            assertEquals(slot.width * 4, left.source.x + right.source.x, .001f)
            assertTrue(left.source.x in slot.width * .5f..slot.width * 3.5f)
        }
    }
}
