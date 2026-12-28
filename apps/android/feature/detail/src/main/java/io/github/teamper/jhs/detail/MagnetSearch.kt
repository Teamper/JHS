package io.github.teamper.jhs.detail

import io.github.teamper.jhs.model.Magnet
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal val externalMagnetSources = listOf("BTSOW", "Sukebei", "U9A9", "U3C3")
internal const val ALL_MAGNET_SOURCES = "全部来源"

data class MagnetSearchState(
    val results: Map<String, List<Magnet>> = emptyMap(),
    val pending: Set<String> = emptySet(),
    val failed: Set<String> = emptySet(),
    val cancelled: Set<String> = emptySet(),
) {
    val searching get() = pending.isNotEmpty()
    val retryable get() = failed + cancelled
    val started get() = results.isNotEmpty() || searching || retryable.isNotEmpty()
}

/** Owned by one visible detail or resource panel. All state changes run in its UI scope. */
internal class MagnetSearch(
    private val scope: CoroutineScope,
    private val find: suspend (String, String) -> List<Magnet>,
    private val publish: (MagnetSearchState) -> Unit,
) {
    private var task: Job? = null
    private var state = MagnetSearchState()
        set(value) {
            field = value
            publish(value)
        }

    fun start(number: String, source: String) {
        val sources = when (source) {
            ALL_MAGNET_SOURCES -> externalMagnetSources.toSet()
            in externalMagnetSources -> setOf(source)
            else -> return
        }
        request(number, sources)
    }

    fun retry(number: String) = request(number, state.retryable)

    private fun request(number: String, sources: Set<String>) {
        if (state.searching || sources.isEmpty()) return
        state = state.copy(results = state.results - sources, pending = sources,
            failed = state.failed - sources, cancelled = state.cancelled - sources)
        task = scope.launch {
            for (source in sources) launch {
                val rows = try { find(source, number) }
                catch (cancel: CancellationException) {
                    ensureActive()
                    null
                } catch (_: Exception) { null }
                // A retired consumer may still receive a response from an uncooperative provider.
                ensureActive()
                val remaining = state.pending - source
                state = if (rows == null) state.copy(pending = remaining, failed = state.failed + source)
                    else state.copy(pending = remaining, results = state.results + (source to rows))
            }
        }
    }

    fun cancel() {
        task?.cancel()
        task = null
        if (state.searching) state = state.copy(cancelled = state.cancelled + state.pending, pending = emptySet())
    }

    fun reset() {
        task?.cancel()
        task = null
        state = MagnetSearchState()
    }
}
