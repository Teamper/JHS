package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.parsers.CatalogParser
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

@ConsistentCopyVisibility
data class ActorLinkHint internal constructor(
    val id: String, val following: Boolean, val problem: LinkProblem, internal val operation: String,
)
data class ActorLinks(
    val available: Boolean = false, val bound: Boolean = false, val enabled: Boolean = false,
    val hints: List<ActorLinkHint> = emptyList(),
)

internal data class ActorTicket(val session: LinkSession, val id: String, val following: Boolean, val operation: String)

/** Device only. A fresh gesture supersedes earlier intents. Observing hints never sends requests. */
internal class JavDbActorLinkStore(
    private val links: JavDbLinkStore,
    private val followed: suspend (String) -> Boolean,
    private val send: suspend (String, Boolean, suspend (String) -> Boolean) -> Boolean,
) {
    private val store = links.store
    private val sending = MutableStateFlow(emptySet<String>())
    private val writes = Mutex()
    private fun option(account: String) = booleanPreferencesKey("javdb.$account.actors")
    private fun prefix(account: String) = "javdb.actors.$account."
    private fun field(account: String, id: String) = stringPreferencesKey(prefix(account) + id)
    private fun current(prefs: Preferences, session: LinkSession) =
        session.generation == links.generation() && prefs[links.active] == session.account

    val status = combine(store.data, sending) { prefs, busy ->
        val account = prefs[links.active] ?: return@combine ActorLinks(available = true)
        val enabled = prefs[option(account)] == true
        val prefix = prefix(account)
        val hints = if (!enabled) emptyList() else prefs.asMap().mapNotNull { (key, value) ->
            if (!key.name.startsWith(prefix) || value !is String) return@mapNotNull null
            val id = key.name.removePrefix(prefix)
            val parts = value.split('|')
            if (!CatalogParser.siteId.matches(id) || parts.size != 3 || parts[0] in busy) return@mapNotNull null
            val following = parts[1].toBooleanStrictOrNull() ?: return@mapNotNull null
            ActorLinkHint(id, following, LinkProblem.entries.find { it.name == parts[2] } ?: LinkProblem.UNKNOWN, parts[0])
        }
        ActorLinks(true, true, enabled, hints)
    }.distinctUntilChanged()

    suspend fun enable(session: LinkSession, enabled: Boolean) {
        store.edit { prefs ->
            if (!current(prefs, session)) throw CatalogAccessRequired("javdb")
            prefs[option(session.account)] = enabled
            if (!enabled) prefs.asMap().keys.filter { it.name.startsWith(prefix(session.account)) }
                .forEach { prefs.remove(stringPreferencesKey(it.name)) }
        }
    }

    suspend fun stage(session: LinkSession, actor: Actor, following: Boolean): ActorTicket? {
        if (actor.source != Source.JAVDB || !CatalogParser.siteId.matches(actor.id)) return null
        val ticket = ActorTicket(session, actor.id, following, UUID.randomUUID().toString())
        var staged = false
        store.edit { prefs ->
            if (!current(prefs, session) || prefs[option(session.account)] != true) return@edit
            prefs[field(session.account, actor.id)] = "${ticket.operation}|$following|UNKNOWN"
            staged = true
        }
        return ticket.takeIf { staged }
    }

    suspend fun retry(hint: ActorLinkHint) {
        val session = links.session() ?: return
        val raw = store.data.first()[field(session.account, hint.id)] ?: return
        if (raw.substringBefore('|') != hint.operation) return
        if (raw.substringAfter('|').substringBefore('|') != hint.following.toString()) return
        deliver(ActorTicket(session, hint.id, hint.following, raw.substringBefore('|')))
    }

    suspend fun deliver(ticket: ActorTicket) = writes.withLock {
        val (session, id, following, operation) = ticket
        val key = field(session.account, id)
        fun valid(prefs: Preferences) = current(prefs, session) && prefs[option(session.account)] == true &&
            prefs[key]?.substringBefore('|') == operation
        if (!valid(store.data.first())) return@withLock
        sending.update { it + operation }
        try {
            val problem = try {
                if (followed(id) != following) null
                else if (send(id, following) { identity ->
                    links.binding(identity) == session.account && followed(id) == following && valid(store.data.first())
                }) null else LinkProblem.UNKNOWN
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: CatalogAccessRequired) { LinkProblem.LOGIN }
            catch (_: IOException) { LinkProblem.UNKNOWN }
            catch (_: Exception) { LinkProblem.FAILED }
            store.edit { prefs ->
                if (!valid(prefs)) return@edit
                if (problem == null) prefs.remove(key)
                else prefs[key] = "$operation|$following|${problem.name}"
            }
        } finally {
            sending.update { it - operation }
        }
    }
}
