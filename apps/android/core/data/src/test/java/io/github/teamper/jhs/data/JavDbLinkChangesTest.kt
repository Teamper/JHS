package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.ReviewChange
import io.github.teamper.jhs.parsers.JavDbRepository
import io.github.teamper.jhs.parsers.JavDbCollection
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class JavDbLinkChangesTest {
    @get:Rule val files = TemporaryFolder()
    private val item = Work("movie", Source.JAVDB, "ABC-123", "样本", "https://javdb.com/v/movie")

    @Test fun onlyVerifiedExplicitSiteActionsForTheEnabledAccountReachLocalState() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("mirror.preferences_pb") }
        val links = JavDbLinkStore(db) { _, _, _, _, _ -> error("must never echo the site action") }
        var verified = true
        var identity = "id:one"
        val site = object : JavDbRepository {
            override suspend fun review(work: Work, watched: Boolean, score: Int?, authorize: suspend (String) -> Boolean) =
                authorize(identity) && verified
            override suspend fun account() = error("not called")
            override suspend fun collections(work: Work?) = error("not called")
            override suspend fun updateCollection(work: Work, list: JavDbCollection) = error("not called")
        }
        val local = mutableListOf<Pair<Status, Int?>>()
        val linked = LinkedJavDbRepository(site, links) { _, status, score, authorized ->
            check(authorized())
            local += status to score
            true
        }
        links.bind(identity)
        assertTrue(linked.review(item, true, 5))
        assertTrue(local.isEmpty())
        val beforeEnabling = requireNotNull(links.session())
        links.enable(identity, Status.WATCHED, true)
        links.enable(identity, Status.FAVORITE, true)
        assertNull(links.stage(item, Status.FAVORITE, ReviewChange.MARK, "before", beforeEnabling))
        verified = false
        assertFalse(linked.review(item, true, 5))
        verified = true
        assertTrue(linked.review(item, true, 3))
        assertTrue(linked.review(item, false, 3))
        identity = "id:two"
        assertFalse(linked.review(item, true, 4))
        assertEquals(listOf(Status.WATCHED to 3, Status.FAVORITE to null), local)
    }

    @Test fun removeCanRetryAfterRestartWithoutInventingAScoreOrResendingTheOriginalMark() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("changes.preferences_pb") }
        val calls = mutableListOf<Pair<Boolean, ReviewChange>>()
        fun open() = JavDbLinkStore(db) { _, watched, score, change, authorize ->
            check(authorize("id:one"))
            assertNull(score)
            calls += watched to change
            calls.size != 1
        }
        val links = open()
        links.bind("id:one")
        links.enable("id:one", Status.WATCHED, true)
        val remove = requireNotNull(links.stage(item, Status.WATCHED, false, "first"))
        links.deliver(remove, item)
        val restored = open()
        assertEquals(LinkProblem.UNKNOWN, restored.hints(item).first().single().problem)
        assertTrue(restored.hints(item).first().single().removing)
        assertEquals(1, calls.size)
        restored.retry(item, Status.WATCHED)
        assertEquals(listOf(true to ReviewChange.REMOVE, true to ReviewChange.REMOVE), calls)
        assertTrue(restored.hints(item).first().isEmpty())
        links.enable("id:one", Status.FAVORITE, true)
        links.deliver(requireNotNull(links.stage(item, Status.FAVORITE, false, "second")), item)
        assertEquals(false to ReviewChange.REMOVE, calls.last())
    }

    @Test fun scoreAndCancellationArePinnedToTheGestureAccountGenerationAndLatestLocalState() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("score.preferences_pb") }
        var local = item.copy(flags = Status.WATCHED.bit, personalRating = 4)
        var version = 7
        val sent = mutableListOf<Int?>()
        val links = JavDbLinkStore(db, { version }, { local }) { _, _, score, change, authorize ->
            assertEquals(ReviewChange.RATE, change)
            check(authorize("id:one"))
            sent += score
            true
        }
        links.bind("id:one")
        links.enable("id:one", Status.WATCHED, true)
        val first = requireNotNull(links.session())
        suspend fun rate(id: String) = links.stage(local, Status.WATCHED, ReviewChange.RATE, id, first)
        val outdated = requireNotNull(rate("first"))
        val latest = requireNotNull(rate("second"))
        links.deliver(outdated, local)
        assertTrue(links.hints(local).first().isEmpty())
        links.deliver(latest, local)
        assertEquals(listOf(4), sent)
        val stale = requireNotNull(rate("third"))
        val before = local
        local = local.copy(personalRating = 2)
        links.deliver(stale, before)
        val undo = requireNotNull(rate("fourth"))
        links.discard("fourth")
        links.deliver(undo, local)
        val switched = requireNotNull(rate("fifth"))
        version++
        links.deliver(switched, local)
        assertNull(rate("sixth"))
        assertEquals(listOf(4), sent)
        assertFalse(db.data.first().asMap().toString().contains("id:one"))
    }

    @Test fun anFc2HintCanBeRetriedOrRetiredUsingTheOtherSpellingButNeverADifferentMovieId() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("aliases.preferences_pb") }
        val sent = mutableListOf<ReviewChange>()
        val links = JavDbLinkStore(db) { _, _, _, change, authorize ->
            check(authorize("id:one"))
            sent += change
            true
        }
        links.bind("id:one")
        links.enable("id:one", Status.WATCHED, true)
        val short = item.copy(number = "FC2-1234567", flags = Status.WATCHED.bit)
        val long = short.copy(number = "FC2-PPV-1234567")
        assertNull(links.stage(short, Status.WATCHED, true, "first"))
        assertEquals(LinkProblem.RATING, links.hints(long).first().single().problem)
        assertNull(links.stage(long, Status.WATCHED, false, "remove"))
        assertTrue(links.hints(short).first().isEmpty())
        assertNull(links.stage(short, Status.WATCHED, true, "second"))
        val rated = long.copy(personalRating = 4)
        links.retry(rated.copy(id = "other", url = "https://javdb.com/v/other"), Status.WATCHED)
        assertTrue(sent.isEmpty())
        links.retry(rated, Status.WATCHED)
        assertEquals(listOf(ReviewChange.MARK), sent)
        assertTrue(links.hints(short).first().isEmpty())
    }

    @Test fun removingAnUnsentUnratedMarkOnlyRetiresItsHint() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("unrated.preferences_pb") }
        val links = JavDbLinkStore(db) { _, _, _, _, _ -> error("no remote operation") }
        links.bind("id:one")
        links.enable("id:one", Status.WATCHED, true)
        assertNull(links.stage(item, Status.WATCHED, true, "mark"))
        assertNull(links.stage(item, Status.WATCHED, false, "remove"))
        assertTrue(links.hints(item).first().isEmpty())
        assertNull(links.stage(item, Status.WATCHED, ReviewChange.RATE, "rating", requireNotNull(links.session())))
    }
}
