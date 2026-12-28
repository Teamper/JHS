package io.github.teamper.jhs.design

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import org.junit.Assert.assertEquals
import org.junit.Test

class CatalogPresentationTest {
    @Test fun javBusCardsCanOnlyFetchTrustedOnlineCovers() {
        val bus = Work("ZEX-421", Source.JAVBUS, "ZEX-421", "")
        for (url in listOf(null, "https://www.javbus.com/a", "http://jdbstatic.com/a",
            "https://jdbstatic.com.evil.test/a", "https://jdbstatic.com:8443/a", "https://x@123av.me/a")) {
            assertEquals(true, bus.copy(cover = url).coverCacheOnly())
        }
        for (host in listOf("jdbstatic.com", "c0.jdbstatic.com", "img.javdb.com", "123av.com", "img.123av.me")) {
            val url = "https://$host/a.jpg"
            assertEquals(false, bus.copy(cover = url).coverCacheOnly())
            assertEquals(false, bus.copy(coverAlternates = listOf(url)).coverCacheOnly())
        }
    }

    @Test fun missingAndNormalizedNumberTitlesNeverRepeatTheIdentifier() {
        val work = Work("one", Source.JAVDB, "ZOZO-193", "")
        for (title in listOf("", "  ", "ZOZO-193", " zozo_193 ", "ＺＯＺＯ－１９３", "ZoZo 193")) {
            assertEquals("", cardTitle(work.copy(title = title)))
        }
        assertEquals("已看", cardTitle(work.copy(flags = Status.WATCHED.bit)))
        assertEquals("仅有个人评分", cardTitle(work.copy(ratingOnly = true)))
        assertEquals("", cardTitle(work.copy(displayNumber = "ZEX-363", title = "zex—363")))
        assertEquals("作品标题", cardTitle(work.copy(title = "作品标题")))
    }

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
