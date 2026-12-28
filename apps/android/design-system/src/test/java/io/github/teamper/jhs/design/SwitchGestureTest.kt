package io.github.teamper.jhs.design

import org.junit.Assert.*
import org.junit.Test

class SwitchGestureTest {
    private fun gesture(checked: Boolean = false, rtl: Boolean = false, track: Boolean = true,
                        initial: Float = if (checked) 1f else 0f) =
        SwitchGesture(checked, initial, travel = 20f, rtl, track, slop = 8f)

    @Test fun tapAndSmallJitterWorkOverBothLabelAndTrack() {
        for (checked in listOf(false, true)) for (track in listOf(false, true)) {
            val g = gesture(checked, track = track)
            g.move(2f, -3f)
            assertEquals(SwitchGesture.Phase.PRESS, g.phase)
            assertEquals(!checked, g.release())
            assertNull(g.release())
        }
    }

    @Test fun smallHorizontalMotionPreviewsWithoutLockingOutScroll() {
        val g = gesture()
        g.move(4f, 0f)
        assertEquals(SwitchGesture.Phase.PRESS, g.phase)
        assertTrue(g.progress > 0f && g.progress < .2f)
        g.move(4f, 14f)
        assertEquals(SwitchGesture.Phase.ENDED, g.phase)
        assertNull(g.release())
    }

    @Test fun horizontalLabelSwipeAndVerticalOrDiagonalScrollNeverBecomeTapsOrDrags() {
        for (g in listOf(gesture(track = false).apply { move(12f, 0f) },
            gesture().apply { move(8f, -9f) }, gesture().apply { move(13f, 13f) })) {
            g.move(20f, 0f)
            assertEquals(SwitchGesture.Phase.ENDED, g.phase)
            assertEquals(0f, g.progress, 0f)
            assertNull(g.release())
        }
    }

    @Test fun followsTheFingerReversiblyAndCommitsOnlyAChangedSideOnce() {
        for (checked in listOf(false, true)) for (rtl in listOf(false, true)) {
            val direction = if (checked == rtl) 1f else -1f
            val g = gesture(checked, rtl)
            g.move(direction * 16f, 1f)
            assertEquals(SwitchGesture.Phase.DRAG, g.phase)
            assertEquals(if (checked) .2f else .8f, g.progress, .0001f)
            g.move(direction * 4f, -2f)
            assertEquals(if (checked) .8f else .2f, g.progress, .0001f)
            assertNull(g.release())

            val other = gesture(checked, rtl)
            other.move(direction * 16f, -1f)
            assertEquals(!checked, other.release())
            assertNull(other.release())
        }
    }

    @Test fun aReleaseExactlyAtMidpointPreservesEitherInitialValue() {
        for (checked in listOf(false, true)) {
            val g = gesture(checked)
            g.move(if (checked) -10f else 10f, 0f)
            assertEquals(.5f, g.progress, 0f)
            assertNull(g.release())
        }
    }

    @Test fun pullingBeyondEitherEndIsBoundedAndGrabbingDuringSettlementDoesNotJump() {
        val g = gesture(initial = .3f)
        g.move(10f, 0f)
        assertEquals(.8f, g.progress, .0001f)
        g.move(10000f, 0f)
        assertTrue(g.progress > 1f && g.progress <= 1.08f)
        g.move(-10000f, 0f)
        assertTrue(g.progress < 0f && g.progress >= -.08f)
        g.move(0f, 0f)
        assertEquals(.3f, g.progress, .0001f)
        assertNull(g.release())
    }
}
