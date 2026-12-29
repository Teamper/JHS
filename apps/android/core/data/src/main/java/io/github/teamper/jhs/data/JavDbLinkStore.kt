package io.github.teamper.jhs.data

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.JavDbTabs
import io.github.teamper.jhs.parsers.JavDbRepository
import io.github.teamper.jhs.parsers.ProtectedReview
import io.github.teamper.jhs.parsers.ReviewChange
import io.github.teamper.jhs.sync.sha256
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class AccountLinks(val bound: Boolean = false, val favorite: Boolean = false, val watched: Boolean = false)
enum class LinkProblem { RATING, LOGIN, FAILED, UNKNOWN }
data class LinkHint(val status: Status, val problem: LinkProblem, val removing: Boolean = false)
class LinkSession internal constructor(
    internal val account: String, internal val generation: Int, internal val enabled: Set<Status>,
)
class LinkTicket internal constructor(
    internal val session: LinkSession, val status: Status, internal val key: String, internal val id: String,
    internal val change: ReviewChange, internal val score: Int?,
)

/**
 * Device-only intent journal. Only a direct gesture can stage a ticket. Reading the journal
 * (including after process death) never dispatches a request. No cookies, forms or ratings are stored.
 */
class JavDbLinkStore(
    internal val store: DataStore<Preferences>,
    internal val generation: () -> Int = { 0 },
    private val latest: suspend (Work) -> Work? = { it },
    private val send: suspend (Work, Boolean, Int?, ReviewChange, suspend (String) -> Boolean) -> Boolean,
) {
    constructor(store: DataStore<Preferences>, mark: suspend (Work, Boolean, Int?, suspend (String) -> Boolean) -> Boolean) :
        this(store, send = { work, watched, score, change, authorize ->
            require(change == ReviewChange.MARK || change == ReviewChange.SAVE_RATED)
            mark(work, watched, score, authorize)
        })

    internal val active = stringPreferencesKey("javdb.activeBinding")
    private val sending = MutableStateFlow(emptyMap<String, String>())
    private val lock = Mutex()
    internal fun binding(identity: String) = sha256("javdb-link-v1|" + identity)
    private fun option(account: String, status: Status) = booleanPreferencesKey("javdb.$account." + status.key)
    private fun key(account: String, work: Work, status: Status) =
        "javdb.intent.$account." + status.key + "." + sha256(work.id + "|" + work.number)

    private fun keys(account: String, work: Work, status: Status) =
        work.number?.let(::libraryNumberAliases).orEmpty().map { key(account, work.copy(number = it), status) }

    private fun pending(prefs: Preferences, account: String, work: Work, status: Status) =
        keys(account, work, status).singleOrNull { prefs[stringPreferencesKey(it)] != null }

    suspend fun session(): LinkSession? {
        val version = generation()
        val prefs = store.data.first()
        val account = prefs[active] ?: return null
        val enabled = setOf(Status.FAVORITE, Status.WATCHED).filterTo(mutableSetOf()) { prefs[option(account, it)] == true }
        return LinkSession(account, version, enabled)
    }

    suspend fun matches(identity: String) = store.data.first()[active] == binding(identity)

    internal suspend fun enabled(session: LinkSession, status: Status): Boolean {
        if (status !in session.enabled) return false
        val prefs = store.data.first()
        return session.generation == generation() && prefs[active] == session.account && prefs[option(session.account, status)] == true
    }

    val options = store.data.map { prefs ->
        val account = prefs[active] ?: return@map AccountLinks()
        AccountLinks(true, prefs[option(account, Status.FAVORITE)] == true, prefs[option(account, Status.WATCHED)] == true)
    }.distinctUntilChanged()

    suspend fun bind(identity: String) {
        val account = binding(identity)
        store.edit { prefs ->
            prefs[active] = account
            // After an explicit login the next action is a manual check. Never replay on account change.
            for ((field, value) in prefs.asMap().toMap()) {
                if (field.name.startsWith("javdb.intent.$account.") && value is String && value.endsWith("|LOGIN"))
                    prefs[stringPreferencesKey(field.name)] = value.substringBeforeLast('|') + "|UNKNOWN"
            }
        }
    }
    suspend fun detach() { store.edit { it.remove(active) } }

    suspend fun enable(identity: String, status: Status, enabled: Boolean) {
        require(status == Status.FAVORITE || status == Status.WATCHED)
        val account = binding(identity)
        store.edit { prefs ->
            check(prefs[active] == account) { "请重新检测当前 JavDB 账号。" }
            prefs[option(account, status)] = enabled
            if (!enabled) prefs.asMap().keys.map { it.name }.filter { it.startsWith("javdb.intent.$account." + status.key + ".") }
                .forEach { prefs.remove(stringPreferencesKey(it)) }
        }
    }

    fun hints(work: Work) = combine(store.data, sending) { prefs, busy ->
        val account = prefs[active] ?: return@combine emptyList()
        listOf(Status.WATCHED, Status.FAVORITE).mapNotNull { status ->
            if (prefs[option(account, status)] != true) return@mapNotNull null
            val key = pending(prefs, account, work, status) ?: return@mapNotNull null
            if (key in busy) return@mapNotNull null
            val raw = prefs[stringPreferencesKey(key)] ?: return@mapNotNull null
            val problem = LinkProblem.entries.find { it.name == raw.substringAfterLast('|') } ?: LinkProblem.UNKNOWN
            LinkHint(status, problem, raw.substringAfter('|').substringBefore('|') == ReviewChange.REMOVE.name)
        }
    }.distinctUntilChanged()

    suspend fun stage(work: Work, status: Status, enabled: Boolean, operation: String): LinkTicket? {
        return stage(work, status, if (enabled) ReviewChange.MARK else ReviewChange.REMOVE, operation, session() ?: return null)
    }

    suspend fun stage(work: Work, status: Status, change: ReviewChange, operation: String, session: LinkSession): LinkTicket? {
        if (!work.eligible || !JavDbTabs.supports(work) || status !in session.enabled) return null
        if (change == ReviewChange.RATE && (status != Status.WATCHED || work.flags and status.bit == 0)) return null
        var ticket: LinkTicket? = null
        store.edit { prefs ->
            val account = prefs[active] ?: return@edit
            if (account != session.account || generation() != session.generation) return@edit
            if (prefs[option(account, status)] != true) return@edit
            val name = key(account, work, status)
            val field = stringPreferencesKey(name)
            val prior = pending(prefs, account, work, status)?.let { prefs[stringPreferencesKey(it)] }
            // An explicit gesture supersedes any earlier spelling of this same FC2 work.
            keys(account, work, status).filterNot { it == name }.forEach { prefs.remove(stringPreferencesKey(it)) }
            val pendingMark = prior != null && intent(prior) in setOf(ReviewChange.MARK, ReviewChange.SAVE_RATED)
            if (change == ReviewChange.REMOVE && pendingMark && prior.endsWith("|RATING") ||
                change == ReviewChange.RATE && work.personalRating == null && !pendingMark) {
                prefs.remove(field)
                sending.update { it - name }
                return@edit
            }
            val action = if (change == ReviewChange.RATE && pendingMark) ReviewChange.SAVE_RATED else change
            val needsRating = status == Status.WATCHED && action != ReviewChange.REMOVE
            val missing = needsRating && work.personalRating == null
            prefs[field] = operation + "|" + action.name + "|" + if (missing) LinkProblem.RATING.name else LinkProblem.UNKNOWN.name
            if (!missing) {
                ticket = LinkTicket(session, status, name, operation, action, work.personalRating.takeIf { needsRating })
                sending.update { it + (name to operation) }
            } else sending.update { it - name }
        }
        return ticket
    }

    private fun intent(raw: String): ReviewChange {
        val fields = raw.split('|')
        // Legacy tickets only represented an added mark.
        require(fields.size in 2..3 && fields.last() in LinkProblem.entries.map { it.name })
        return if (fields.size == 2) ReviewChange.MARK else ReviewChange.valueOf(fields[1])
    }

    suspend fun retry(work: Work, status: Status) {
        if (!work.eligible || !JavDbTabs.supports(work)) return
        val session = session() ?: return
        val prefs = store.data.first()
        val name = pending(prefs, session.account, work, status) ?: return
        val raw = prefs[stringPreferencesKey(name)] ?: return
        val change = intent(raw)
        val score = work.personalRating.takeIf { status == Status.WATCHED && change != ReviewChange.REMOVE }
        deliver(LinkTicket(session, status, name, raw.substringBefore('|'), change, score), work)
    }

    fun release(ticket: LinkTicket) { sending.update { if (it[ticket.key] == ticket.id) it - ticket.key else it } }

    // Unrated marks have no delivery ticket. Undo must also retire their device-only hints.
    suspend fun discard(operation: String) {
        store.edit { prefs ->
            val keys = prefs.asMap().filter { (field, value) ->
                field.name.startsWith("javdb.intent.") && value is String && value.substringBefore('|') == operation
            }.keys
            keys.forEach { prefs.remove(stringPreferencesKey(it.name)) }
        }
    }

    suspend fun deliver(ticket: LinkTicket, work: Work?) {
        val field = stringPreferencesKey(ticket.key)
        val account = ticket.session.account
        fun current(prefs: Preferences) = generation() == ticket.session.generation && prefs[active] == account &&
            prefs[option(account, ticket.status)] == true &&
            prefs[field]?.substringBefore('|') == ticket.id
        val watched = ticket.status == Status.WATCHED
        val remove = ticket.change == ReviewChange.REMOVE
        fun consistent(item: Work?) = item != null && item.eligible && JavDbTabs.supports(item) &&
            ticket.key in keys(account, item, ticket.status) && (item.flags and ticket.status.bit == 0) == remove &&
            (remove || !watched || item.personalRating == ticket.score)
        sending.update { if (ticket.key in it) it else it + (ticket.key to ticket.id) }
        try {
            lock.withLock {
                if (!current(store.data.first())) return
                var protected = false
                val problem = when {
                    work == null || !consistent(work) || !consistent(latest(work)) -> null
                    watched && !remove && ticket.score == null -> LinkProblem.RATING
                    else -> try {
                        val sent = send(work, watched, ticket.score, ticket.change) { identity ->
                            binding(identity) == account && consistent(latest(work)) && current(store.data.first())
                        }
                        if (sent) null else LinkProblem.UNKNOWN
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (_: ProtectedReview) { protected = true; null }
                    catch (_: CatalogAccessRequired) { LinkProblem.LOGIN }
                    catch (_: java.io.IOException) { LinkProblem.UNKNOWN }
                    catch (_: Exception) { LinkProblem.FAILED }
                }
                store.edit {
                    if (current(it)) {
                        if (problem == null) it.remove(field)
                        else it[field] = ticket.id + "|" + ticket.change.name + "|" + problem.name
                    }
                }
                if (protected) throw ProtectedReview()
            }
        } finally { release(ticket) }
    }
}

/** Only a verified, explicitly confirmed site action can flow in the opposite direction. */
class LinkedJavDbRepository(
    private val site: JavDbRepository,
    private val links: JavDbLinkStore,
    private val merge: suspend (Work, Status, Int?, suspend () -> Boolean) -> Boolean,
) : JavDbRepository by site {
    override suspend fun review(work: Work, watched: Boolean, score: Int?, authorize: suspend (String) -> Boolean): Boolean {
        val status = if (watched) Status.WATCHED else Status.FAVORITE
        val version = links.generation()
        val session = links.session()
        val linked = session != null && status in session.enabled
        val verified = site.review(work, watched, score) { identity ->
            authorize(identity) && (session == null || links.matches(identity) && (!linked || links.enabled(session, status))) &&
                links.generation() == version
        }
        if (!verified || session == null || !linked) return verified
        return merge(work, status, score.takeIf { watched }) { links.enabled(session, status) }
    }
}
