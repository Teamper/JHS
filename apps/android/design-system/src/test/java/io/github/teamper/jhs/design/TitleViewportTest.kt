package io.github.teamper.jhs.design

import org.junit.Assert.*
import org.junit.Test

class TitleViewportTest {
    @Test fun gridsIgnorePrefetchAndCoveredRowsButAllowCardsTallerThanTheViewport() {
        assertFalse(cardInViewport(-120, 120, 0, 340))
        assertFalse(cardInViewport(-100, 120, 0, 340))
        assertTrue(cardInViewport(-96, 120, 0, 340))
        assertTrue(cardInViewport(315, 120, 0, 340))
        assertFalse(cardInViewport(325, 120, 0, 340))
        assertFalse(cardInViewport(360, 120, 0, 340))
        assertFalse(cardInViewport(0, 0, 0, 340))
        assertTrue(cardInViewport(0, 500, 0, 90))
    }
}
