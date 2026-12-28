package io.github.teamper.jhs.cloud

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Room owns the queue. Both the foreground loop and WorkManager drain the same snapshot. */
internal class DownloadVerificationQueue(
    private val read: suspend () -> List<DownloadReceipt>,
    private val verify: suspend (String, List<DownloadReceipt>) -> Unit,
    private val failure: (Exception) -> Unit,
    private val now: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private val mutex = Mutex()
    private val recent = mutableMapOf<String, Pair<Set<DownloadTarget>, Long>>()

    suspend fun drain(): Boolean = mutex.withLock {
        val groups = read().filter { it.queued }.groupBy { it.site }
        recent.keys.retainAll(groups.keys)
        for ((site, rows) in groups) {
            val attempts = rows.mapTo(hashSetOf()) { it.target }
            val last = recent[site]
            if (last != null && last.first.containsAll(attempts) && now() - last.second < 25_000) continue
            try {
                verify(site, rows)
            } catch (cancel: CancellationException) {
                currentCoroutineContext().ensureActive() // Retiring a WebView session only cancels that request.
            } catch (error: Exception) {
                failure(error)
            }
            recent[site] = attempts to now()
        }
        read().any { it.queued }
    }
}
