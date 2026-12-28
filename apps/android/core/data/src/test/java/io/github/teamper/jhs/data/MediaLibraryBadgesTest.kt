package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.MediaHit
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class MediaLibraryBadgesTest {
    private val version = MutableStateFlow(0)
    private val hit = listOf(MediaHit("命中", "https://media.example.invalid/"))
    private val configured: suspend (String) -> Pair<String, String>? = {
        "https://$it.example.invalid/" to "fixture-key"
    }

    private val emby = MediaHit("ABC-123 · 高清", "https://emby.example.invalid/web/index.html#!/item?id=one")
    private val jellyfin = MediaHit("ABC-123 · 字幕", "https://jellyfin.example.invalid/web/#/details?id=two")

    @Test fun explicitOpenChecksEveryServerAgainAndOnlyReturnsTrustedEntryLinks() = runTest {
        val calls = mutableListOf<Pair<String?, Boolean>>()
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, code, jelly ->
            calls += code to jelly
            if (jelly) listOf(jellyfin) else listOf(emby, emby, jellyfin,
                emby.copy(url = emby.url + "&api_key=fixture-key"), emby.copy(url = emby.url.replace("one", "fixture-key")),
                emby.copy(url = emby.url.replace("one", "new"), title = "fixture-key"))
        })
        assertTrue(badges.contains("abc123", 0))
        val result = badges.resolve("abc_123", 0)
        assertNull(result.message)
        assertEquals(listOf("Emby", "Emby", "Jellyfin"), result.hits.map { it.provider })
        assertEquals(listOf(emby.title, "ABC-123", jellyfin.title), result.hits.map { it.title })
        assertFalse(result.hits.any { "fixture-key" in it.url || "example.invalid" in it.toString() })
        assertTrue(badges.resolve("JAVDB-123", 0).hits.isEmpty())
        assertEquals(listOf("ABC-123" to false, "ABC-123" to false, "ABC-123" to true), calls)
    }

    @Test fun timeoutOrErrorStillOffersTheOtherServerWithoutLeakingCredentials() = runTest {
        var timeout = false
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, _, jelly ->
            if (jelly) listOf(jellyfin)
            else if (timeout) awaitCancellation()
            else throw IOException("private fixture-key")
        })
        repeat(2) {
            val result = badges.resolve("ABC-123", 0)
            assertEquals(jellyfin.url, result.hits.single().url)
            assertEquals("Emby 暂时无法查询。", result.message)
            timeout = true
        }
    }

    @Test fun staleExplicitChecksDoNotPopulateTheBadgeCache() = runTest {
        val late = CompletableDeferred<Unit>()
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, _, jelly ->
            if (version.value != 0 || jelly) emptyList()
            else { withContext(NonCancellable) { late.await() }; listOf(emby) }
        })
        val old = async { badges.resolve("ABC-123", 0) }
        runCurrent()
        version.value++
        late.complete(Unit)
        runCurrent()
        assertTrue(old.isCancelled)
        assertFalse(badges.contains("ABC-123", 1))
    }

    @Test fun aSlowBadgeCannotOverwriteTheMoreRecentExplicitRecheck() = runTest {
        val late = CompletableDeferred<Unit>()
        var reads = 0
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, _, _ ->
            if (++reads == 1) { withContext(NonCancellable) { late.await() }; listOf(emby) } else emptyList()
        })
        val card = async { badges.contains("ABC-123", 0) }
        runCurrent()
        assertTrue(badges.resolve("ABC-123", 0).hits.isEmpty())
        late.complete(Unit)
        assertFalse(card.await())
        assertFalse(badges.contains("abc123", 0))
        assertEquals(3, reads)
    }

    @Test fun cancellationOfOneProviderDoesNotSuppressAnotherKnownVideo() = runTest {
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, _, jelly ->
            if (jelly) listOf(jellyfin) else throw CancellationException("fixture")
        })
        assertTrue(badges.contains("ABC-123", 0))
        val check = badges.resolve("ABC-123", 0)
        assertEquals("Emby 暂时无法查询。", check.message)
        assertEquals(jellyfin.url, check.hits.single().url)
    }

    @Test fun unconfiguredOrSyntheticNumbersDoNotIssueRequests() = runTest {
        var reads = 0
        val badges = MediaLibraryBadges(backgroundScope, version, { reads++; null },
            { _, _, _, _ -> error("不应请求未配置的连接") })
        assertFalse(badges.contains("JAVDB-123", 0))
        assertFalse(badges.contains("ABC-123 标题", 0))
        assertEquals(0, reads)
        assertFalse(badges.contains("ABC-123", 0))
        assertFalse(badges.contains("abc123", 0))
        assertFalse(badges.contains("ABC-124", 0))
        assertEquals(2, reads)
        version.value++
        assertFalse(badges.contains("ABC-124", 1))
        assertEquals(4, reads)
    }

    @Test fun bothServersAreCheckedOnMissAndErrorsDoNotSuppressOtherHits() = runTest {
        var clock = 0L
        val calls = mutableListOf<Boolean>()
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, code, jellyfin ->
            calls += jellyfin
            if (code == "ABC-101" && !jellyfin) throw IOException("private")
            if (code == "ABC-101") hit else emptyList()
        }, { clock })
        assertTrue(badges.contains("ABC-101", 0))
        assertTrue(badges.contains("abc_101", 0))
        assertEquals(listOf(false, true), calls)
        clock += 16_000_000_000
        assertFalse(badges.contains("ABC-102", 0))
        assertFalse(badges.contains("ABC-102", 0))
        assertEquals(4, calls.size)
        clock += 65_000_000_000
        assertFalse(badges.contains("ABC-102", 0))
        assertEquals(6, calls.size)
        clock += 300_000_000_000
        assertTrue(badges.contains("ABC-101", 0))
        assertEquals(8, calls.size)
    }

    @Test fun sameCodeSharesOneRequestUntilLastCardDisappearsAndTotalConcurrencyIsBounded() = runTest {
        val started = mutableListOf<String?>()
        val stopped = mutableListOf<String?>()
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, number, _ ->
            started += number
            try { awaitCancellation() } finally { stopped += number }
        })
        val card = async { badges.contains("ABC-101", 0) }
        val detail = async { badges.contains("abc101", 0) }
        val second = async { badges.contains("ABC-102", 0) }
        val queued = async { badges.contains("ABC-103", 0) }
        runCurrent()
        assertEquals(listOf("ABC-101", "ABC-102"), started)
        card.cancelAndJoin()
        runCurrent()
        assertTrue(stopped.isEmpty())
        detail.cancelAndJoin()
        runCurrent()
        assertEquals(listOf("ABC-101"), stopped)
        assertEquals("ABC-103", started.last())
        second.cancelAndJoin()
        queued.cancelAndJoin()
        runCurrent()
        assertEquals(started, stopped)
    }

    @Test fun changedConfigurationRetiresOldHitsAndIgnoresLateResponses() = runTest {
        var requests = 0
        val late = CompletableDeferred<Unit>()
        val badges = MediaLibraryBadges(backgroundScope, version, configured, { _, _, code, _ ->
            requests++
            val before = version.value
            if (code == "ABC-111" && before == 0) withContext(NonCancellable) { late.await() }
            if (before == 0) hit else emptyList()
        })
        assertTrue(badges.contains("ABC-100", 0))
        val reading = async { badges.contains("ABC-111", 0) }
        runCurrent()
        version.value = 1
        runCurrent()
        assertFalse(badges.contains("ABC-100", 1))
        assertFalse(badges.contains("ABC-111", 0))
        late.complete(Unit)
        runCurrent()
        assertTrue(reading.isCancelled)
        assertFalse(badges.contains("ABC-111", 1))
        assertEquals(6, requests)
    }
}
