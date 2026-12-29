package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.StateService
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.JavDbActions
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.*

data class ScanFailure(val actor: Actor, val reason: String)

data class ScanProgress(
    val running: Boolean = false,
    val total: Int = 0,
    val completed: Int = 0,
    val currentActorName: String? = null,
    val failures: Map<String, ScanFailure> = emptyMap(),
)

interface FollowRepository {
    val actors: Flow<List<Actor>>
    val updates: Flow<List<FollowWork>>
    val scanProgress: StateFlow<ScanProgress>
    val actorLinks: Flow<ActorLinks> get() = flowOf(ActorLinks())
    suspend fun enableActorLink(enabled: Boolean) { throw CatalogAccessRequired("javdb") }
    suspend fun importActors(report: (Int, Int) -> Unit): Int = throw CatalogAccessRequired("javdb")
    suspend fun retryActorLink(hint: ActorLinkHint) {}
    suspend fun follow(actor: Actor, enabled: Boolean)
    fun scan(actor: Actor? = null)
    fun cancelScan()
}

@OptIn(ExperimentalCoroutinesApi::class)
class RoomFollowRepository(
    store: LibraryStore,
    private val state: StateService,
    library: LibraryRepository,
    catalog: CatalogRepository,
    private val scope: CoroutineScope,
    private val javDb: JavDbActions? = null,
) : FollowRepository {
    private val followed = store.observeDomain("favorite_actresses").map { it.arrayValue() }.distinctUntilChanged()
    override val actors = followed.map { rows -> rows.mapNotNull { actor(it.objectValue()) } }.distinctUntilChanged().flowOn(Dispatchers.Default)
    private val scanner = FollowScanner(scope, actors, { catalog.actor(it, recent = true).works }, state::cacheNewVideos)
    override val scanProgress = scanner.progress
    override val updates = store.observeDomains("favorite_actresses", "new_video_decisions").flatMapLatest { storage ->
        val decisions = storage["new_video_decisions"].objectValue()
        val candidates = storage["favorite_actresses"].arrayValue().flatMap { value ->
            val row = value.objectValue()
            val person = actor(row) ?: return@flatMap emptyList()
            row["newVideoList"].arrayValue().mapNotNull { entry ->
                val fields = entry as? JsonObject ?: buildJsonObject { entry.stringValue()?.let { put("carNum", it) } }
                val work = savedWork(fields)
                if (work.number == null) return@mapNotNull null
                FollowWork(work.copy(actorNames = (work.actorNames + person.name).distinct()), person)
            }
        }

        library.observeOverlay(candidates.map(FollowWork::work), hideBlocked = false).flatMapLatest { works ->
            val entries = candidates.zip(works) { candidate, work -> candidate.copy(work = work) }
            dispositions(entries, decisions)
        }
    }.distinctUntilChanged().flowOn(Dispatchers.Default)

    private val links = library.javDbLinks
    private val changes = Mutex()
    private val remote = if (links == null || javDb == null) null else JavDbActorLinkStore(links,
        { key -> actors.first().any { it.key == key } }, javDb::changeActor)
    override val actorLinks = remote?.status ?: flowOf(ActorLinks())

    override suspend fun enableActorLink(enabled: Boolean) {
        val session = links?.session() ?: throw CatalogAccessRequired("javdb")
        if (enabled && links.binding(requireNotNull(javDb).account().identity) != session.account)
            throw CatalogAccessRequired("javdb")
        requireNotNull(remote).enable(session, enabled)
    }

    override suspend fun importActors(report: (Int, Int) -> Unit): Int =
        JavDbLibraryImport(requireNotNull(javDb).reader, requireNotNull(links), state).actors(report)

    override suspend fun retryActorLink(hint: ActorLinkHint) { remote?.retry(hint) }

    override suspend fun follow(actor: Actor, enabled: Boolean) = changes.withLock {
        // Bind the gesture before the Room write. A failed device journal must not block a local follow.
        val session = try {
            if (remote != null && actor.source == Source.JAVDB) links?.session() else null
        } catch (_: IOException) { null }
        state.follow(actor, enabled)
        if (session != null && remote != null) {
            val ticket = remote.stage(session, actor, enabled)
            if (ticket != null) scope.launch {
                try { remote.deliver(ticket) }
                catch (_: IOException) { /* The staged intent remains available for explicit retry. */ }
            }
        }
    }
    override fun scan(actor: Actor?) = scanner.start(actor)
    override fun cancelScan() = scanner.cancel()

    private fun actor(row: JsonObject): Actor? {
        val key = (row["starId"] as? JsonPrimitive)?.contentOrNull ?: return null
        val bus = key.startsWith("javbus:") || row.string("url")?.contains("javbus") == true
        val id = key.removePrefix("javbus:")
        if (!CatalogParser.siteId.matches(id)) return null
        val profile = row["actressProfile"].objectValue()
        val height = profile.string("height")?.let { Regex("[0-9]{3}").find(it)?.value?.toIntOrNull() }
        val cup = profile.string("braSize")?.uppercase()?.firstOrNull { it in 'A'..'K' }?.toString()
        return Actor(id, row.string("name") ?: id, if (bus) Source.JAVBUS else Source.JAVDB,
            row.string("coverUrl"), row.string("actressType"),
            height ?: row.number("jhsNativeHeightCm")?.toInt(), cup ?: row.string("jhsNativeCup"))
    }

    private fun dispositions(works: List<FollowWork>, decisions: JsonObject): Flow<List<FollowWork>> = flow {
        val ordered = works.sortedByDescending { it.work.releaseDate }
        while (true) {
            val now = Instant.now()
            var next: Instant? = null
            emit(ordered.map { entry ->
                val decision = decisions[entry.work.number].objectValue()
                val (disposition, resume) = followDisposition(entry.work, decision, now)
                if (resume != null && next?.let { resume < it } != false) next = resume
                entry.copy(disposition = disposition)
            })
            val remaining = Duration.between(Instant.now(), next ?: break).coerceAtMost(Duration.ofDays(7))
            delay(remaining.toMillis().coerceAtLeast(1))
        }
    }
}

