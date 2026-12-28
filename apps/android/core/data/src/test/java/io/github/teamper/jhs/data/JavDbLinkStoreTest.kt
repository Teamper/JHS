package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class JavDbLinkStoreTest {
    @get:Rule val files = TemporaryFolder()
    private val work = Work("abc", Source.JAVDB, "ABC-123", "样本", "https://javdb.com/v/abc", flags = 5)

    @Test fun perAccountOptInNoRatingNoImplicitDispatchOrReplay() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("links.preferences_pb") }
        val sent = mutableListOf<Int?>()
        val links = JavDbLinkStore(db) { _, _, score, allowed ->
            if (!allowed("id:a")) throw CatalogAccessRequired("javdb")
            sent += score
            true
        }
        links.bind("id:a")
        assertNull(links.stage(work, Status.WATCHED, true, "a"))
        links.enable("id:a", Status.WATCHED, true)
        assertNull(links.stage(work, Status.WATCHED, true, "b"))
        assertEquals(LinkProblem.RATING, links.hints(work).first().single().problem)
        val rated = work.copy(personalRating = 3)
        val restored = JavDbLinkStore(db) { _, _, _, _ -> error("read must never dispatch") }
        assertEquals(LinkProblem.RATING, restored.hints(rated).first().single().problem)
        links.retry(work, Status.WATCHED)
        assertTrue(sent.isEmpty())
        links.retry(rated, Status.WATCHED)
        assertEquals(listOf(3), sent)
        assertTrue(links.hints(work).first().isEmpty())
        assertFalse(db.data.first().asMap().toString().contains("id:a"))
        val ticket = requireNotNull(links.stage(rated, Status.WATCHED, true, "c"))
        links.bind("id:b")
        assertFalse(links.options.first().watched)
        links.deliver(ticket, rated)
        links.bind("id:a")
        assertTrue(links.options.first().watched)
        links.deliver(ticket, null)
        assertTrue(links.hints(work).first().isEmpty())
        assertEquals(listOf(3), sent)
    }

    @Test fun undoRetiresOnlyTheOriginalUnratedIntentAcrossRestarts() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("links.preferences_pb") }
        fun open() = JavDbLinkStore(db) { _, _, _, _ -> error("undo must never dispatch") }
        val links = open()
        links.bind("id:a")
        links.enable("id:a", Status.WATCHED, true)
        links.stage(work, Status.WATCHED, true, "a")
        links.stage(work, Status.WATCHED, true, "b")
        links.discard("a")
        assertEquals(LinkProblem.RATING, open().hints(work).first().single().problem)
        links.discard("b")
        assertTrue(open().hints(work.copy(personalRating = 2)).first().isEmpty())
        assertTrue(open().options.first().watched)
    }

    @Test fun undoDisabledAndExpiredAccountsCannotWrite() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("links.preferences_pb") }
        var calls = 0
        val links = JavDbLinkStore(db) { _, _, _, allowed ->
            calls++
            if (!allowed("id:b")) throw CatalogAccessRequired("javdb")
            true
        }
        links.bind("id:a")
        links.enable("id:a", Status.FAVORITE, true)
        fun hints() = links.hints(work)
        val first = requireNotNull(links.stage(work, Status.FAVORITE, true, "1"))
        links.deliver(first, null)
        val second = requireNotNull(links.stage(work, Status.FAVORITE, true, "2"))
        links.stage(work, Status.FAVORITE, false, "3")
        links.deliver(second, work)
        assertEquals(0, calls)
        val last = requireNotNull(links.stage(work, Status.FAVORITE, true, "4"))
        links.deliver(last, work)
        assertEquals(LinkProblem.LOGIN, hints().first().single().problem)
        links.enable("id:a", Status.FAVORITE, false)
        assertTrue(hints().first().isEmpty())
        links.retry(work, Status.FAVORITE)
        assertEquals(1, calls)
    }
}
