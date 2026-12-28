package io.github.teamper.jhs.data

import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import io.github.teamper.jhs.parsers.TranslationProvider
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TitleRequestsTest {
    @Test fun onlyFreshInstallsDefaultToGoogleAndSavedOrderIsRespected() {
        fun enabled(raw: String?) = decodeTranslationProfiles(raw).filter { it.enabled }.map { it.provider }
        assertEquals(listOf(TranslationProvider.GOOGLE), enabled(null))
        assertTrue(enabled("[]").isEmpty())
        assertTrue(enabled("""[{"provider":"GOOGLE","enabled":false}]""").isEmpty())
        assertTrue(enabled("""[{"provider":"UNKNOWN","enabled":true}]""").isEmpty())
        val configured = """[{"provider":"DEEPLX","enabled":true,"endpoint":"https://example.invalid"},
            {"provider":"OPENAI","enabled":true}]"""
        assertEquals(listOf(TranslationProvider.DEEPLX, TranslationProvider.OPENAI), enabled(configured))
        assertTrue(runCatching { enabled("""{"future":true}""") }.isFailure)
    }

    @Test fun reentryHonorsFailureCooldownButReenablingDropsOnlyFailures() = runTest {
        var attempts = 0
        var now = 0L
        val reader = TitleRequests(backgroundScope, { now }) { title ->
            attempts++
            if (title == "failure" && attempts < 4) throw TranslationFailure(TranslationProblem.LIMITED)
            "天气很好"
        }
        suspend fun failure() {
            val error = runCatching { reader.read("failure", 0, false) }.exceptionOrNull() as TranslationFailure
            assertEquals(TranslationProblem.LIMITED, error.problem)
        }
        reader.read("success", 0, false)
        failure()
        now += 29_000_000_000L
        failure()
        assertEquals(2, attempts)
        now += 1_000_000_000L
        failure()
        assertEquals(3, attempts)
        val revision = reader.reset(keepSuccesses = true)
        assertEquals("天气很好", reader.read("success", revision, false))
        assertEquals("天气很好", reader.read("failure", revision, false))
        assertEquals(4, attempts)
    }

    @Test fun staleNonCooperativeResultsCannotReplaceANewerResponseOrSurviveAServiceChange() = runTest {
        var attempts = 0
        val stale = CompletableDeferred<Unit>()
        val reader = TitleRequests(backgroundScope) {
            if (++attempts == 1) {
                withContext(NonCancellable) { stale.await() }
                "旧译文"
            } else "新译文"
        }
        val closed = async { reader.read("title", 0, false) }
        runCurrent()
        closed.cancel()
        runCurrent()
        assertEquals("新译文", reader.read("title", 0, false))
        stale.complete(Unit)
        runCurrent()
        assertEquals("新译文", reader.read("title", 0, false))
        val revision = reader.reset()
        assertTrue(runCatching { reader.read("title", 0, true) }.exceptionOrNull() is CancellationException)
        assertEquals("新译文", reader.read("title", revision, false))
        assertEquals(3, attempts)
    }

    @Test fun concurrentTitleReadersShareResultsAndCanExplicitlyRetryFailure() = runBlocking {
        val release = CompletableDeferred<Unit>()
        var requests = 0
        val reader = TitleRequests(this) { title ->
            requests++
            release.await()
            if (title == "failure" && requests == 2) throw IOException()
            "译文 $title"
        }
        val list = async { reader.read("sample", 0, false) }
        val detail = async { reader.read("sample", 0, false) }
        yield()
        release.complete(Unit)
        assertEquals("译文 sample", list.await())
        assertEquals("译文 sample", detail.await())
        assertEquals(1, requests)
        repeat(2) {
            val failed = runCatching { reader.read("failure", 0, false) }
            assertTrue(failed.exceptionOrNull() is IOException)
        }
        assertEquals(2, requests)
        assertEquals("译文 failure", reader.read("failure", 0, true))
        val nextRevision = reader.reset()
        assertEquals("译文 sample", reader.read("sample", nextRevision, false))
        assertEquals(4, requests)
    }
}
