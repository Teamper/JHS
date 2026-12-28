package io.github.teamper.jhs.data

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

private val fc2Number = Regex("FC2-?(?:PPV-?)?([0-9]+)")

fun followNumber(raw: String?): String? {
    val number = normalizeNumber(raw)?.takeIf(::eligibleNumber) ?: return null
    return fc2Number.matchEntire(number)?.let { "FC2-PPV-" + it.groupValues[1] } ?: number
}

// Include snoozed, ignored and rule-hidden entries in the initial baseline too.
internal fun cachedFollowNumbers(actors: JsonElement?): Set<String> = buildSet {
    for (actor in actors.arrayValue()) {
        for (entry in actor.objectValue()["newVideoList"].arrayValue()) {
            val fields = entry.objectValue()
            if (fields["stateEligibility"].objectValue()["eligible"] == JsonPrimitive(false)) continue
            followNumber(entry.stringValue() ?: fields.string("carNum"))?.let(::add)
        }
    }
}

interface FollowReadStore {
    // Null means this build cannot safely interpret or update the local read history.
    val read: Flow<Set<String>?>
    suspend fun markRead(numbers: Set<String>)
}

class DataStoreFollowReads(
    private val store: DataStore<Preferences>,
    private val cached: suspend () -> JsonElement?,
) : FollowReadStore {
    override val read = store.data.map { prefs ->
        if (prefs[version] == VERSION) prefs[readNumbers] else null
    }.distinctUntilChanged()

    // Called after migration and before even the first automatic scan can replace the Room cache.
    suspend fun initialize() = withContext(Dispatchers.IO) {
        store.edit { prefs ->
            if (version in prefs || readNumbers in prefs) return@edit
            val baseline = cachedFollowNumbers(cached())
            if (!fits(baseline)) return@edit
            prefs[readNumbers] = baseline
            prefs[version] = VERSION
        }
        Unit
    }

    override suspend fun markRead(numbers: Set<String>) {
        if (numbers.isEmpty()) return
        withContext(Dispatchers.IO) {
            store.edit { prefs ->
                check(prefs[version] == VERSION)
                val prior = checkNotNull(prefs[readNumbers])
                val marked = numbers.mapNotNull(::followNumber)
                val merged = prior + marked
                if (merged.size == prior.size) return@edit
                // Only evict identities that have left the entire follow cache. Refuse an
                // oversized update atomically instead of making active releases unread again.
                val keep = if (fits(merged)) merged else prior.intersect(cachedFollowNumbers(cached())) + marked
                check(fits(keep))
                prefs[readNumbers] = keep
            }
        }
    }

    private companion object {
        const val VERSION = 1
        val version = intPreferencesKey("followReadVersion")
        val readNumbers = stringSetPreferencesKey("followReadNumbers")
        fun fits(numbers: Set<String>) = numbers.size <= 50_000 && numbers.sumOf { it.length.toLong() } <= 1_000_000L
    }
}
