package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class DetailActionTest {
    @Test fun previewUsesOriginalFirstAndFallsBackOnMissingOrFailedLookup() = runBlocking {
        assertEquals(PreviewSource("site", true), resolvePreview({ "site" }, { error("unexpected fallback") }))
        assertEquals(PreviewSource("dmm", false), resolvePreview({ null }, { "dmm" }))
        assertEquals(PreviewSource("dmm", false), resolvePreview({ error("unavailable") }, { "dmm" }))
        assertEquals(PreviewSource(null, false), resolvePreview({ null }, { null }))
    }

    @Test fun aRetiredPreviewNeverStartsItsFallback() {
        assertThrows(CancellationException::class.java) {
            runBlocking { resolvePreview({ throw CancellationException() }, { error("unexpected fallback") }) }
        }
    }

    @Test fun directSubmissionRequiresNativeValidMagnetWithExactNumber() {
        val item = Magnet("magnet:?xt=urn:btih:" + "a".repeat(40), "ABC-123 1080P")
        val work = Work("sample", Source.JAVDB, "ABC-123", "样本", magnets = listOf(item))
        assertEquals(item, directMagnet(work, work.magnets))
        assertEquals(item, directMagnet(work, listOf(item, item)))
        assertNull(directMagnet(work.copy(eligible = false), listOf(item)))
        assertNull(directMagnet(work.copy(magnets = emptyList()), listOf(item)))
        assertNull(directMagnet(work, listOf(item.copy(title = "ABC-1234"))))
        val invalid = item.copy(uri = "invalid")
        assertNull(directMagnet(work.copy(magnets = listOf(invalid)), listOf(invalid)))
    }

    @Test fun normalizeHashAndOrderByResolutionThenSubtitlesAndActivity() {
        fun item(hash: String, title: String, seeders: Int, subtitles: Boolean = false) =
            Magnet("magnet:?xt=urn:btih:" + hash.repeat(40), title, "1.2 GiB", subtitles, seeders)
        val native = item("0", "ABC-123 1080p", 2)
        val same = native.copy(uri = "magnet:?dn=test&xt=urn%3Abtih%3A" + "A".repeat(32), subtitle = true, seeders = 9)
        val ranked = mergeMagnets(listOf(native, item("1", "ABC-123 1080p", 120), item("2", "ABC-123 4k", 0)),
            listOf(same, item("3", "ABC-123 1080p", 4, true), item("4", "4k.com ABC-123 720p", 33), Magnet("bad", "")))
        assertEquals(listOf('2', '0', '3', '1', '4'), ranked.map { it.uri.last() })
        assertEquals(native.uri, ranked[1].uri)
        assertTrue(ranked[1].subtitle)
        assertEquals(9, ranked[1].seeders)
    }

    @Test fun sheetRowsCoverEveryPixelAndKeepDecodedBuffersBounded() {
        val sheet = SheetImage(java.io.File("unused"), 16384, 131071)
        assertEquals(0, sheet.rows.first().first)
        assertEquals(sheet.height - 1, sheet.rows.last().last)
        assertTrue(sheet.rows.zipWithNext().all { (left, right) -> left.last + 1 == right.first })
        assertTrue(sheet.rows.all { it.last - it.first < 1536 })
        assertEquals(8, sheet.sample(4096))
        assertThrows(IllegalArgumentException::class.java) { SheetImage(sheet.file, 8, Int.MAX_VALUE) }
    }
}
