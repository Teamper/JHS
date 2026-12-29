package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class JavDbActorLinkStoreTest {
    @get:Rule val files = TemporaryFolder()
    private val actor = Actor("abc", "Private alias", Source.JAVDB)

    @Test fun independentOptInPerAccountNoReplayAndOnlyTheLastGestureWins() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("actors.preferences_pb") }
        var version = 2
        val links = JavDbLinkStore(db, { version }) { _, _, _, _, _ -> error("no review") }
        var local = true
        val sent = mutableListOf<Boolean>()
        val store = JavDbActorLinkStore(links, { local }) { id, selected, auth ->
            assertEquals(actor.id, id)
            assertFalse(auth("id:other"))
            assertTrue(auth("id:sample"))
            sent += selected
            true
        }
        assertFalse(store.status.first().bound)
        links.bind("id:sample")
        links.enable("id:sample", Status.FAVORITE, true)
        val session = requireNotNull(links.session())
        assertNull(store.stage(session, actor, true))
        store.enable(session, true)
        assertNull(store.stage(session, actor.copy(source = Source.JAVBUS), true))
        assertNull(store.stage(session, actor.copy(id = "../a"), true))
        val add = requireNotNull(store.stage(session, actor, true))
        local = false
        val remove = requireNotNull(store.stage(session, actor, false))
        store.deliver(add)
        val hint = store.status.first().hints.single()
        assertFalse(hint.following)
        assertFalse(db.data.first().asMap().toString().contains(actor.name))
        assertFalse(db.data.first().asMap().toString().contains("id:sample"))
        version++
        store.deliver(remove)
        links.bind("id:other")
        assertFalse(store.status.first().enabled)
        store.retry(hint)
        links.bind("id:sample")
        assertEquals(hint, store.status.first().hints.single())
        assertTrue(sent.isEmpty())
        store.retry(hint)
        assertEquals(listOf(false), sent)
        assertTrue(store.status.first().hints.isEmpty())
        assertTrue(links.options.first().favorite)
    }

    @Test fun unknownFailureLoginAndCancellationRemainRetryableWithoutBlindReplay() = runTest {
        val db = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("actors.preferences_pb") }
        val links = JavDbLinkStore(db) { _, _, _, _ -> error("no review") }
        links.bind("id:sample")
        val session = requireNotNull(links.session())
        var result = 0
        var local = true
        val store = JavDbActorLinkStore(links, { local }) { _, _, auth ->
            assertTrue(auth("id:sample"))
            when (result++) {
                0 -> throw CatalogAccessRequired("javdb")
                1 -> error("failed")
                2 -> false
                3 -> throw CancellationException()
                else -> true
            }
        }
        store.enable(session, true)
        store.deliver(requireNotNull(store.stage(session, actor, true)))
        suspend fun hint() = store.status.first().hints.single()
        assertEquals(LinkProblem.LOGIN, hint().problem)
        store.retry(hint())
        assertEquals(LinkProblem.FAILED, hint().problem)
        store.retry(hint())
        assertEquals(LinkProblem.UNKNOWN, hint().problem)
        try { store.retry(hint()); fail() } catch (_: CancellationException) {}
        assertEquals(LinkProblem.UNKNOWN, hint().problem)
        local = false
        store.retry(hint())
        assertEquals(4, result)
        assertTrue(store.status.first().hints.isEmpty())
        store.stage(session, actor, false)
        val stale = hint()
        val pending = requireNotNull(store.stage(session, actor, false))
        store.retry(stale)
        assertEquals(4, result)
        store.enable(session, false)
        store.enable(session, true)
        store.deliver(pending)
        assertEquals(4, result)
        assertTrue(store.status.first().hints.isEmpty())
    }
}
