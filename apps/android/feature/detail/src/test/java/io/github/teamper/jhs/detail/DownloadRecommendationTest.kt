package io.github.teamper.jhs.detail

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.model.*
import org.junit.Assert.*
import org.junit.Test

class DownloadRecommendationTest {
    private fun magnet(hash: Char, title: String, seeds: Int = 0) =
        Magnet("magnet:?xt=urn:btih:" + hash.toString().repeat(40), title, "4.2 GB", seeders = seeds)
    private val plain = magnet('a', "ABC-123 1080p", 100)
    private val winner = magnet('b', "ABC-123-C 1080p", 12)
    private val wrong = magnet('c', "ABC-1234 8K", 500)
    private val external = magnet('d', "ABC-123 8K", 999)
    private val work = Work("movie", Source.JAVDB, "ABC-123", "样本", magnets = listOf(
        plain, wrong, magnet('e', "ABC-123 中文字幕 1080p", 1), winner, magnet('f', "ABC-123 中文字幕 720p", 50)))
    private val rows = mergeMagnets(work.magnets, listOf(external))
    private val receipt = DownloadReceipt("a", "ABC-123", "one115", "b".repeat(40), DownloadState.SUBMITTED, 12)
    private fun decision(cloud: String? = "one115", receipts: List<DownloadReceipt> = emptyList(), files: Boolean = false) =
        DownloadRecommendation(work, rows, cloud, receipts, mapOf("one115" to 9), files)

    @Test fun multipleNativeMatchesRankByQualitySubtitlesAndSeedsWithoutElevatingExternalOrWrongNumbers() {
        val primary = decision().primary as DownloadDecision.Send
        assertEquals(winner.uri, primary.choice.magnet.uri)
        assertEquals("1080p · 中文字幕 · 4.2 GB", primary.choice.magnet.tags())
        assertEquals(9, primary.choice.session)
        assertNull(primary.choice.confirmation)
        assertEquals("一键下载到 123", decision("pan123").label)
        assertTrue(decision().choose("one115", plain) is DownloadDecision.Send)
        for (item in listOf(wrong, external)) assertTrue(decision().choose("pan123", item) is DownloadDecision.Confirm)
    }

    @Test fun noDefaultOrFileSelectionRequiresExplicitChoiceAndReview() {
        for (model in listOf(decision(null), decision("unknown"), decision(files = true))) {
            assertEquals(DownloadDecision.Pick, model.primary)
            assertTrue(model.choose("one115", plain) is DownloadDecision.Confirm)
        }
        val other = decision("pan123", files = true)
        assertTrue(other.primary is DownloadDecision.Send)
        assertTrue(other.choose("one115", plain) is DownloadDecision.Confirm)
    }

    @Test fun anUnverifiedSeedCannotBeSubmittedAsANativeRecommendation() {
        val unavailable = DownloadRecommendation(work, rows, "pan123", emptyList(), emptyMap(), nativeVerified = false)
        assertNull(unavailable.magnet)
        assertEquals(DownloadDecision.Pick, unavailable.primary)
        assertTrue(unavailable.choose("pan123", plain) is DownloadDecision.Confirm)
    }

    @Test fun duplicateOpensPickerAndAnotherCloudOrVersionPinsTheConflict() {
        val model = decision(receipts = listOf(receipt))
        assertEquals(DownloadDecision.Pick, model.primary)
        for (choice in listOf(model.choose("pan123", requireNotNull(model.magnet)), model.choose("one115", plain))) {
            assertEquals(listOf(receipt), (choice as DownloadDecision.Confirm).choice.confirmation?.conflicts)
        }
        assertTrue(decision("pan123", listOf(receipt)).primary is DownloadDecision.Confirm)
    }

    @Test fun aliasesCanMatchButInvalidExternalOrUnverifiedTitlesCannot() {
        val item = plain.copy(title = "fc2-ppv-1234567 4k")
        val fc2 = work.copy(number = "FC2-1234567", magnets = listOf(item))
        assertEquals(item, directMagnet(fc2, listOf(item)))
        assertNull(directMagnet(fc2.copy(number = "FC2-123456"), listOf(item)))
        assertNull(directMagnet(work.copy(magnets = listOf(wrong)), listOf(wrong.copy(title = "ABC-123"))))
        assertNull(directMagnet(work.copy(number = "JAVDB-movie"), rows))
    }
}
