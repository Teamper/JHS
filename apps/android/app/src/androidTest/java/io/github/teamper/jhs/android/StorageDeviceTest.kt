package io.github.teamper.jhs.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.RoomLibraryRepository
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.LegacyMigration
import io.github.teamper.jhs.sync.PortableBackupService
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StorageDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun createAndJoinIsAtomicAcrossBackupRenameAndDeletionOfLegacyAndShortIds() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val state = StateService(store)
            val repo = RoomLibraryRepository(store, state)
            val backup = PortableBackupService(store)
            val work = Work("sample", Source.JAVDB, "ABC-140", "样本")
            val uuid = "1234abcd-2345-4789-89ab-0123456789ab"
            state.edit(listOf(work), WorkEdit.Flag(Status.FAVORITE, true))
            state.edit(listOf(work), WorkEdit.Membership(uuid, true))
            repo.renameCollection(uuid, "旧清单")
            assertNotNull(repo.createCollection("  新清单  ", listOf(work)))
            val names = repo.collections.first()
            val key = names.entries.single { it.value == "新清单" }.key
            assertTrue(validCollectionId(key))
            assertEquals(work.number, store.query(LibraryQuery(collection = key)).single().number)
            repo.renameCollection(key, "改名")
            val encoded = backup.export(false)
            backup.import(encoded)
            assertEquals("改名", repo.collections.first()[key])
            assertEquals("旧清单", repo.collections.first()[uuid])
            repo.deleteCollection(uuid)
            val after = store.query(LibraryQuery(collection = key)).single()
            assertEquals(setOf(key), after.collections)
            assertEquals(Status.FAVORITE.bit, after.flags)
            assertFalse(repo.collections.first().containsKey(uuid))
            repo.deleteCollection(key)
            assertTrue(repo.collections.first().isEmpty())
            assertEquals(1, repo.count.first())
            val before = store.data()
            assertTrue(runCatching { repo.createCollection("不能写入", listOf(work.copy(eligible = false))) }.isFailure)
            assertEquals(before, store.data())
        } finally { database.close() }
    }

    @Test fun libraryPagesPastOneThousandWithNoOverlapAndFiltersBeforePaging() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val rows = (1..1021).map {
                val work = Work(it.toString(), Source.JAVDB, "ABC-" + it, "样本")
                writeFlags(work.portableFields(), if (it == 1021) Status.DOWNLOADED.bit else 7)
            }
            store.apply(mapOf("car_list" to JsonArray(rows)))
            val query = LibraryQuery(sort = LibrarySort.NUMBER)
            val pages = store.observeWorks(query, kotlinx.coroutines.flow.flowOf(61, 1021, 1081)).take(3).toList()
            assertEquals(listOf(61, 1021, 1021), pages.map { it.size })
            assertEquals((1..1021).map { "ABC-" + it }, pages.last().map(Work::number))
            assertEquals("ABC-1021", store.query(query.copy(offset = 1020)).single().number)
            assertEquals("ABC-1021", store.query(query.copy(flags = Status.DOWNLOADED.bit,
                excludedFlags = Status.WATCHED.bit)).single().number)
            assertEquals("ABC-102", store.query(LibraryQuery(text = "ABC-102", priorityNumber = "ABC-102", limit = 1)).single().number)
        } finally { database.close() }
    }

    @Test fun ratingOnlyIsVisibleWithoutPersistingAWorkAndPromotesWithoutDuplicates() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val repository = RoomLibraryRepository(store, StateService(store))
            val rating = buildJsonObject { put("rating", 5); put("updatedAt", "2026-12-01T00:00:00Z") }
            val number = "JAVDB-A_B"
            store.apply(mapOf("data_version" to JsonPrimitive(4), "personal_ratings" to buildJsonObject { put(number, rating) }))
            assertEquals(1, repository.count.first())
            val work = repository.observeWorks(LibraryQuery(text = "a_b", rated = true)).first().single()
            assertEquals(5, work.personalRating)
            assertTrue(work.ratingOnly)
            assertTrue(store.data()["car_list"].arrayValue().isEmpty())
            assertEquals(5, store.byNumbers(listOf(number)).getValue(number).personalRating)
            val id = requireNotNull(repository.edit(listOf(work), WorkEdit.Flag(Status.FAVORITE, true)))
            assertFalse(store.query(LibraryQuery()).single().ratingOnly)
            assertEquals(1, repository.count.first())
            repository.undo(id)
            assertTrue(store.query(LibraryQuery()).single().ratingOnly)
            val removal = requireNotNull(repository.edit(listOf(work), WorkEdit.Rating(null, "")))
            assertEquals(0, repository.count.first())
            repository.undo(removal)
            assertTrue(store.query(LibraryQuery()).single().ratingOnly)
            assertTrue(store.data()["car_list"].arrayValue().isEmpty())
        } finally { database.close() }
    }

    @Test fun repairsTheOldUnderscoreIndexWithoutRewritingTheBackup() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val row = Work("a_b", Source.JAVDB, "JAVDB-A_B", "厂牌样本").portableFields()
            store.apply(mapOf("car_list" to JsonArray(listOf(row))))
            val dao = database.library()
            val indexed = dao.works().single()
            dao.putWork(indexed.copy(number = "JAVDB-A-B", search = "JAVDB-A-B"))
            store.refreshJavDbIndexes()
            store.refreshJavDbIndexes()
            assertEquals(indexed, dao.works().single())
            assertEquals("JAVDB-A_B", store.query(LibraryQuery(text = "a_b")).single().number)
            assertEquals(row, store.data()["car_list"].arrayValue().single())
        } finally { database.close() }
    }

    @Test fun committedWorkAndItsAuditRecordReachActiveRoomFlows() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val repository = RoomLibraryRepository(store, StateService(store))
            withTimeout(8_000) {
                val queryReady = CompletableDeferred<Unit>()
                val historyReady = CompletableDeferred<Unit>()
                val query = async {
                    repository.observeWorks(LibraryQuery(text = "北岸光"))
                        .onEach { queryReady.complete(Unit) }.take(2).toList()
                }
                val history = async {
                    repository.operations.onEach { historyReady.complete(Unit) }.take(2).toList()
                }
                queryReady.await()
                historyReady.await()
                val work = Work("reactive", Source.JAVDB, "ABC-128", "北岸光影")
                val id = repository.edit(listOf(work), WorkEdit.Rating(4, "港口"))
                val (empty, updated) = query.await()
                assertTrue(empty.isEmpty())
                assertEquals(work.number, updated.single().number)
                assertEquals(4, updated.single().personalRating)
                assertEquals("港口", updated.single().note)
                val (noHistory, recorded) = history.await()
                assertTrue(noHistory.isEmpty())
                assertEquals(id, recorded.single().id)
            }
        } finally { database.close() }
    }

    @Test fun roomTrigramShortSearchRatingsMembershipUndoAndEncryptedRoundTrip() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val library = LibraryStore(database)
            val state = StateService(library)
            val backup = PortableBackupService(library)
            val work = Work("fixture1", Source.JAVDB, "ABC-123", "北岸光影")
            requireNotNull(state.edit(listOf(work), WorkEdit.Flag(Status.FAVORITE, true)))
            val edited = requireNotNull(state.edit(listOf(work), WorkEdit.Rating(4, "灯塔 Harbor")))
            assertEquals("ABC-123", library.query(LibraryQuery(text = "北岸光")).single().number)
            assertEquals(4, library.query(LibraryQuery(text = "影", rated = true)).single().personalRating)
            assertEquals("灯塔 Harbor", library.query(LibraryQuery(text = "harb")).single().note)
            val membership = requireNotNull(state.edit(listOf(work), WorkEdit.Membership("favorites", true)))
            assertEquals("ABC-123", library.query(LibraryQuery(collection = "favorites", flags = 1)).single().number)
            state.undo(membership)
            assertTrue(library.query(LibraryQuery(collection = "favorites")).isEmpty())
            state.undo(edited)
            assertTrue(library.query(LibraryQuery(text = "harb")).isEmpty())
            assertEquals("ABC-123", library.query(LibraryQuery(unrated = true)).single().number)
            val encrypted = backup.export(true)
            val clear = backup.export(false)
            assertEquals(1, backup.import(encrypted))
            assertEquals(clear, backup.export(false))
            assertTrue(backup.snapshots().isNotEmpty())
            val refused = runCatching { backup.import("""{"data_version":5,"car_list":[]}""") }.exceptionOrNull()
            assertTrue(refused is IllegalArgumentException)
            assertEquals(clear, backup.export(false))
        } finally { database.close() }
    }

    @Test fun legacySnapshotMigratesOnceAndAndroidKeystoreAuthenticatesValues() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        val name = "jhs-test-receipts-" + UUID.randomUUID()
        val receipts = ReceiptDatabase.open(context, name)
        val store = JhsDeviceStore(context)
        val credential = "test-key-" + UUID.randomUUID()
        try {
            val library = LibraryStore(database)
            val migration = LegacyMigration(library, receipts.receipts(), store)
            val raw = """{"schema":1,"store":"JAV-JHS/appData","entries":[["data_version",4],["car_list",
                [{"carNum":"ABC-127","names":"Legacy","stateFlags":{"watched":true},"status":"hasWatch"}]],
                ["jhs_offline_receipt_v1:fixture",{"state":"pending","providerId":"115"}]]}"""
            assertEquals(1, migration.apply(LegacyMigration.decode(raw)))
            assertEquals(0, migration.apply(LegacyMigration.decode(raw)))
            assertEquals("Legacy", library.query(LibraryQuery(flags = Status.WATCHED.bit)).single().title)
            assertNotNull(receipts.receipts().get("jhs_offline_receipt_v1:fixture"))
            store.set(credential, """{"token":"fixture"}""")
            assertEquals("""{"token":"fixture"}""", store.get(credential))
        } finally {
            store.set(credential, null)
            database.close()
            receipts.close()
            context.deleteDatabase(name)
        }
    }
}
