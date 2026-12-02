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
