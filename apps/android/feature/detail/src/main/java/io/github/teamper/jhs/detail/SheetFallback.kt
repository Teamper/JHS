package io.github.teamper.jhs.detail

import io.github.teamper.jhs.parsers.MatchConfidence
import io.github.teamper.jhs.parsers.SheetMatch
import io.github.teamper.jhs.parsers.SheetSource
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * One queue per request, shared through the existing load(number, source, refresh) callback.
 * Keep untried URLs until the displayed image is released, since a later tile can still fail.
 */
internal class SheetFallback : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<SheetFallback>

    private class Attempt(val source: SheetSource, val match: SheetMatch?, val load: suspend () -> SheetImage?)
    private val providers = ArrayDeque<Attempt>()
    private val confirmed = ArrayDeque<Attempt>()
    private val candidates = mutableListOf<Attempt>()
    private val tried = mutableSetOf<String>()
    private var failure: Exception? = null

    fun provider(source: SheetSource, load: suspend () -> SheetImage?) {
        providers.addLast(Attempt(source, null, load))
    }

    fun assets(source: SheetSource, matches: List<SheetMatch>, download: suspend (SheetMatch) -> SheetImage) {
        for (match in matches) {
            val attempt = Attempt(source, match) { download(match) }
            if (match.confidence == MatchConfidence.CONFIRMED) confirmed.addLast(attempt)
            else candidates += attempt
        }
        candidates.sortByDescending { it.match?.rank }
    }

    suspend fun next(allowed: List<SheetSource>, select: (SheetSource) -> Unit): SheetImage? {
        while (true) {
            currentCoroutineContext().ensureActive()
            val step = confirmed.removeFirstOrNull() ?: providers.removeFirstOrNull() ?: candidates.removeFirstOrNull() ?: break
            if (step.source !in allowed) continue
            val match = step.match
            if (match != null && !tried.add(match.url.toString())) continue
            select(step.source)
            val image = try { step.load() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { failure = error; null }
            if (image != null) return image
        }
        failure?.let { throw it }
        return null
    }
}
