package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.MediaHit
import io.github.teamper.jhs.parsers.mediaLibraryNumber
import io.github.teamper.jhs.parsers.trustedMediaItem
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

interface MediaLibraryLookup {
    val version: StateFlow<Int>
    suspend fun resolve(raw: String?, expectedVersion: Int): MediaLookup
}

// These entries belong to one open panel only. Don't put the address or server response in logs.
class MediaItem internal constructor(val provider: String, val title: String, val url: String)
class MediaLookup(val hits: List<MediaItem>, val message: String? = null)

/** The app scope and UI consumers use the main dispatcher. Keep only the code and verdict in memory. */
class MediaLibraryBadges(
    private val scope: CoroutineScope,
    override val version: StateFlow<Int>,
    private val config: suspend (String) -> Pair<String, String>?,
    private val search: suspend (String, String, String?, Boolean) -> List<MediaHit>,
    private val now: () -> Long = System::nanoTime,
) : MediaLibraryLookup {
    private class Request(val result: Deferred<Boolean>, var readers: Int = 0)
    private data class Verdict(val found: Boolean, val expires: Long)

    private val slots = Semaphore(2)
    private val requests = mutableMapOf<String, Request>()
    private val cache = LinkedHashMap<String, Verdict>(32, .75f, true)
    private val unconfigured = mutableSetOf<String>()
    private val backoff = mutableMapOf<String, Long>()
    private var revision = version.value
    private val providers = mapOf("emby" to "Emby", "jellyfin" to "Jellyfin")

    init {
        scope.launch { version.collect { invalidateIfChanged() } }
    }

    private fun invalidateIfChanged() {
        if (revision == version.value) return
        revision = version.value
        requests.values.toList().forEach { it.result.cancel() }
        requests.clear()
        cache.clear()
        unconfigured.clear()
        backoff.clear()
    }

    suspend fun contains(raw: String, expectedVersion: Int): Boolean {
        val number = mediaLibraryNumber(raw) ?: return false
        invalidateIfChanged()
        if (revision != expectedVersion) return false
        cache[number]?.takeIf { now() < it.expires }?.let { return it.found }
        val request = requests.getOrPut(number) {
            Request(scope.async(start = CoroutineStart.LAZY) {
                slots.withPermit { lookup(number, expectedVersion) }
            })
        }
        request.readers++
        try {
            return request.result.await() && version.value == expectedVersion
        } catch (cancel: CancellationException) {
            currentCoroutineContext().ensureActive()
            // A completed recheck supersedes the older shared request, including its waiting cards.
            if (version.value == expectedVersion) cache[number]?.takeIf { now() < it.expires }?.let { return it.found }
            throw cancel
        } finally {
            if (--request.readers == 0 && requests[number] === request) {
                requests.remove(number)
                request.result.cancel()
            }
        }
    }

    /** A tap always rechecks both servers, even after a cached match or an automatic lookup failure. */
    override suspend fun resolve(raw: String?, expectedVersion: Int): MediaLookup = coroutineScope {
        val number = mediaLibraryNumber(raw)
            ?: return@coroutineScope MediaLookup(emptyList(), "缺少完整番号，无法查询媒体库。")
        invalidateIfChanged()
        suspend fun checkVersion() {
            currentCoroutineContext().ensureActive()
            if (version.value != expectedVersion) throw CancellationException("媒体库配置已更新")
        }
        checkVersion()
        val results = providers.map { (kind, label) ->
            async {
                try {
                    slots.withPermit {
                        withTimeoutOrNull(6_000) {
                            checkVersion()
                            val (address, key) = config(kind)?.takeIf { it.first.isNotBlank() && it.second.isNotBlank() }
                                ?: return@withTimeoutOrNull ServerResult(configured = false)
                            checkVersion()
                            val server = SessionBoundary.https(address)?.takeIf { it.query == null && it.fragment == null }
                                ?: return@withTimeoutOrNull null
                            val jellyfin = kind == "jellyfin"
                            val matches = search(address, key, number, jellyfin)
                            checkVersion()
                            val hits = matches.mapNotNull { hit ->
                                if (!trustedMediaItem(server, jellyfin, hit.url) || key in hit.url) return@mapNotNull null
                                val title = hit.title.takeIf { it.isNotBlank() && key !in it && "://" !in it }
                                    ?.filterNot(Char::isISOControl)?.take(160) ?: number
                                MediaItem(label, title, hit.url)
                            }
                            ServerResult(hits = hits)
                        }
                    }
                } catch (_: Exception) {
                    // A provider may cancel its own request. Propagate cancellation of the panel itself.
                    currentCoroutineContext().ensureActive()
                    null
                }
            }
        }.awaitAll()
        checkVersion()
        val hits = results.filterNotNull().flatMap { it.hits }.distinctBy { it.url }
        val errors = providers.values.filterIndexed { index, _ -> results[index] == null }
        val message = when {
            errors.isNotEmpty() -> errors.joinToString("、") + " 暂时无法查询。"
            results.none { it?.configured == true } -> "请先在设置中连接 Emby 或 Jellyfin。"
            hits.isEmpty() -> "媒体库暂无匹配视频。"
            else -> null
        }
        if (hits.isNotEmpty() || errors.isEmpty()) {
            rememberVerdict(number, hits.isNotEmpty())
            requests.remove(number)?.result?.cancel()
        } else cache.remove(number)
        MediaLookup(hits, message)
    }

    private class ServerResult(val hits: List<MediaItem> = emptyList(), val configured: Boolean = true)

    private suspend fun lookup(number: String, expectedVersion: Int): Boolean {
        var found = false
        var complete = true
        for (kind in providers.keys) {
            currentCoroutineContext().ensureActive()
            if (expectedVersion != version.value) return false
            if (kind in unconfigured) continue
            if ((backoff[kind] ?: Long.MIN_VALUE) > now()) {
                complete = false
                continue
            }
            try {
                val server = config(kind)
                currentCoroutineContext().ensureActive()
                if (expectedVersion != version.value) return false
                if (server == null || server.first.isBlank() || server.second.isBlank()) {
                    unconfigured += kind
                    continue
                }
                val (url, key) = server
                val hit = withTimeoutOrNull(6_000) { search(url, key, number, kind == "jellyfin").isNotEmpty() }
                if (hit == true) {
                    found = true
                    break
                }
                if (hit == false) continue
            } catch (_: Exception) { /* A failed or cancelled provider says nothing about the other server. */ }
            currentCoroutineContext().ensureActive()
            if (expectedVersion != version.value) return false
            backoff[kind] = now() + 15_000_000_000L
            complete = false
        }
        currentCoroutineContext().ensureActive()
        if (expectedVersion != version.value) return false
        if (found || complete) rememberVerdict(number, found)
        return found
    }

    private fun rememberVerdict(number: String, found: Boolean) {
        cache[number] = Verdict(found, now() + if (found) 300_000_000_000L else 60_000_000_000L)
        if (cache.size > 256) cache.remove(cache.keys.first())
    }
}
