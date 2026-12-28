package io.github.teamper.jhs.design

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Test

class CatalogPresentationTest {
    @Test fun captionsKeepDateAndSiteScoreIndependent() {
        assertEquals("2026-10-05  ·  ★ 4.25", workMetadata("2026-10-05", 4.25))
        assertEquals("★ 4.5", workMetadata("", 4.5))
        assertEquals("★ 5.0", workMetadata(null, 5.0))
        for (invalid in listOf(null, -1.0, 0.0, 5.01, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals("2024-01-01", workMetadata(" 2024-01-01 ", invalid))
            assertEquals("", workMetadata("  ", invalid))
        }
    }

    @Test fun compactTypeScaleKeepsTheThreeCaptionLevelsDistinct() {
        assertEquals(24.sp, jhsTypography.headlineSmall.fontSize)
        assertEquals(FontWeight.Bold, jhsTypography.headlineSmall.fontWeight)
        assertEquals(15.sp, jhsTypography.titleMedium.fontSize)
        assertEquals(FontWeight.SemiBold, jhsTypography.titleMedium.fontWeight)
        assertEquals(13.sp, jhsTypography.titleSmall.fontSize)
        assertEquals(18.sp, jhsTypography.titleSmall.lineHeight)
        assertEquals(FontWeight.Medium, jhsTypography.titleSmall.fontWeight)
        assertEquals(11.5.sp, workNumberStyle.fontSize)
        assertEquals(FontFamily.Monospace, workNumberStyle.fontFamily)
        assertEquals(FontWeight.SemiBold, workNumberStyle.fontWeight)
        assertEquals(11.sp, jhsTypography.labelSmall.fontSize)
        assertEquals(FontWeight.Normal, jhsTypography.labelSmall.fontWeight)
    }
}
