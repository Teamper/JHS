package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LibraryContractTest {
    private val entry = buildJsonObject { put("carNum", "ABC-2"); put("title", "样本") }

    @Test fun ratingOnlyParticipatesInSearchSortingAndLimitButNeverMatchesStatusOrCollection() {
        val rows = listOf(workRow(entry, 3, 1))
        val ratings = listOf(RatingRow("ABC-10", 5, "2026-11-21T00:00:00Z"), RatingRow("JAVDB-A_B", 4, "2026-11-22T00:00:00Z"))
        val newest = mergeLibraryRows(rows, ratings, LibraryQuery(rated = true, limit = 1)).single()
        assertEquals("JAVDB-A_B", newest.number)
        assertEquals(4, newest.rating)
        assertEquals(listOf("ABC-2", "ABC-10", "JAVDB-A_B"),
            mergeLibraryRows(rows, ratings, LibraryQuery(sort = LibrarySort.NUMBER)).map { it.number })
        assertEquals("ABC-10", mergeLibraryRows(emptyList(), ratings, LibraryQuery(text = "abc-1")).single().number)
        for (query in listOf(LibraryQuery(unrated = true), LibraryQuery(flags = 1), LibraryQuery(collection = "test"))) {
            assertTrue(mergeLibraryRows(emptyList(), ratings, query).isEmpty())
        }
    }

    @Test fun ratingOnlyMergeRespectsLargeOffsetsPrioritiesAndExactIdentity() {
        val rows = (1..1025).map { index ->
            workRow(buildJsonObject { put("carNum", "ABC-" + index) }, null, index.toLong())
        }
        val ratings = listOf(RatingRow("ABC-1026", 3, "2026-12-01T00:00:00Z"))
        val query = LibraryQuery(sort = LibrarySort.NUMBER, offset = 1020, limit = 60)
        assertEquals((1021..1026).map { "ABC-" + it }, mergeLibraryRows(rows, ratings, query).map { it.number })
        val priority = query.copy(offset = 0, limit = 1, priorityNumber = "ABC-1026")
        assertEquals("ABC-1026", mergeLibraryRows(rows, ratings, priority).single().number)
        assertTrue(mergeLibraryRows(emptyList(), ratings, priority.copy(priorityNumber = "ABC-102", exactNumber = true)).isEmpty())
    }

    @Test fun exactFc2SearchRecognizesLegacyNumbersWithoutRewritingTheirIdentity() {
        val number = "FC2-PPV-1234567"
        val query = LibraryQuery(text = number, priorityNumber = number, exactNumber = true)
        val ratings = listOf("FC2-1234567", "FC2-12345678").map { RatingRow(it, 4, "2026-11-21T00:00:00Z") }
        assertEquals("FC2-1234567", mergeLibraryRows(emptyList(), ratings, query).single().number)
    }

    @Test fun undoRevertsOnlyTouchedFlagsIncludingTheInitialCreation() {
        val favorite = writeFlags(entry, Status.FAVORITE.bit)
        val current = writeFlags(JsonObject(entry + ("remark" to JsonPrimitive("保留"))), Status.FAVORITE.bit or Status.WATCHED.bit)
        for (before in listOf(null, entry)) {
            val result = requireNotNull(undoWork(before, favorite, current))
            assertEquals(Status.WATCHED.bit, recordFlags(result))
            assertEquals("hasWatch", result.string("status"))
            assertEquals("保留", result.string("remark"))
            assertThrows(IllegalStateException::class.java) { undoWork(before, favorite, writeFlags(current, 0)) }
        }
        assertNull(undoWork(null, favorite, favorite))
        assertThrows(IllegalStateException::class.java) { undoWork(entry, null, current) }
    }

    @Test fun differentCollectionsAndRatingOrDecisionDomainsDoNotClobberOneAnother() {
        fun members(vararg keys: String) = JsonObject(entry + ("collectionMembership" to buildJsonObject { keys.forEach { put(it, true) } }))
        val restored = requireNotNull(undoWork(entry, members("first"), members("first", "next")))
        assertEquals(setOf("next"), savedWork(restored).collections)
        assertThrows(IllegalStateException::class.java) { undoWork(entry, members("first"), members("next")) }
        val domain = mutableMapOf<String, JsonElement>("ABC-2" to JsonPrimitive(5))
        val change = buildJsonObject { put("ratingBefore", 2); put("ratingAfter", 4) }
        undoDomain(change, "decision", domain, "ABC-2")
        assertEquals(JsonPrimitive(5), domain["ABC-2"])
        assertThrows(IllegalStateException::class.java) { undoDomain(change, "rating", domain, "ABC-2") }
        domain["ABC-2"] = JsonPrimitive(4)
        undoDomain(change, "rating", domain, "ABC-2")
        assertEquals(JsonPrimitive(2), domain["ABC-2"])
    }
}
