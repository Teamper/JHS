package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import java.io.IOException
import java.time.Instant
import io.github.teamper.jhs.model.FollowDisposition
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FollowRepositoryTest {
    @Test fun followIgnoresDismissalsAndWakesOnlyAtTheSnoozeDeadline() {
        val now = Instant.parse("2026-12-01T00:00:00Z")
        val work = Work("a", Source.JAVDB, "ABC-123", "样本")
        fun read(action: String, until: Instant? = null) = followDisposition(work, buildJsonObject {
            put("action", action)
            if (until != null) put("until", until.toString())
        }, now)
        assertEquals(FollowDisposition.IGNORED to null, read("ignored"))
        assertEquals(FollowDisposition.IGNORED to null, read("dismissed"))
        assertEquals(FollowDisposition.SNOOZED to null, read("snoozed"))
        assertEquals(FollowDisposition.SNOOZED to now.plusSeconds(1), read("snoozed", now.plusSeconds(1)))
        assertEquals(FollowDisposition.PENDING to null, read("snoozed", now))
        assertEquals(FollowDisposition.PENDING to null, read("snoozed", now.minusSeconds(1)))
    }

    @Test fun scanExposesBoundedProgressCancelsRemainingActorsAndRetriesOnlyTheFailure() = runTest {
        val actors = (1..7).map { Actor(it.toString(), "演员 $it", Source.JAVDB) }
        val active = mutableSetOf<String>()
        val requested = mutableListOf<String>()
        val saved = mutableListOf<String>()
        var peak = 0
        var fail = true
        val scanner = FollowScanner(backgroundScope, flowOf(actors), { actor ->
            requested += actor.key
            active += actor.key
            peak = maxOf(peak, active.size)
            try {
                delay(1_000)
                if (actor == actors[1] && fail) throw IOException("fixture")
                listOf(Work(actor.id, Source.JAVDB, "ABC-123", "样本"))
            } finally {
                active.remove(actor.key)
            }
        }, { actor, found ->
            assertEquals(1, found.size)
            saved += actor.key
        })

        scanner.start(null)
        runCurrent()
        assertEquals(3, active.size)
        assertTrue(scanner.progress.value.running)
        assertEquals(7, scanner.progress.value.total)
        assertEquals(actors.first().name, scanner.progress.value.currentActorName)
        scanner.start(null)
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(3, scanner.progress.value.completed)
        assertEquals(setOf(actors[1].key), scanner.progress.value.failures.keys)

        scanner.cancel()
        runCurrent()
        assertFalse(scanner.progress.value.running)
        assertNull(scanner.progress.value.currentActorName)
        assertEquals(3, scanner.progress.value.completed)
        assertTrue(active.isEmpty())
        assertEquals(listOf(actors[0].key, actors[2].key), saved)
        assertEquals(3, peak)
        assertFalse(actors.last().key in requested)

        requested.clear()
        fail = false
        scanner.start(actors[1])
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(listOf(actors[1].key), requested)
        assertEquals(actors[1].key, saved.last())
        assertEquals(1, scanner.progress.value.completed)
        assertFalse(scanner.progress.value.running)
        assertTrue(scanner.progress.value.failures.isEmpty())
    }
}
