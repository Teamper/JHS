package io.github.teamper.jhs.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.SharedPreferencesMigration
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences as StoredPreferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStoreFile
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.ThemeMode
import io.github.teamper.jhs.model.arrayValue
import io.github.teamper.jhs.model.bool
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.model.stringValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

interface PreferencesRepository {
    val values: Flow<Preferences>
    val searches: Flow<List<String>>
    suspend fun update(transform: (Preferences) -> Preferences)
    suspend fun rememberSearch(query: String)
    suspend fun forgetSearch(query: String)
    suspend fun clearSearches()
}

fun openPreferences(context: Context, scope: CoroutineScope): DataStore<StoredPreferences> =
    PreferenceDataStoreFactory.create(
        migrations = listOf(SharedPreferencesMigration(context, "jhs-native-preferences")),
        scope = scope,
        produceFile = { context.preferencesDataStoreFile("jhs-native-preferences") },
    )

class DataStorePreferencesRepository(private val store: DataStore<StoredPreferences>) : PreferencesRepository {
    override val values = store.data.map(::decode).distinctUntilChanged()
    override val searches = store.data.map(::searchHistory).distinctUntilChanged()

    override suspend fun update(transform: (Preferences) -> Preferences) {
        store.edit { target ->
            val value = transform(decode(target))
            target[theme] = value.theme.name
            target[accent] = value.accent.name
            target[glass] = value.glass.name
            target[compact] = value.compact
            target[translate] = value.translate
            target[autoPage] = value.autoPage
            target[autoScan] = value.autoScan
            target[privacy] = value.privacy
            target[showOriginal] = value.showOriginalTitle
            target[autoDav] = value.autoDav
            target[dataSaver] = value.dataSaver
            target[disabledSheets] = value.disabledSheets
            target[markCompleted] = value.markCompleted
            target[autoRename115] = value.autoRename115
            target[renameTemplate115] = value.renameTemplate115
            target[stillColumns] = value.stillColumns.takeIf { it in 1..3 } ?: 3
        }
    }

    suspend fun importV28(setting: JsonObject) {
        store.edit { prefs ->
            if (prefs[v28] == true) return@edit
            if (prefs[theme] == null) prefs[theme] = when (setting.string("theme")) {
                "dark" -> ThemeMode.DARK.name
                "light" -> ThemeMode.LIGHT.name
                else -> ThemeMode.SYSTEM.name
            }
            if (prefs[translate] == null) prefs[translate] = setting.bool("androidTranslateTitle")
            if (prefs[compact] == null) prefs[compact] = setting.string("androidCatalogLayout") in setOf("dense", "list")
            prefs[v28] = true
        }
    }

    override suspend fun rememberSearch(query: String) {
        val value = query.trim().take(200)
        if (value.isBlank()) return
        store.edit { it[history] = encodeSearches(listOf(value) + searchHistory(it).filterNot { prior -> prior.equals(value, ignoreCase = true) }) }
    }

    override suspend fun forgetSearch(query: String) {
        store.edit { it[history] = encodeSearches(searchHistory(it).filterNot { prior -> prior == query }) }
    }

    override suspend fun clearSearches() { store.edit { it.remove(history) } }

    private fun decode(stored: StoredPreferences) = Preferences(
        theme = stored.readEnum(theme, ThemeMode.SYSTEM),
        accent = stored.readEnum(accent, AccentMode.INDIGO),
        glass = stored.readEnum(glass, GlassMode.AUTO),
        compact = stored[compact] ?: false,
        translate = stored[translate] ?: false,
        autoPage = stored[autoPage] ?: true,
        autoScan = stored[autoScan] ?: false,
        privacy = stored[privacy] ?: false,
        showOriginalTitle = stored[showOriginal] ?: true,
        autoDav = stored[autoDav] ?: false,
        dataSaver = stored[dataSaver] ?: false,
        disabledSheets = stored[disabledSheets].orEmpty(),
        markCompleted = stored[markCompleted] ?: false,
        autoRename115 = stored[autoRename115] ?: false,
        renameTemplate115 = stored[renameTemplate115].orEmpty(),
        stillColumns = stored[stillColumns]?.takeIf { it in 1..3 } ?: 3,
    )

    private fun searchHistory(value: StoredPreferences): List<String> =
        value[history]?.let(Json::parseToJsonElement).arrayValue().mapNotNull { it.stringValue() }

    private fun encodeSearches(items: List<String>) = JsonArray(items.take(15).map(::JsonPrimitive)).toString()

    private inline fun <reified E : Enum<E>> StoredPreferences.readEnum(key: StoredPreferences.Key<String>, fallback: E): E =
        enumValues<E>().firstOrNull { it.name == this[key] } ?: fallback

    private companion object {
        val theme = stringPreferencesKey("theme")
        val accent = stringPreferencesKey("accent")
        val glass = stringPreferencesKey("glass")
        val compact = booleanPreferencesKey("compact")
        val translate = booleanPreferencesKey("translate")
        val autoPage = booleanPreferencesKey("autoPage")
        val autoScan = booleanPreferencesKey("autoScan")
        val privacy = booleanPreferencesKey("privacy")
        val showOriginal = booleanPreferencesKey("showOriginalTitle")
        val autoDav = booleanPreferencesKey("autoDav")
        val dataSaver = booleanPreferencesKey("detailDataSaver")
        val disabledSheets = stringSetPreferencesKey("disabledSheetSources")
        val markCompleted = booleanPreferencesKey("markCompletedDownloads")
        val autoRename115 = booleanPreferencesKey("autoRename115")
        val renameTemplate115 = stringPreferencesKey("oneOneFiveRenameTemplate")
        val stillColumns = intPreferencesKey("detailStillColumns")
        val v28 = booleanPreferencesKey("v28UiImported")
        val history = stringPreferencesKey("searchHistory")
    }
}
