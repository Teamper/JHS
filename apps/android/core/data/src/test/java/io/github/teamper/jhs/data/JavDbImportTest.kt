package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class JavDbImportTest {
    private val movie = Work("sample", Source.FC2, "FC2-1234567", "样本", "https://javdb.com/v/sample")
    private val list = JavDbCollection("a_b", "同名清单", false, false)

    @Test fun importedAliasContinuesToUseTheExistingLocalKeyForEdits() = runBlocking {
        val online = movie.copy(number = "FC2-PPV-1234567")
        val saved = movie.copy(flags = Status.WATCHED.bit, note = "本地备注", personalRating = 3)
        val result = observeLocalOverlay(listOf(online), flowOf(mapOf(requireNotNull(saved.number) to saved)), flowOf(null)).first()
        assertEquals(saved, result.single())
    }

    @Test fun repeatedPagesAndCrossShelfMembershipMergeWithoutMixingAccountsOrSameNameLists() {
        fun read(identity: String) = JavDbImportBuffer(identity).apply {
            add(JavDbImportPage(JavDbShelf.WANT, 1, works = listOf(movie, movie), skipped = 1))
            add(JavDbImportPage(JavDbShelf.WATCHED, 1, works = listOf(movie.copy(number = "FC2-PPV-1234567"))))
            add(JavDbImportPage(JavDbShelf.LIST, 1, list, listOf(movie)))
            add(JavDbImportPage(JavDbShelf.LIST, 1, list.copy(id = "a-b"), listOf(movie)))
            add(JavDbImportPage(JavDbShelf.LIST, 1, list.copy(id = "empty")))
        }
        val a = read("id:one")
        val b = read("id:two")
        assertEquals(3, a.collections.size)
        assertEquals(2, a.works.values.single().collections.size)
        assertTrue(a.collections.keys.all(::validCollectionId))
        assertEquals(5, a.works.values.single().flags)
        assertEquals(1, a.skipped)
        assertEquals(1, a.progress.works)
        assertEquals(5, a.progress.totalPages)
        assertTrue(a.collections.keys.intersect(b.collections.keys).isEmpty())
        assertEquals(read("id:one").works, a.works)
    }

    @Test fun oneSourceIdCannotIdentifyTwoDifferentWorks() {
        val buffer = JavDbImportBuffer("id:one")
        buffer.add(JavDbImportPage(JavDbShelf.WANT, 1, works = listOf(movie)))
        assertThrows(IllegalArgumentException::class.java) {
            buffer.add(JavDbImportPage(JavDbShelf.WATCHED, 1, works = listOf(movie.copy(number = "ABC-999"))))
        }
    }
}
