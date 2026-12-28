package io.github.teamper.jhs.design

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SwitchLensTest {
    private fun trace(x: Float, pressure: Float, scale: Float = 1f) = buildList {
        val lens = SwitchLens(Size(48f, 22f) * scale)
        lens.trace(Offset(x, 10.2f) * scale, Offset(18f, 14.44f) * scale, pressure) { add(it / scale) }
    }

    @Test fun pressureCurvesTheFlatSidesWithoutMovingTheDistantCap() {
        val rest = trace(16.5f, 0f)
        val half = trace(16.5f, .5f)
        val down = trace(16.5f, 1f)
        val top = rest.indices.minBy { (rest[it] - Offset(16.5f, 0f)).getDistance() }
        val bottom = rest.indices.minBy { (rest[it] - Offset(16.5f, 22f)).getDistance() }
        assertEquals(0f, rest[top].y, .001f)
        assertEquals(22f, rest[bottom].y, .001f)
        assertTrue(down[top].y > 2f)
        assertTrue(down[bottom].y < 21f)
        assertEquals(down[top].y / 2f, half[top].y, .001f)
        for (i in rest.indices.filter { rest[it].x >= 35f }) assertEquals(rest[i], down[i])
    }

    @Test fun theDistortionMovesWithTheThumbAndIsDensityIndependent() {
        val rest = trace(16.5f, 0f)
        val left = trace(16.5f, 1f)
        val right = trace(31.5f, 1f)
        val dense = trace(31.5f, 1f, 3.5f)
        val first = rest.indices.minBy { rest[it].x }
        val last = rest.indices.maxBy { rest[it].x }
        assertTrue(left[first].x > rest[first].x)
        assertEquals(rest[last], left[last])
        assertTrue(right[last].x < rest[last].x)
        assertEquals(rest[first], right[first])
        for (i in right.indices) {
            assertEquals(right[i].x, dense[i].x, .001f)
            assertEquals(right[i].y, dense[i].y, .001f)
        }
    }
}
