package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Comment
import io.github.teamper.jhs.model.DetailBatch
import io.github.teamper.jhs.model.RemoteList
import io.github.teamper.jhs.model.CatalogPage
import io.github.teamper.jhs.model.CatalogQuery
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.parsers.sharedNumber
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.HttpUrl

interface CatalogRepository {
    val sessionVersions: StateFlow<Map<String, Int>>
    val libraryCache: LibraryMetadataCache? get() = null
    suspend fun libraryList(query: CatalogQuery, preferredId: String?): CatalogPage = list(query)
    suspend fun libraryDetail(seed: Work): Work = detail(seed, refresh = true)
    suspend fun list(query: CatalogQuery, advanced: Boolean = false): CatalogPage
    /** The last stored first page, without a next page. Never touches the network. */
    suspend fun cachedList(query: CatalogQuery, advanced: Boolean = false): CatalogPage? = null
    suspend fun actor(actor: Actor, page: Int = 1, recent: Boolean = false): CatalogPage
    suspend fun reviews(work: Work, page: Int): DetailBatch<Comment>
    suspend fun relatedLists(work: Work, page: Int): DetailBatch<RemoteList>
    suspend fun listWorks(id: String, page: Int): CatalogPage
    suspend fun detail(seed: Work, refresh: Boolean = false): Work
    /** A stored detail for display only. Null when [detail] can already answer from memory. */
    suspend fun cachedDetail(seed: Work): Work? = null
    fun observeCards(works: List<Work>, hideBlocked: Boolean = true): Flow<List<Work>>
    suspend fun preview(work: Work): String?
    fun external(work: Work): HttpUrl?
    fun invalidateSession(site: String)
    /** Drops stored catalog content, for one session or for all of them, without signalling a session change. */
    suspend fun clearCache(site: String? = null) {}
}

