package io.github.teamper.jhs.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Status
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LibraryShelfStoreTest {
    @get:Rule val files = TemporaryFolder()
    private val weekend = SmartView(label = "周末", query = LibraryQuery(
        text = "北岸", collection = "1234abcd-2345-4789-89ab-0123456789ab",
        flags = Status.FAVORITE.bit or Status.DOWNLOADED.bit,
        excludedFlags = Status.WATCHED.bit or Status.BLOCKED.bit, rated = true, sort = LibrarySort.RELEASE,
    ))
    private val later = SmartView(label = "稍后", query = LibraryQuery(unrated = true, sort = LibrarySort.NUMBER))
    private val ordered = listOf(LibraryCategory.ALL, weekend) + LibraryCategory.entries.drop(1).reversed() + later

    @Test fun orderIdsAndExactFiltersSurviveColdStartAndOtherPreferenceWrites() = runTest {
        val file = files.root.resolve("views.preferences_pb")
        val job = Job()
        try {
            val store = PreferenceDataStoreFactory.create(scope = CoroutineScope(coroutineContext + job)) { file }
            val repo = LibraryShelfStore(store)
            val before = repo.values.first()
            assertEquals(LibraryCategory.entries, before.tabs)
            DataStorePreferencesRepository(store).rememberSearch("片库")
            repo.save(before, ordered)
            DataStorePreferencesRepository(store).update { it.copy(compact = true) }
            assertTrue(runCatching { repo.save(before, LibraryCategory.entries) }.isFailure)
        } finally { job.cancelAndJoin() }
        val reopened = PreferenceDataStoreFactory.create(scope = backgroundScope) { file }
        assertEquals(LibraryShelves(ordered), LibraryShelfStore(reopened).values.first())
        assertEquals(listOf("片库"), DataStorePreferencesRepository(reopened).searches.first())
        assertTrue(DataStorePreferencesRepository(reopened).values.first().compact)
    }

    @Test fun unsupportedDamagedAndPartialQueriesCannotBeAppliedOrOverwritten() = runTest {
        val store = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("broken.preferences_pb") }
        val repo = LibraryShelfStore(store)
        val key = stringPreferencesKey("libraryShelves")
        repo.save(LibraryShelves(), ordered)
        val valid = requireNotNull(store.data.first()[key])
        for (broken in listOf(
            valid.replace("\"version\":1", "\"version\":2"), valid.dropLast(1),
            valid.replace("\"excludedFlags\":12,", ""), valid.replace("\"excludedFlags\":12", "\"excludedFlags\":1"),
            valid.replace("\"collection\":null,", ""), valid.replace("RELEASE", "FUTURE"), valid.replace("rated\"", "other\""),
            valid.replace("\"flags\":3", "\"flags\":16"), valid.replace("\"ALL\"", "\"FAVORITE\""),
            valid.replace(weekend.id, later.id), valid.replace(weekend.query.collection!!, "../invalid"),
        )) {
            assertNotEquals(valid, broken)
            store.edit { it[key] = broken }
            val snapshot = repo.values.first()
            assertNotNull(snapshot.error)
            assertEquals(LibraryCategory.entries, snapshot.tabs)
            assertTrue(runCatching { repo.save(snapshot, ordered) }.isFailure)
            assertTrue(runCatching { repo.save(LibraryShelves(), ordered) }.isFailure)
            assertEquals(broken, store.data.first()[key])
        }
        store.edit { it[key] = valid }
        assertEquals(LibraryShelves(ordered), repo.values.first())
    }

    @Test fun invalidDraftsCannotPartlyChangeAnExistingLayout() = runTest {
        val store = PreferenceDataStoreFactory.create(scope = backgroundScope) { files.root.resolve("draft.preferences_pb") }
        val repo = LibraryShelfStore(store)
        repo.save(LibraryShelves(), ordered)
        val before = repo.values.first()
        for (invalid in listOf(
            ordered.drop(1), ordered - LibraryCategory.TO_DOWNLOAD, ordered + weekend,
            ordered + SmartView(label = "全部", query = LibraryQuery()),
            ordered + SmartView(label = " ", query = LibraryQuery()),
            ordered + SmartView(label = "日期", query = LibraryQuery(rated = true, unrated = true)),
            ordered + SmartView(label = "分页", query = LibraryQuery(offset = 60, limit = 120)),
            ordered + SmartView(label = "冲突", query = LibraryQuery(flags = 3, excludedFlags = 1)),
        )) {
            assertTrue(runCatching { repo.save(before, invalid) }.isFailure)
            assertEquals(before, repo.values.first())
        }
    }
}
