package io.github.teamper.jhs.design

import androidx.compose.ui.graphics.Color
import io.github.teamper.jhs.model.AccentMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkPlaceholderTest {
    @Test fun adjacentSlotsVaryWithoutChangingWhenRevisited() {
        val slots = List(8, ::workPlaceholder)
        for ((index, slot) in slots.withIndex()) {
            assertEquals(slot, workPlaceholder(index))
            assertTrue(slot.number > 0f && slot.metadata > 0f)
            assertTrue(slot.title > maxOf(slot.number, slot.metadata) && slot.title < 1f)
            if (index > 0) assertNotEquals(slots[index - 1].title, slot.title)
            if (index >= 2) assertNotEquals(slots[index - 2].title, slot.title)
        }
    }

    @Test fun coverTonesKeepTheMissingArtworkLabelReadableEvenWithExtremeDynamicAccents() {
        for (dark in listOf(false, true)) for (accent in AccentMode.entries) {
            val colors = palette(dark, accent, if (dark) Color.White else Color.Black)
            val covers = List(8) { workPlaceholder(it).coverColors(colors) }
            for ((left, right) in covers.chunked(2)) assertNotEquals(left, right)
            for (tone in covers.flatten()) {
                assertEquals(1f, tone.alpha)
                assertTrue("dark=$dark accent=$accent tone=$tone", contrast(colors.secondary, tone) >= 4.5)
            }
        }
    }
}
