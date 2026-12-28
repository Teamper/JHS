package io.github.teamper.jhs.mine

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class RestoreSessionTest {
    @Test fun discardedReadCannotReplaceNewerResultOrCommitAnything() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val done = CompletableDeferred<Unit>()
        var commits = 0
        val session = RestoreSession(this, { ++commits })
        session.start {
            withContext(NonCancellable) {
                started.complete(Unit)
                release.await()
                done.complete(Unit)
                error("此数据来自更新版本的 JHS。")
            }
        }
        started.await()
        assertEquals(RestoreStep.Loading, session.state.value)
        session.confirm()
        session.cancel()
        assertNull(session.state.value)
        session.start { error("找不到恢复点。") }
        yield()
        val expected = RestoreStep.Result("找不到恢复点。", true)
        assertEquals(expected, session.state.value)
        release.complete(Unit)
        done.await()
        yield()
        assertEquals(expected, session.state.value)
        session.confirm()
        assertEquals(0, commits)
    }

    @Test fun readCancellationAndMalformedInputReturnToADismissibleState() = runBlocking {
        val session = RestoreSession(this, { error("unexpected commit") })
        session.start { throw CancellationException() }
        yield()
        assertNull(session.state.value)
        session.start { error("sensitive payload") }
        yield()
        val error = session.state.value as RestoreStep.Result
        assertTrue(error.failed)
        assertFalse(error.message.contains("sensitive"))
        session.cancel()
        assertNull(session.state.value)
    }
}