internal fun followDisposition(work: Work, decision: JsonObject, now: Instant): Pair<FollowDisposition, Instant?> {
    when (decision.string("action")) {
        "ignored", "dismissed" -> return FollowDisposition.IGNORED to null
        "snoozed" -> {
            // A legacy snooze without a deadline is open-ended, as on the web.
            val raw = decision.string("until")
            if (raw.isNullOrBlank()) return FollowDisposition.SNOOZED to null
            val resume = runCatching { Instant.parse(raw) }.getOrNull()
            if (resume != null && resume > now) return FollowDisposition.SNOOZED to resume
        }
    }
    return (if (work.flags == 0) FollowDisposition.PENDING else FollowDisposition.HANDLED) to null
}

internal class FollowScanner(
    private val scope: CoroutineScope,
    private val actors: Flow<List<Actor>>,
    private val fetch: suspend (Actor) -> List<Work>,
    private val save: suspend (Actor, List<Work>) -> Unit,
) {
    private val lock = Any()
    private val state = MutableStateFlow(ScanProgress())
    val progress = state.asStateFlow()
    private var job: Job? = null

    fun start(retry: Actor?) {
        synchronized(lock) {
            if (job?.isCompleted == false) return
            val next = scope.launch(start = CoroutineStart.LAZY) { run(retry) }
            job = next
            next.start()
        }
    }

    fun cancel() { synchronized(lock) { job?.cancel() } }

    private suspend fun run(retry: Actor?) {
        val old = state.value.failures
        state.value = ScanProgress(running = true, failures = old)
        try {
            val followed = actors.first().filter { it.source.online }
            val candidates = if (retry == null) followed else followed.filter { it.key == retry.key }
            val followedKeys = followed.map(Actor::key).toSet()
            state.value = state.value.copy(total = candidates.size, failures = old.filterKeys { it in followedKeys })
            val slots = Semaphore(3)
            val active = linkedMapOf<String, String>()
            coroutineScope {
                for (actor in candidates) launch {
                    slots.withPermit {
                        synchronized(lock) {
                            active[actor.key] = actor.name
                            state.value = state.value.copy(currentActorName = active.values.first())
                        }
                        val failure = try {
                            val works = fetch(actor)
                            currentCoroutineContext().ensureActive()
                            save(actor, works)
                            null
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (error: Exception) {
                            val reason = if (error is CatalogAccessRequired) "请完成官方来源登录或验证。" else "读取失败，请重试。"
                            ScanFailure(actor, reason)
                        }
                        synchronized(lock) {
                            active.remove(actor.key)
                            val current = state.value
                            val failures = if (failure == null) current.failures - actor.key
                                else current.failures + (actor.key to failure)
                            state.value = current.copy(completed = current.completed + 1,
                                currentActorName = active.values.firstOrNull(), failures = failures)
                        }
                    }
                }
            }
        } finally {
            state.value = state.value.copy(running = false, currentActorName = null)
        }
    }
}
