package io.github.teamper.jhs.data

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TitleRequestsTest {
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
