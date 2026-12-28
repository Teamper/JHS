package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.CatalogPage
import io.github.teamper.jhs.model.CatalogQuery
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.realTitle
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.sharedNumber
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/**
 * Main-dispatcher requests shared by the library and collection screens. The catalog already
 * persists first-page searches and details in its device-only, session-scoped CatalogCache.
 * Never hand a saved row (notes, flags, etc.) to the catalog or write a result to the library.
 */
class LibraryMetadataEnricher(
    private val catalog: CatalogRepository,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::nanoTime,
) {
    private data class Key(val query: CatalogQuery, val url: String?, val session: Int?)
    private class Request(val result: Deferred<Work?>, var users: Int = 0)
    private val pending = mutableMapOf<Key, Request>()
    private val failures = linkedMapOf<Key, Long>()
    private val network = Semaphore(2)
    val sessions get() = catalog.sessionVersions

    suspend fun enrich(row: Work): Work? {
        if (!row.source.online || !row.eligible || (row.hasCover() && row.realTitle() != null)) return null
        val number = row.number?.let(::sharedNumber) ?: return null
        val url = catalog.external(row)?.newBuilder()?.query(null)?.fragment(null)?.build()
        val key = Key(CatalogQuery(row.source, number), url?.toString(), sessions.value[row.source.sessionSite])
        val seed = url?.let { Work(row.id, row.source, number, number, key.url) }
        val request = pending.getOrPut(key) {
            Request(scope.async(start = CoroutineStart.LAZY) {
                val result = try { resolve(key, seed) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
                currentCoroutineContext().ensureActive()
                if (result == null) failures.putIfAbsent(key, now())
                if (failures.size > 512) failures.remove(failures.keys.first())
                result
            })
        }
        request.users++
        try {
            val match = request.result.await() ?: return null
            if (key.session != sessions.value[row.source.sessionSite]) return null
            val keepCover = row.hasCover()
            return row.copy(
                id = match.id, url = match.url ?: row.url,
                title = row.realTitle() ?: match.realTitle() ?: row.title,
                cover = if (keepCover) row.cover else match.cover,
                coverAlternates = if (keepCover) row.coverAlternates else match.coverAlternates,
                releaseDate = row.releaseDate?.takeIf(String::isNotBlank) ?: match.releaseDate,
            )
        } finally {
            if (--request.users == 0) {
                pending.remove(key)
                request.result.cancel()
            }
        }
    }

    private suspend fun resolve(key: Key, seed: Work?): Work? {
        val query = key.query
        fun accepts(work: Work) = work.eligible && work.source == query.source &&
            work.number?.let(::sharedNumber) == query.text && (seed == null || seed.id == work.id)
        fun CatalogPage.match() = works.singleOrNull(::accepts)

        if (seed != null) catalog.cachedDetail(seed)?.takeIf(::accepts)?.let { return it }
        val cached = catalog.cachedList(query)?.match()
        if (cached != null && cached.hasCover() && cached.realTitle() != null) return cached
        if (seed == null && cached != null) catalog.cachedDetail(cached)?.takeIf(::accepts)?.let { return it }
        failures[key]?.let { if (now() - it < 60_000_000_000L) return cached }
        failures.remove(key)
        // A fling can read a cached card immediately, but never queues a whole page of HTTP calls.
        delay(120)
        return network.withPermit {
            val candidate = seed ?: cached ?: catalog.list(query).match() ?: return@withPermit null
            if (candidate.hasCover() && candidate.realTitle() != null) return@withPermit candidate
            if (catalog.external(candidate) == null) return@withPermit cached ?: candidate
            if (seed == null && cached == null) {
                catalog.cachedDetail(candidate)?.takeIf(::accepts)?.let { return@withPermit it }
            }
            val detail = try { catalog.detail(candidate).takeIf(::accepts) }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
            if (detail == null) {
                // A failed detail request must not hide a usable cover from the exact search result.
                currentCoroutineContext().ensureActive()
                failures[key] = now()
            }
            detail ?: cached ?: candidate.takeIf { seed == null }
        }
    }

    private fun Work.hasCover() = SessionBoundary.https(cover)?.let(ProviderParser::mediaAllowed) == true
}
