package io.github.teamper.jhs.design

import org.junit.Assert.*
import org.junit.Test

class TabDragTest {
    private fun press(x: Float = 50f, y: Float = 24f, rtl: Boolean = false, count: Int = 4) =
        TabDrag.begin(x, y, 100 * count, 48, count, rtl, 8f)

    @Test fun onlyStartsOnTheTrackAndJitterKeepsTheOriginalTap() {
        for (x in listOf(-1f, 400f, Float.NaN)) assertNull(press(x))
        for (y in listOf(-1f, 48f, Float.NaN)) assertNull(press(y = y))
        assertNull(press(count = 1))
        val tap = press(101f)!!
        assertTrue(tap.move(97f, 26f))
        assertFalse(tap.dragging)
        assertEquals(1, tap.finish(0, -40f))
        assertNull(tap.finish(0, 0f))
        assertNull(press()!!.finish(0, 0f))
    }

    @Test fun dockCornersDoNotCaptureGesturesAndOffCentreGrabsRespondContinuously() {
        fun dock(x: Float, y: Float) = TabDrag.begin(x, y, 200, 48, 2, false, 8f, capsule = true)
        assertNull(dock(1f, 1f))
        assertNull(dock(196f, 46f))
        val drag = dock(1f, 24f)!!
        drag.move(16f, 24f)
        assertTrue(drag.position > 0f)
        drag.move(150f, 24f)
        assertEquals(1, drag.finish(0, 0f))
        val slip = dock(199f, 24f)!!
        assertFalse(slip.move(202f, 24f))
        assertNull(slip.finish(0, 0f))
    }

    @Test fun aMultiStopPreviewCanReverseAndOnlyReleasesOnce() {
        val drag = press()!!
        for (x in listOf(150f, 250f, 350f, 150f)) {
            assertTrue(drag.move(x, 24f))
            assertTrue(drag.dragging)
            assertEquals((x / 100).toInt(), drag.detent)
        }
        assertEquals(1, drag.finish(0, -9f))
        assertFalse(drag.move(350f, 24f))
        assertNull(drag.finish(0, 9f))

        val reverse = press(250f)!!
        reverse.move(350f, 24f)
        reverse.move(249f, 24f)
        assertNull(reverse.finish(2, -15f))
    }

    @Test fun motionIsContinuousWithDampedOverscrollAndStableDetents() {
        val drag = press(count = 2)!!
        drag.move(90f, 24f)
        assertEquals(.4f, drag.position, .001f)
        drag.move(102f, 24f)
        assertEquals(0, drag.detent)
        drag.move(110f, 24f)
        assertEquals(1, drag.detent)
        drag.move(98f, 24f)
        assertEquals(1, drag.detent)
        drag.move(270f, 24f)
        assertTrue(drag.position in 1.01f..1.08f)
        drag.move(-400f, 24f)
        assertTrue(drag.position in -.08f..-.01f)
        assertNull(drag.finish(0, -20f))
    }

    @Test fun fastFlickCanTipTheNearestDecisionWithoutSkippingACentre() {
        fun release(x: Float, speed: Float): Int? {
            val drag = press()!!
            drag.move(x, 24f)
            return drag.finish(0, drag.velocity(speed))
        }
        assertNull(release(85f, 140f))
        assertEquals(1, release(85f, 700f))
        assertNull(release(60f, 6000f))
        assertEquals(2, release(250f, 6000f))
        assertEquals(3, release(350f, -6000f))
    }

    @Test fun rtlMirrorsTouchPositionVelocityAndRelease() {
        val rtl = press(350f, rtl = true)!!
        assertEquals(0, rtl.pressed)
        rtl.move(315f, 24f)
        assertEquals(.35f, rtl.position, .001f)
        assertEquals(7f, rtl.velocity(-700f), .001f)
        assertEquals(1, rtl.finish(0, rtl.velocity(-700f)))
        assertEquals(3, press(0f, rtl = true)!!.finish(0, 0f))
    }

    @Test fun verticalIntentAndLeavingTheControlCancelPermanently() {
        val scroll = press(150f)!!
        assertFalse(scroll.move(153f, 34f))
        assertFalse(scroll.move(350f, 24f))
        assertNull(scroll.finish(0, 0f))
        val lost = press()!!
        assertTrue(lost.move(250f, 22f))
        assertFalse(lost.move(250f, -1f))
        assertNull(lost.finish(0, 8f))
    }
}
