package io.github.teamper.jhs.data

import android.content.SharedPreferences
import androidx.datastore.preferences.SharedPreferencesMigration
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import java.lang.reflect.Proxy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PreferencesRepositoryTest {
    @get:Rule val files = TemporaryFolder()

    @Test fun sharedPreferencesAndV28DefaultsAreMigratedWithoutReplacingExistingValues() = runTest {
        val legacy = mutableMapOf<String, Any>(
            "theme" to "DARK", "accent" to "CORAL", "glass" to "CLEAR", "compact" to true,
            "autoPage" to false, "autoScan" to true, "privacy" to true, "showOriginalTitle" to false, "autoDav" to true,
        )
        val file = files.root.resolve("migrated.preferences_pb")
        val store = PreferenceDataStoreFactory.create(
            migrations = listOf(SharedPreferencesMigration({ oldPreferences(legacy) })),
            scope = backgroundScope,
            produceFile = { file },
        )
        val repo = DataStorePreferencesRepository(store)
        repo.importV28(buildJsonObject {
            put("theme", "light")
            put("androidTranslateTitle", true)
            put("androidCatalogLayout", "grid")
        })
        val prefs = repo.values.first()
        assertEquals(ThemeMode.DARK, prefs.theme)
        assertEquals(AccentMode.CORAL, prefs.accent)
        assertEquals(GlassMode.CLEAR, prefs.glass)
        assertTrue(prefs.compact)
        assertTrue(prefs.translate)
        assertFalse(prefs.autoPage)
        assertTrue(prefs.autoScan)
        assertTrue(prefs.privacy)
        assertFalse(prefs.showOriginalTitle)
        assertTrue(prefs.autoDav)
        assertTrue(legacy.isEmpty())

        repo.update { it.copy(translate = false) }
        repo.importV28(buildJsonObject { put("androidTranslateTitle", true) })
        assertFalse(repo.values.first().translate)
    }

    @Test fun historyKeepsFifteenNewestQueriesAcrossReopenAndSupportsRemoval() = runTest {
        val file = files.root.resolve("history.preferences_pb")
        val firstJob = Job()
        val first = DataStorePreferencesRepository(PreferenceDataStoreFactory.create(
            scope = CoroutineScope(coroutineContext + firstJob), produceFile = { file },
        ))
        try {
            for (number in 1..17) first.rememberSearch("query $number")
            first.rememberSearch("  Query 4  ")
            first.rememberSearch("  ")
        } finally {
            firstJob.cancelAndJoin()
        }

        val reopened = DataStorePreferencesRepository(PreferenceDataStoreFactory.create(
            scope = backgroundScope, produceFile = { file },
        ))
        val queries = reopened.searches.first()
        assertEquals(15, queries.size)
        assertEquals("Query 4", queries.first())
        assertFalse("query 4" in queries)
        assertFalse("query 1" in queries)
        reopened.forgetSearch("Query 4")
        assertEquals("query 17", reopened.searches.first().first())
        reopened.clearSearches()
        assertTrue(reopened.searches.first().isEmpty())
    }

    private fun oldPreferences(values: MutableMap<String, Any>): SharedPreferences {
        val type = SharedPreferences::class.java
        return type.cast(Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, args ->
            when (method.name) {
                "getAll" -> values.toMap()
                "contains" -> values.containsKey(args[0])
                "edit" -> {
                    val editor = SharedPreferences.Editor::class.java
                    editor.cast(Proxy.newProxyInstance(editor.classLoader, arrayOf(editor)) { proxy, change, keys ->
                        when (change.name) {
                            "clear" -> { values.clear(); proxy }
                            "remove" -> { values.remove(keys[0]); proxy }
                            "commit" -> true
                            else -> error("Unexpected SharedPreferences editor operation " + change.name)
                        }
                    })
                }
                else -> error("Unexpected SharedPreferences read " + method.name)
            }
        })
    }
}
