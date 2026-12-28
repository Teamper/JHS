package io.github.teamper.jhs.data

import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import java.util.LinkedHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** The repository and its consumers access this on the main dispatcher. */
internal class TitleRequests(
    private val scope: CoroutineScope,
    private val now: () -> Long = System::nanoTime,
    private val translate: suspend (String) -> String,
) {
    private class Request(val result: Deferred<Result<String>>, var consumers: Int = 0)
    private data class Cached(val result: Result<String>, val time: Long)

    private val requests = mutableMapOf<String, Request>()
    private val cache = LinkedHashMap<String, Cached>(32, .75f, true)
    private val slots = Semaphore(2)
    private var generation = 0

    fun reset(keepSuccesses: Boolean = false): Int {
        generation++
        val retired = requests.values.toList()
        requests.clear()
        retired.forEach { it.result.cancel() }
        if (keepSuccesses) cache.entries.removeAll { it.value.result.isFailure } else cache.clear()
        return generation
    }

    suspend fun read(title: String, revision: Int, retry: Boolean): String {
        if (revision != generation) throw CancellationException()
        cache[title]?.let {
            if (it.result.isSuccess || !retry && now() - it.time < 30_000_000_000L) {
                return it.result.getOrThrow()
            }
            cache.remove(title)
        }
        val request = requests.getOrPut(title) {
            Request(scope.async(start = CoroutineStart.LAZY) {
                slots.withPermit {
                    val result = try { Result.success(translate(title)) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (failure: TranslationFailure) { Result.failure(failure) }
                    catch (_: Exception) { Result.failure(TranslationFailure(TranslationProblem.UNAVAILABLE)) }
                    currentCoroutineContext().ensureActive()
                    if (generation == revision) {
                        cache[title] = Cached(result, now())
                        if (cache.size > 256) cache.remove(cache.keys.first())
                    }
                    result
                }
            })
        }
        request.consumers++
        try {
            return request.result.await().getOrThrow()
        } finally {
            if (--request.consumers == 0 && requests[title] === request) {
                requests.remove(title)
                request.result.cancel()
            }
        }
    }
}
