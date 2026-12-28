package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.JavDbTabs
import io.github.teamper.jhs.parsers.sharedNumber
import io.github.teamper.jhs.session.AppFailure
import io.github.teamper.jhs.session.JavDbAppException
import io.github.teamper.jhs.session.JavDbAppReader
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

fun javDbAppEnabled(setting: JsonElement?): Boolean {
    val value = setting.objectValue()["enableJavDbApp"] as? JsonPrimitive
    return value?.content?.trim()?.lowercase() !in setOf("no", "false", "off", "0")
}

class JavDbReadRouter(
    reader: JavDbAppReader,
    private val enabled: suspend () -> Boolean,
    private val invalidate: () -> Unit = {},
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private val app = JavDbAppCatalog(reader)
    private enum class Capability { RELATED, REVIEWS, RESOLVE, DETAIL, MAGNETS }
    private class Gate(var until: Long? = null, var probing: Boolean = false, var malformed: Int = 0) {
        fun blocked(time: Long) = probing || until?.let { it > time } == true
    }
    private var global = Gate()
    private val gates = mutableMapOf<Capability, Gate>()

    internal fun reset() {
        synchronized(gates) {
            gates.clear()
            global = Gate()
        }
        invalidate()
    }

    /** Only one caller probes an expired cooldown. Cancellation never counts as an App failure. */
    private suspend fun <T> attempt(capability: Capability, load: suspend () -> T): T? {
        currentCoroutineContext().ensureActive()
        if (!enabled()) return null
        val local: Gate
        val probes = synchronized(gates) {
            local = gates.getOrPut(capability) { Gate() }
            val time = now()
            if (global.blocked(time) || local.blocked(time)) return null
            listOf(global, local).filter { it.until != null }.onEach { it.probing = true }
        }
        var failure: AppFailure? = null
        try {
            val result = try { load() }
            catch (error: IOException) {
                failure = (error as? JavDbAppException)?.reason ?: AppFailure.NETWORK
                null
            }
            currentCoroutineContext().ensureActive()
            synchronized(gates) {
                if (local !== gates[capability]) throw CancellationException("JavDB App 会话已更新")
                probes.forEach { it.until = null }
                local.malformed = if (failure == AppFailure.MALFORMED) local.malformed + 1 else 0
                when {
                    failure == AppFailure.UPGRADE_REQUIRED || failure == AppFailure.PROTOCOL_REJECTED -> global.until = now() + 300_000
                    failure == AppFailure.RATE_LIMITED -> local.until = now() + 30_000
                    local.malformed >= 3 -> local.until = now() + 300_000
                }
            }
            return result
        } finally {
            synchronized(gates) { probes.forEach { it.probing = false } }
        }
    }

    internal suspend fun related(work: Work, page: Int, web: suspend () -> DetailBatch<RemoteList>): DetailBatch<RemoteList> {
        require(JavDbTabs.supports(work) && page in 1..9999)
        return attempt(Capability.RELATED) { app.listRelated(work.id, page) } ?: web()
    }

    internal suspend fun reviews(work: Work, page: Int, web: suspend () -> DetailBatch<Comment>): DetailBatch<Comment> {
        require(JavDbTabs.supports(work) && page in 1..9999)
        return attempt(Capability.REVIEWS) { app.listReviews(work.id, page) } ?: web()
    }

    private suspend fun <T : Any> webFirst(web: suspend () -> T, supplement: suspend (T?) -> T?): T {
        val original = try { web() }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            return supplement(null) ?: throw error
        }
        currentCoroutineContext().ensureActive()
        return supplement(original) ?: original
    }

    private suspend fun byNumber(seed: Work): Work? {
        val number = seed.number?.let(::sharedNumber) ?: return null
        val id = attempt(Capability.RESOLVE) { app.resolveMovie(number) } ?: return null
        return attempt(Capability.DETAIL) { app.getDetail(seed, id) }
    }

    internal suspend fun list(query: CatalogQuery, web: suspend () -> CatalogPage): CatalogPage {
        val number = sharedNumber(query.text)
        if (number == null || !query.source.online || query.actorSearch || query.page != 1 || query.facets ||
            query.ranking != null || query.tags.isNotEmpty() || query.source == Source.FC2 && !number.startsWith("FC2-")) return web()
        return webFirst(web) { page ->
            if (page != null && (page.works.isNotEmpty() || page.nextPage != null)) return@webFirst page
            val source = if (number.startsWith("FC2-")) Source.FC2 else query.source
            byNumber(Work(number, source, number, number))?.let { CatalogPage(listOf(it)) }
        }
    }

    /** A nonempty, fuzzy web page is useful in Discover but can still be a library miss. */
    internal suspend fun libraryList(query: CatalogQuery, preferredId: String?, web: suspend () -> CatalogPage): CatalogPage {
        require(query.source.online && sharedNumber(query.text) == query.text)
        return webFirst(web) { page ->
            val works = page?.works.orEmpty()
            if (works.any { it.matchesLibrary(query) && it.libraryCovers().isNotEmpty() }) return@webFirst page
            val cards = attempt(Capability.RESOLVE) { app.libraryCards(query) } ?: return@webFirst null
            val best = cards.bestLibraryCard(query, preferredId) ?: return@webFirst null
            val detail = if (best.url != null && !best.completeCard()) {
                attempt(Capability.DETAIL) { app.getDetail(best, best.id) }
            } else null
            CatalogPage(works + cards + listOfNotNull(detail))
        }
    }

    internal suspend fun detail(seed: Work, web: suspend () -> Work): Work {
        if (!seed.source.online || seed.ratingOnly) return web()
        // A local record without a link uses its number as a placeholder ID.
        val native = if (seed.url != null) {
            if (!JavDbTabs.supports(seed)) return web()
            true
        } else seed.source == Source.JAVDB && seed.id != "search" && seed.id != seed.number && CatalogParser.siteId.matches(seed.id)
        return webFirst(web) { loaded ->
            // Never resolve a conflicting HTML identity into a submittable work.
            val webNumber = loaded?.number
            if (webNumber != null && seed.number != null && webNumber != seed.number) return@webFirst loaded
            val missing = loaded == null || loaded === seed || loaded.number == null || loaded.title.isBlank()
            if (!missing && (!loaded.eligible || loaded.magnets.isNotEmpty())) return@webFirst loaded
            // Verify the App's ID and number before attaching any native resources.
            val verified = if (native) attempt(Capability.DETAIL) { app.getDetail(seed, seed.id) } else byNumber(seed)
            if (verified == null) return@webFirst loaded
            if (webNumber != null && codeKey(webNumber) != verified.number?.let(::codeKey)) return@webFirst loaded
            val work = if (missing) verified else loaded
            if (!work.eligible || work.magnets.isNotEmpty()) return@webFirst work
            val magnets = attempt(Capability.MAGNETS) { app.listMagnets(verified.id) }
            if (magnets.isNullOrEmpty()) work else work.copy(magnets = magnets, subtitle = work.subtitle || magnets.any(Magnet::subtitle))
        }
    }
}
