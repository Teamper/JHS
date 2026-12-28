package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.Stills
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DetailPresentationTest {
    @Test fun removesOnlyTheLeadingNumberFromOriginalOrTranslatedTitles() {
        assertEquals("新作 SNOS-535", detailTitle("SNOS-535 新作 SNOS-535", "SNOS-535"))
        assertEquals("原題", detailTitle("  snos 535　原題", "SNOS-535"))
        assertEquals("译文", detailTitle("SnOs535：译文", "SNOS - 535"))
        assertEquals("作品", detailTitle("SNOS－535作品", "snos535"))
        assertEquals("新作", detailTitle("FC2 ppv-1234567 — 新作", "FC2-PPV-1234567"))
        assertEquals("", detailTitle("SNOS-535", "SNOS-535"))
    }

    @Test fun ignoresOtherNumbersLongerCodesAndNonPrefixMentions() {
        val titles = listOf("SNOS-5350 样本", "SNOS535A 样本", "SNOS-534 样本", "标题 SNOS-535", "SNOS", "")
        for (title in titles) assertEquals(title, detailTitle(title, "SNOS-535"))
        for (number in listOf(null, "", " -- ")) assertEquals("作品标题", detailTitle("作品标题", number))
    }

    @Test fun stillsKeepGalleryOrderOnlyForTrustedImagesAndFallbacks() {
        val base = "https://c0.jdbstatic.com/fixtures"
        val first = Stills("$base/1.jpg", "$base/1-small.jpg")
        val second = Stills("$base/2.jpg", "https://untrusted.invalid/2.jpg")
        assertEquals(listOf(first, Stills(second.url)), detailStills(listOf(
            first, Stills("http://c0.jdbstatic.com/no.jpg"), first.copy(thumbnail = null),
            Stills("https://untrusted.invalid/no.jpg", first.thumbnail), second,
        )))
    }

    @Test fun anchorsTrackStillRowsLongImageTilesAndHiddenReviews() {
        val empty = DetailSectionIndex(stillRows = 0, sheetRows = 0, reviews = 0)
        assertEquals(listOf(3, 4, 5, 7), empty.starts)
        val full = DetailSectionIndex(stillRows = 4, sheetRows = 3, reviews = 5)
        assertEquals(listOf(3, 7, 11, 18), full.starts)
        assertEquals(0, full.sectionAt(0))
        assertEquals(0, full.sectionAt(6))
        assertEquals(1, full.sectionAt(10))
        assertEquals(2, full.sectionAt(11))
        assertEquals(2, full.sectionAt(17))
        assertEquals(3, full.sectionAt(22))
        assertEquals(2, full.destination(0))
        assertEquals(7, full.destination(1))
        assertEquals(5, full.stillRow(page = 8, columns = 3))
        assertEquals(11, full.stillRow(page = 8, columns = 1))
    }

    @Test fun returnOnlyScrollsClippedStillsAndAccountsForBothOverlays() {
        assertNull(stillReturnTop(rowTop = 94, rowHeight = 122, top = 94, bottom = 660))
        assertNull(stillReturnTop(rowTop = 100, rowHeight = 560, top = 94, bottom = 660))
        assertEquals(94, stillReturnTop(rowTop = null, rowHeight = 0, top = 94, bottom = 660))
        assertEquals(94, stillReturnTop(rowTop = 83, rowHeight = 122, top = 94, bottom = 660))
        assertEquals(538, stillReturnTop(rowTop = 555, rowHeight = 122, top = 94, bottom = 660))
        assertNull(stillReturnTop(rowTop = -5, rowHeight = 700, top = 94, bottom = 660))
    }

    @Test fun sheetTapsUseLocalCoordinatesIncludingTheLastShortRowAndAccessibilityMidpoint() {
        val image = SheetImage(java.io.File("unused"), 2048, 8200)
        val middle = image.rows[3]
        assertEquals((4608f + 1152f) / 8200, image.fraction(middle, 270f, 360), .00001f)
        val last = image.rows.last()
        assertEquals((7680f + 130f) / 8200, image.fraction(last, 50f, 200), .00001f)
        assertEquals(7940f / 8200, image.fraction(last, 0f, 0), .00001f)
        assertEquals(1f, image.fraction(last, 210f, 200), .00001f)
        assertEquals(0f, image.fraction(image.rows.first(), -2f, 200), .00001f)
    }
}
