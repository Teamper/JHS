package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.CloudTask
import io.github.teamper.jhs.model.DownloadState
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test

class DownloadDecisionTest {
    private val number = "ABC-123"
    private val hash = "0".repeat(40)
    private val uri = "magnet:?xt=urn:btih:$hash"
    private val row = DownloadReceipt("key", number, "one115", hash, DownloadState.SUBMITTED, 1, "first")

    @Test fun sameHashIsViewOnlyForEveryStateRegardlessOfTitleNumberAndAccount() {
        val alias = "magnet:?dn=alias&xt=urn%3Abtih%3A" + "A".repeat(32)
        for (state in DownloadState.entries) {
            val one = row.copy(state = state)
            val another = one.copy(key = "other-account", attemptId = "another")
            val otherSite = row.copy(site = "pan123", key = "123")
            val plan = listOf(one, another, otherSite).downloadPlan("XYZ-456", "one115", alias)!!
            assertEquals(listOf(one, another), plan.existing)
            assertEquals(listOf(otherSite), plan.conflicts)
            assertFalse(plan.accepts(null))
            assertFalse(plan.accepts(plan))
        }
    }

    @Test fun consentIsBoundToTheChoiceAndAllRelatedAttemptsButNotUnrelatedChanges() {
        val other = row.copy(hash = "1".repeat(40), key = "other")
        val unrelated = row.copy(number = "ZZZ-222", hash = "3".repeat(40))
        assertTrue(listOf(unrelated).downloadPlan(number, "one115", uri)!!.accepts(null))
        val plan = listOf(row, other).downloadPlan("abc123", "pan123", uri)!!
        assertFalse(plan.accepts(null))
        assertTrue(plan.accepts(plan))
        assertTrue(listOf(unrelated, other, row).downloadPlan(number, "pan123", uri)!!.accepts(plan))
        assertTrue(plan.warning!!.contains("另一云盘"))
        assertFalse(listOf(row).downloadPlan(number, "pan123", uri)!!.accepts(plan))
        assertFalse(listOf(row, other.copy(attemptId = "replacement")).downloadPlan(number, "pan123", uri)!!.accepts(plan))
        assertFalse(listOf(row, other).downloadPlan(number, "pan123", uri.replace('0', 'c'))!!.accepts(plan))
        assertFalse(listOf(row, other).downloadPlan(number, "one115", uri)!!.accepts(plan))
        assertNull(listOf(row).downloadPlan(number, "unknown", uri))
        assertNull(listOf(row).downloadPlan(number, "one115", "magnet:?xt=private"))
    }

    @Test fun ed2kIdentityIncludesByteCountAndExistingJobsCannotBeReplaced() {
        val file = row.copy(resourceType = "ed2k", hash = "1".repeat(32), fileSize = 120)
        val link = "ed2k://|file|sample.mkv|120|" + file.hash + "|/"
        assertEquals(file, listOf(file).downloadPlan(number, "one115", link)!!.existing.single())
        val other = listOf(file).downloadPlan(number, "one115", link.replace("|120|", "|130|"))!!
        assertEquals(file, other.conflicts.single())
        assertFalse(other.accepts(null))
        assertNull(listOf(file).downloadPlan(number, "pan123", link))
    }

    @Test fun aliasesOfTheSameFc2NumberAlsoRequireConsentForAChangedResource() {
        val existing = row.copy(number = "FC2-PPV-1234567", hash = "1".repeat(40))
        val plan = listOf(existing).downloadPlan("FC2-1234567", "one115", uri)!!
        assertEquals(listOf(existing), plan.conflicts)
        assertFalse(plan.accepts(null))
        // ED2K resolves the user's code to the unique library entry before the final locked check.
        val link = "ed2k://|file|clip.mkv|100|" + "d".repeat(32) + "|/"
        val typed = listOf(existing).downloadPlan("FC2-1234567", "one115", link)!!
        val saved = listOf(existing).downloadPlan("FC2-PPV-1234567", "one115", link)!!
        assertTrue(saved.accepts(typed))
        assertFalse(saved.accepts(plan))
        assertFalse(listOf(existing).downloadPlan("FC2-12345678", "one115", link)!!.accepts(typed))
        assertFalse(listOf(existing.copy(attemptId = "new")).downloadPlan("FC2-PPV-1234567", "one115", link)!!.accepts(typed))
    }

    @Test fun targetsRejectReplacementAttemptsAndNeverGuessByNumberOrTime() {
        val updated = row.copy(state = DownloadState.COMPLETED)
        val replacement = row.copy(attemptId = "next")
        assertEquals(updated, row.target.resolve(listOf(updated, row.copy(key = "elsewhere"))))
        assertNull(row.target.resolve(listOf(replacement, row.copy(key = "elsewhere"))))
        assertNull(row.target.resolve(listOf(row, row)))
        val legacy = row.copy(attemptId = null)
        assertEquals(legacy, legacy.target.resolve(listOf(legacy)))
        assertNull(legacy.target.resolve(listOf(row)))
        assertNull(legacy.target.resolve(listOf(legacy.copy(submittedAt = 2))))
    }

    private val remote = CloudTask("job", "private response", "完成", "resource", DownloadState.COMPLETED)

    @Test fun truncatedShiftingAndEmptyIntermediatePagesNeverAuthorizeMatchingOrRetry() = runBlocking {
        var count = 0
        assertNull(readTaskSnapshot { page ->
            count++
            TaskPage(listOf(remote.copy(id = page.toString())), true, 6)
        })
        assertEquals(5, count)
        assertNull(readTaskSnapshot { page -> TaskPage(listOf(remote), page == 1, if (page == 1) 3 else 2) })
        assertNull(readTaskSnapshot { page -> TaskPage(listOf(remote), page == 1, null, if (page == 1) 3 else 2) })
        assertNull(readTaskSnapshot { TaskPage(emptyList(), true, null) })
        assertNull(readTaskSnapshot { TaskPage(listOf(remote), false, 2) })
        assertEquals(listOf(remote), readTaskSnapshot { TaskPage(listOf(remote), false, 1) })
    }

    @Test fun verificationExplainsAmbiguityAbsenceOrUnknownStateWithoutEchoingTheProvider() {
        val draft = buildJsonObject { put("resolutionId", "resource") }
        val first = row.copy(site = "pan123") to draft
        fun issue(tasks: List<CloudTask>, duplicate: Boolean = false): Verification {
            val reasons = mutableListOf<Verification>()
            val owners = if (duplicate) listOf(first, first.first.copy(key = "another") to draft) else listOf(first)
            assertTrue(uniqueMatches(owners, tasks, setOf(row.key)) { reasons += it }.isEmpty())
            return reasons.single().also { assertFalse(it.message.contains(remote.title)) }
        }
        assertEquals(Verification.NOT_FOUND, issue(emptyList()))
        assertEquals(Verification.UNKNOWN, issue(listOf(remote.copy(progress = DownloadState.PENDING))))
        assertEquals(Verification.AMBIGUOUS, issue(listOf(remote, remote.copy(id = "second"))))
        assertEquals(Verification.AMBIGUOUS, issue(listOf(remote), duplicate = true))
    }
}
