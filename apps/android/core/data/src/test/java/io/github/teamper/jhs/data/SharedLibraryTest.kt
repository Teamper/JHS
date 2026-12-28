package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import java.lang.reflect.Proxy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SharedLibraryTest {
    private val edits = mutableListOf<Pair<List<Work>, WorkEdit>>()
    private val unexpected = Proxy.newProxyInstance(LibraryRepository::class.java.classLoader,
        arrayOf(LibraryRepository::class.java)) { _, method, _ -> error("Unexpected access to $method") } as LibraryRepository
    private val library = object : LibraryRepository by unexpected {
        override suspend fun edit(works: List<Work>, edit: WorkEdit): String {
            edits += works to edit
            return "audit"
        }
    }
    private val existing = Work("abc", Source.FC2, "FC2-1234567", "本地标题", "https://javdb.com/v/abc",
        flags = Status.WATCHED.bit, personalRating = 3, note = "保留", collections = setOf("old"))
    private val item = SharedItem("FC2-PPV-1234567", existing)

    @Test fun singleSelectionUsesLocalEditWithoutQueryingLinkedSessionsAndKeepsTheStoredIdentity() = runTest {
        val result = library.editSharedItems(listOf(item), SharedAction.Mark(Status.FAVORITE))
        assertEquals(SharedResult(0, 1, 0, "audit"), result)
        assertEquals(listOf(existing) to WorkEdit.Flag(Status.FAVORITE, true), edits.single())
        val unchanged = library.editSharedItems(listOf(item), SharedAction.Mark(Status.WATCHED))
        assertEquals(SharedResult(0, 0, 1, null), unchanged)
        assertEquals(1, edits.size)
    }

    @Test fun membershipSkipsExistingMembersAndPromotesRatingOnlyRowsInOneEdit() = runTest {
        val rating = Work("ABC-2", Source.JAVDB, "ABC-2", "ABC-2", ratingOnly = true, personalRating = 4)
        val items = listOf(item, SharedItem("ABC-1"), SharedItem("ABC-2", rating))
        val result = library.editSharedItems(items, SharedAction.Join("old", "原有清单"))
        assertEquals(SharedResult(2, 0, 1, "audit"), result)
        val (works, edit) = edits.single()
        assertEquals(WorkEdit.Membership("old", true), edit)
        assertEquals(listOf(Work("ABC-1", Source.JAVDB, "ABC-1", "ABC-1"), rating), works)
        assertNull(works.first().url)
    }
}
