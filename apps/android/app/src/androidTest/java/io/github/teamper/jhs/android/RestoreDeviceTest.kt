package io.github.teamper.jhs.android

import android.net.Uri
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.room.useWriterConnection
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.DefaultSyncRepository
import io.github.teamper.jhs.database.LibraryDatabase
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RestoreDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val initial = """{"data_version":4,"car_list":[{"carNum":"ABC-101","remark":"old"}]}"""
    private val replacement = """{"data_version":4,"car_list":[{"carNum":"ABC-102","remark":"new"}]}"""

    @Test fun cancelledChangedOrStaleImportsNeverCreateRecoveryPoints() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        val job = SupervisorJob()
        val name = "jhs-restore-${UUID.randomUUID()}"
        val document = context.cacheDir.resolve("$name.json")
        val prefs = context.cacheDir.resolve("$name.preferences_pb")
        try {
            val store = LibraryStore(db)
            val backup = PortableBackupService(store)
            val dataStore = PreferenceDataStoreFactory.create(scope = CoroutineScope(job + Dispatchers.IO)) { prefs }
            val repository = DefaultSyncRepository(context, store, JhsDeviceStore(context), backup,
                WebDavSyncService(store, backup, JhsHttp(), context.cacheDir.resolve("test-dav-restore")), dataStore)
            backup.import(initial)
            val before = store.data()
            document.writeText(PortableCrypto.encrypt(replacement))
            val uri = Uri.fromFile(document)
            repository.previewImport(uri).cancel()
            val stale = repository.previewImport(uri)
            assertEquals(RecordCounts(added = 1, removed = 1), stale.counts["car_list"])
            assertEquals(before, store.data())
            document.writeText(initial)
            assertTrue(runCatching { repository.confirm(stale) }.exceptionOrNull() is RestoreChangedException)
            assertEquals(before, store.data())

            document.writeText(replacement)
            val changed = repository.previewImport(uri)
            store.store("setting", buildJsonObject { put("containerColumns", 3) })
            assertTrue(runCatching { repository.confirm(changed) }.exceptionOrNull() is RestoreChangedException)
            assertTrue(backup.snapshots().isEmpty())

            repository.confirm(repository.previewImport(uri))
            assertEquals("ABC-102", store.query(LibraryQuery()).single().number)
            val id = requireNotNull(backup.snapshots().single().string("id"))
            val point = repository.previewBackup(id)
            assertEquals("ABC-102", store.query(LibraryQuery()).single().number)
            assertEquals(RecordCounts(added = 1, removed = 1), point.counts["car_list"])
            repository.confirm(point)
            assertEquals("ABC-101", store.query(LibraryQuery()).single().number)
            assertEquals(2, backup.snapshots().size)
            val removed = repository.previewBackup(id)
            store.store("snapshots", JsonArray(emptyList()))
            assertTrue(runCatching { repository.confirm(removed) }.exceptionOrNull() is RestoreChangedException)
            assertTrue(backup.snapshots().isEmpty())
        } finally {
            job.cancelAndJoin()
            db.close()
            document.delete()
            prefs.delete()
        }
    }

    @Test fun insertFailureRollsBackTheBackupRingAndLibraryTogether() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val backup = PortableBackupService(store)
            backup.import(initial)
            val before = store.data()
            val preview = backup.previewImport(replacement)
            db.useWriterConnection { writer ->
                writer.usePrepared("""CREATE TRIGGER fail_restore BEFORE INSERT ON works
                    BEGIN SELECT RAISE(ABORT, 'fixture'); END""") { it.step() }
            }
            assertTrue(runCatching { preview.confirm() }.isFailure)
            assertEquals(before, store.data())
        } finally { db.close() }
    }
}