class NetworkCatalogRepository(
    private val service: CatalogService,
    private val overlay: (List<Work>, Boolean) -> Flow<List<Work>>,
    private val detailCapacity: Int = 64,
    private val cache: CatalogCache? = null,
    private val appRouter: JavDbReadRouter?,
    override val libraryCache: LibraryMetadataCache? = null,
    private val fetchDetail: suspend (Work) -> Work = service::detail,
) : CatalogRepository {
    constructor(
        service: CatalogService,
        overlay: (List<Work>, Boolean) -> Flow<List<Work>>,
        detailCapacity: Int = 64,
        cache: CatalogCache? = null,
        fetchDetail: suspend (Work) -> Work = service::detail,
    ) : this(service, overlay, detailCapacity, cache, null, null, fetchDetail)

    // The parser checks the card's identity before allowing its native resources to be submitted.
    private data class DetailKey(val site: String, val work: String, val url: String?, val number: String?, val eligible: Boolean)
    private data class Ticket(val version: Int?, val cacheEpoch: Int)
    private val lock = Any()
    private var cacheEpoch = 0
    private val detail = LinkedHashMap<DetailKey, Work>(16, 0.75f, true)
    private val versions = MutableStateFlow(emptyMap<String, Int>())
    override val sessionVersions = versions.asStateFlow()

    override suspend fun list(query: CatalogQuery, advanced: Boolean) =
        inSession(query.source.sessionSite, store = { site, page ->
            listKey(query, advanced)?.let { cache?.write(site, it, page) }
        }) {
            val web = suspend { service.list(query, advanced) }
            appRouter?.list(query, web) ?: web()
        }

    // Library scans must not evict discovery pages or populate the full detail/resource cache.
    override suspend fun libraryList(query: CatalogQuery, preferredId: String?) = inSession(query.source.sessionSite) {
        val web = suspend { service.list(query) }
        appRouter?.libraryList(query, preferredId, web) ?: web()
    }

    override suspend fun libraryDetail(seed: Work) = inSession(seed.source.sessionSite) { fetchDetail(seed) }

    override suspend fun cachedList(query: CatalogQuery, advanced: Boolean): CatalogPage? =
        listKey(query, advanced)?.let { cached(query.source.sessionSite, it) }

    override suspend fun actor(actor: Actor, page: Int, recent: Boolean) =
        inSession(actor.source.sessionSite) { service.actor(actor, page, recent) }

    override suspend fun reviews(work: Work, page: Int) = inSession("javdb") {
        val web = suspend { service.reviews(work, page) }
        appRouter?.reviews(work, page, web) ?: web()
    }
    override suspend fun relatedLists(work: Work, page: Int) = inSession("javdb") {
        val web = suspend { service.relatedLists(work, page) }
        appRouter?.related(work, page, web) ?: web()
    }
    override suspend fun listWorks(id: String, page: Int) = inSession("javdb") { service.listWorks(id, page) }

    override suspend fun detail(seed: Work, refresh: Boolean): Work {
        if (!seed.source.online) return seed
        val site = seed.source.sessionSite
        val key = DetailKey(site, seed.key, seed.url, seed.number, seed.eligible)
        if (!refresh) synchronized(lock) { detail[key] }?.let { return it }
        return inSession(site, store = { _, loaded ->
            detail[key] = loaded
            if (detail.size > detailCapacity) detail.remove(detail.keys.first())
            if (loaded !== seed) cache?.write(site, key.disk(), CatalogPage(listOf(loaded)))
        }) { appRouter?.detail(seed) { fetchDetail(seed) } ?: fetchDetail(seed) }
    }

    override suspend fun cachedDetail(seed: Work): Work? {
        if (!seed.source.online) return null
        val key = DetailKey(seed.source.sessionSite, seed.key, seed.url, seed.number, seed.eligible)
        if (synchronized(lock) { key in detail }) return null
        // Identity used for matching and submitting always comes from the caller until a fresh load confirms it.
        val stored = cached(key.site, key.disk())?.works?.singleOrNull()?.takeIf { it.key == seed.key } ?: return null
        val number = seed.number
        if (number != null && number != stored.number) {
            val expected = sharedNumber(number) ?: return null
            if (stored.number?.let(::sharedNumber) != expected) return null
        }
        return stored.copy(number = number, displayNumber = seed.displayNumber, eligible = seed.eligible && stored.eligible)
    }

    override fun observeCards(works: List<Work>, hideBlocked: Boolean) = overlay(works, hideBlocked)

    override suspend fun preview(work: Work) = inSession(work.source.sessionSite) { service.preview(work) }
    override fun external(work: Work) = service.external(work)

    override fun invalidateSession(site: String) {
        if (site == "javdb") appRouter?.reset()
        synchronized(lock) {
            detail.keys.removeAll { it.site == site }
            cacheEpoch++
            cache?.clear(site)
            if (site == "javdb") libraryCache?.clear()
            versions.value = versions.value + (site to ((versions.value[site] ?: 0) + 1))
        }
    }

    override suspend fun clearCache(site: String?) {
        synchronized(lock) {
            cacheEpoch++
            detail.keys.removeAll { site == null || it.site == site }
            listOfNotNull(cache?.clear(site), libraryCache?.takeIf { site == null || site == "javdb" }?.clear())
        }.forEach { it.join() }
    }

    private fun ticket(site: String) = synchronized(lock) { Ticket(versions.value[site], cacheEpoch) }

    private suspend fun cached(site: String, key: String): CatalogPage? {
        val store = cache ?: return null
        val ticket = ticket(site)
        return store.read(site, key)?.takeIf { ticket == ticket(site) }
    }

    /** [store] is queued under the lock, so it cannot land after the clearing of a retired session. */
    private suspend fun <T> inSession(site: String, store: (String, T) -> Unit = { _, _ -> }, load: suspend () -> T): T {
        val ticket = ticket(site)
        val loaded = load()
        currentCoroutineContext().ensureActive()
        synchronized(lock) {
            if (ticket.version != versions.value[site]) throw CancellationException("目录会话已更新")
            if (ticket.cacheEpoch == cacheEpoch) store(site, loaded)
        }
        return loaded
    }

    private fun listKey(query: CatalogQuery, advanced: Boolean): String? {
        if (cache == null || query.page != 1 || query.facets) return null
        val url = runCatching { CatalogParser.listUrl(query.copy(tags = query.tags.toSortedMap()), advanced) }.getOrNull()
        return url?.let { "list|${query.source}|$it" }
    }

    private fun DetailKey.disk() = "detail|$work|$url|$number|$eligible"
}
