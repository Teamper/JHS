package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Comment
import io.github.teamper.jhs.model.DetailBatch
import io.github.teamper.jhs.model.RemoteList
import io.github.teamper.jhs.model.CatalogPage
import io.github.teamper.jhs.model.CatalogQuery
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.CatalogService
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
    suspend fun list(query: CatalogQuery, advanced: Boolean = false): CatalogPage
    suspend fun actor(actor: Actor, page: Int = 1, recent: Boolean = false): CatalogPage
    suspend fun reviews(work: Work, page: Int): DetailBatch<Comment>
    suspend fun relatedLists(work: Work, page: Int): DetailBatch<RemoteList>
    suspend fun listWorks(id: String, page: Int): CatalogPage
    suspend fun detail(seed: Work, refresh: Boolean = false): Work
    fun observeCards(works: List<Work>, hideBlocked: Boolean = true): Flow<List<Work>>
    suspend fun preview(work: Work): String?
    fun external(work: Work): HttpUrl?
    fun invalidateSession(site: String)
}

class NetworkCatalogRepository(
    private val service: CatalogService,
    private val overlay: (List<Work>, Boolean) -> Flow<List<Work>>,
    private val detailCapacity: Int = 64,
    private val fetchDetail: suspend (Work) -> Work = service::detail,
) : CatalogRepository {
    // The parser checks the card's identity before allowing its native resources to be submitted.
    private data class DetailKey(val site: String, val work: String, val url: String?, val number: String?, val eligible: Boolean)
    private val lock = Any()
    private val detail = LinkedHashMap<DetailKey, Work>(16, 0.75f, true)
    private val versions = MutableStateFlow(emptyMap<String, Int>())
    override val sessionVersions = versions.asStateFlow()

    override suspend fun list(query: CatalogQuery, advanced: Boolean) =
        inSession(query.source.sessionSite) { service.list(query, advanced) }

    override suspend fun actor(actor: Actor, page: Int, recent: Boolean) =
        inSession(actor.source.sessionSite) { service.actor(actor, page, recent) }

    override suspend fun reviews(work: Work, page: Int) = inSession("javdb") { service.reviews(work, page) }
    override suspend fun relatedLists(work: Work, page: Int) = inSession("javdb") { service.relatedLists(work, page) }
    override suspend fun listWorks(id: String, page: Int) = inSession("javdb") { service.listWorks(id, page) }

    override suspend fun detail(seed: Work, refresh: Boolean): Work {
        if (!seed.source.online) return seed
        val site = seed.source.sessionSite
        val key = DetailKey(site, seed.key, seed.url, seed.number, seed.eligible)
        val version = synchronized(lock) {
            if (!refresh) detail[key]?.let { return it }
            versions.value[site]
        }
        val loaded = fetchDetail(seed)
        currentCoroutineContext().ensureActive()
        return synchronized(lock) {
            if (versions.value[site] != version) throw CancellationException("目录会话已更新")
            detail[key] = loaded
            if (detail.size > detailCapacity) detail.remove(detail.keys.first())
            loaded
        }
    }

    override fun observeCards(works: List<Work>, hideBlocked: Boolean) = overlay(works, hideBlocked)

    override suspend fun preview(work: Work) = inSession(work.source.sessionSite) { service.preview(work) }
    override fun external(work: Work) = service.external(work)

    override fun invalidateSession(site: String) {
        synchronized(lock) {
            detail.keys.removeAll { it.site == site }
            versions.value = versions.value + (site to ((versions.value[site] ?: 0) + 1))
        }
    }

    private suspend fun <T> inSession(site: String, load: suspend () -> T): T {
        val version = versions.value[site]
        val loaded = load()
        if (version != versions.value[site]) throw CancellationException("目录会话已更新")
        return loaded
    }
}
