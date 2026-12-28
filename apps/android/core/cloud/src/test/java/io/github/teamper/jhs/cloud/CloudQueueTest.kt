package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.DownloadState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CloudQueueTest {
    private val active = DownloadReceipt("a", "ABC-123", "one115", "a".repeat(40),
        DownloadState.SUBMITTED, 1L, attemptId = "one")
    private val failed = active.copy(key = "failed", state = DownloadState.FAILED)
    private val complete = active.copy(key = "done", state = DownloadState.COMPLETED)

    @Test fun foregroundAndWorkerShareOneReadPerSiteAndRespectTerminalStates() = runBlocking {
        var time = 0L
        var rows = listOf(active, active.copy(key = "b", attemptId = "two", state = DownloadState.PENDING), failed, complete)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var calls = 0
        val queue = DownloadVerificationQueue({ rows }, { site, keys ->
            assertEquals("one115", site)
            assertEquals(listOf("a", "b"), keys.map { it.key })
            calls++
            started.complete(Unit)
            release.await()
        }, { throw it }, { time })
        val worker = async { queue.drain() }
        started.await()
        val foreground = async { queue.drain() }
        release.complete(Unit)
        assertTrue(worker.await())
        assertTrue(foreground.await())
        assertEquals(1, calls)
        time = 30_000L
        assertTrue(queue.drain())
        assertEquals(2, calls)
        rows = listOf(failed, complete, active.copy(canVerify = false))
        assertFalse(queue.drain())
        assertEquals(2, calls)
    }

    @Test fun cancelledConsumerAndColdRestartCanRecoverDurableRows() = runBlocking {
        var rows = listOf(active)
        val started = CompletableDeferred<Unit>()
        val pause = CompletableDeferred<Unit>()
        val first = DownloadVerificationQueue({ rows }, { _, _ -> started.complete(Unit); pause.await() }, { throw it })
        val consumer = launch { first.drain() }
        started.await()
        consumer.cancelAndJoin()
        var calls = 0
        val restarted = DownloadVerificationQueue({ rows }, { _, keys ->
            calls++
            assertEquals(listOf(active), keys)
            rows = listOf(complete)
        }, { throw it })
        assertFalse(restarted.drain())
        assertEquals(1, calls)
    }

    @Test fun aProviderFailureDoesNotStarveAnotherSiteOrANewAttempt() = runBlocking {
        var rows = listOf(active, active.copy(key = "b", attemptId = "two", site = "pan123"))
        val calls = mutableListOf<String>()
        var errors = 0
        val queue = DownloadVerificationQueue({ rows }, { site, _ ->
            calls += site
            if (site == "one115") error("disconnected")
        }, { errors++ }, { 0L })
        assertTrue(queue.drain())
        rows = listOf(active.copy(attemptId = "next"), rows.last())
        assertTrue(queue.drain())
        assertEquals(listOf("one115", "pan123", "one115"), calls)
        assertEquals(2, errors)
    }
}
