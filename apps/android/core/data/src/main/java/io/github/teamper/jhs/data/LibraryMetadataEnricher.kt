package io.github.teamper.jhs.data

import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.sharedNumber
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** Main-dispatcher flights shared by library screens. Only public cards ever enter a lookup. */
class LibraryMetadataEnricher(
    private val catalog: CatalogRepository,
    private val scope: CoroutineScope,
    private val diagnostics: DiagnosticsLogger? = null,
    private val now: () -> Long = System::nanoTime,
) {
    private data class Key(val lookup: LibraryMetadataCache.Key, val session: Int?, val epoch: Long)
    private class Request(val partial: CompletableDeferred<Work?>, val result: Deferred<Work?>, var users: Int = 0) {
        init { result.invokeOnCompletion { partial.complete(null) } }
    }
    private val pending = mutableMapOf<Key, Request>()
    private val failures = linkedMapOf<Key, Long>()
    private val reported = mutableMapOf<DiagnosticEvent, Long>()
    private val network = Semaphore(2)
    private val cache = catalog.libraryCache
    val sessions get() = catalog.sessionVersions

    fun complete(row: Work) = row.completeCard()

    fun clearFailures() = failures.clear()

    // One entry per category per minute. No numbers, URLs, response data or exception messages.
    private fun report(event: DiagnosticEvent) {
        val logger = diagnostics ?: return
        val time = now()
        if (reported[event]?.let { time - it < COOLDOWN } == true) return
        reported[event] = time
        scope.launch(Dispatchers.IO) { logger.record(event) }
    }

    private fun Key.current() = session == sessions.value[lookup.query.source.sessionSite] && epoch == (cache?.epoch ?: 0L)

    suspend fun enrich(row: Work, onCached: ((Work) -> Unit)? = null): Work? {
        val number = row.number?.let(::sharedNumber)
        if (!row.eligible || number == null || row.completeCard()) {
            report(DiagnosticEvent.LIBRARY_SKIP)
            return null
        }
        if (row.cover != null && row.cover !in row.libraryCovers()) report(DiagnosticEvent.LIBRARY_COVER_REJECTED)
        val source = when {
            number.startsWith("FC2-") -> Source.FC2
            row.source == Source.JAVBUS -> Source.JAVDB
            else -> row.source
        }
        val url = row.libraryUrl()?.takeIf { source == row.source }
        val key = Key(LibraryMetadataCache.Key(CatalogQuery(source, number), url),
            sessions.value[source.sessionSite], cache?.epoch ?: 0L)
        val seed = url?.let { Work(row.id, source, number, number, it) }
        val request = pending.getOrPut(key) {
            val partial = CompletableDeferred<Work?>()
            Request(partial, scope.async(start = CoroutineStart.LAZY) {
                val result = try { resolve(key, seed, partial) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { report(DiagnosticEvent.LIBRARY_SEARCH_FAILURE); null }
                currentCoroutineContext().ensureActive()
                if (!key.current()) return@async null
                if (result?.completeCard() != true) {
                    failures.putIfAbsent(key, now())
                    if (failures.size > 512) failures.remove(failures.keys.first())
                } else failures.remove(key)
                result
            })
        }
        fun display(match: Work): Work {
            val bind = row.source == source && match.url != null
            val keepCover = row.libraryCovers().isNotEmpty()
            return row.copy(
                id = if (bind) match.id else row.id, url = if (bind) match.url else row.url,
                title = row.realTitle() ?: match.realTitle() ?: row.title,
                cover = if (keepCover) row.cover else match.cover,
                coverAlternates = if (keepCover) row.coverAlternates else match.coverAlternates,
                releaseDate = row.releaseDate?.takeIf(String::isNotBlank) ?: match.releaseDate,
            )
        }
        request.users++
        try {
            if (onCached != null) {
                request.result.start()
                request.partial.await()?.let { if (key.current()) onCached(display(it)) }
            }
            val match = request.result.await() ?: return null
            return if (key.current()) display(match) else null
        } finally {
            if (--request.users == 0) {
                pending.remove(key)
                request.result.cancel()
            }
        }
    }

    private suspend fun resolve(key: Key, seed: Work?, partial: CompletableDeferred<Work?>): Work? {
        val query = key.lookup.query
        fun Work.card(expectedId: String): Work? {
            if (id != expectedId || !matchesLibrary(query) || (url != null && libraryUrl() == null)) return null
            if (cover != null && cover !in libraryCovers()) report(DiagnosticEvent.LIBRARY_COVER_REJECTED)
            return libraryCard()
        }
        fun CatalogPage.best(preferred: String?): Work? {
            if (works.any { it.matchesLibrary(query) && it.cover != null && it.cover !in it.libraryCovers() }) {
                report(DiagnosticEvent.LIBRARY_COVER_REJECTED)
            }
            return works.bestLibraryCard(query, preferred)
        }
        suspend fun detail(item: Work): Work? {
            if (!key.current()) throw CancellationException()
            val result = try { catalog.libraryDetail(item).card(item.id) }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
            if (result == null) report(DiagnosticEvent.LIBRARY_DETAIL_MISS)
            return result
        }

        val saved = cache?.read(key.lookup, key.epoch)
        var card = saved
        if (card?.completeCard() != true && seed != null) {
            catalog.cachedDetail(seed)?.card(seed.id)?.let { card = it.supplement(card) }
        }
        if (card?.completeCard() != true) {
            val cached = catalog.cachedList(query)?.best(seed?.id)
            if (cached != null) card = cached.supplement(card)
            val candidate = card
            if (candidate?.url != null && candidate.id != seed?.id && !candidate.completeCard()) {
                catalog.cachedDetail(candidate)?.card(candidate.id)?.let { card = it.supplement(candidate) }
            }
        }
        if (card != null) report(DiagnosticEvent.LIBRARY_CACHE)
        if (card?.completeCard() != true) {
            // Consumers share the same cache read, but each projects it on its own original row.
            partial.complete(card?.takeIf { it.cover != null || it.realTitle() != null })
            if (failures[key]?.let { now() - it < COOLDOWN } == true) {
                report(DiagnosticEvent.LIBRARY_COOLDOWN)
                return card
            }
            failures.remove(key)
            // A fling can read a cached card immediately without queuing a page of HTTP calls.
            delay(120)
            network.withPermit {
                val first = seed ?: card?.takeIf { it.url != null }
                val loaded = first?.let { detail(it) }
                if (loaded != null) card = loaded.supplement(card)
                if (card?.completeCard() == true) return@withPermit
                if (!key.current()) throw CancellationException()
                val preferred = seed?.id?.takeIf { loaded != null }
                val page = try { catalog.libraryList(query, preferred) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { report(DiagnosticEvent.LIBRARY_SEARCH_FAILURE); return@withPermit }
                val found = page.best(preferred)
                if (found == null) {
                    report(DiagnosticEvent.LIBRARY_NO_MATCH)
                    return@withPermit
                }
                val combined = found.supplement(card)
                card = combined
                if (!combined.completeCard() && found.url != null && found.url != first?.url) {
                    val cached = catalog.cachedDetail(found)?.card(found.id)?.supplement(combined)
                    card = cached ?: combined
                    if (cached?.completeCard() != true) detail(found)?.let { card = it.supplement(card) }
                }
            }
        }
        currentCoroutineContext().ensureActive()
        return card?.takeIf { it.cover != null || it.realTitle() != null || it.releaseDate != null }?.also {
            if (it != saved && key.current()) cache?.write(key.lookup, key.epoch, it)
        }
    }

    private companion object { const val COOLDOWN = 60_000_000_000L }
}
