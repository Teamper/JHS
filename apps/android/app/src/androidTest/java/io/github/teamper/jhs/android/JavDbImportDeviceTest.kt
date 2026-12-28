package io.github.teamper.jhs.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.RoomLibraryRepository
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.PortableBackupService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class JavDbImportDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val old = Work("sample", Source.FC2, "FC2-1234567", "本地标题", "https://javdb.com/v/sample")
    private val imported = old.copy(number = "FC2-PPV-1234567", title = "原站标题", flags = Status.WATCHED.bit,
        collections = setOf("personal"))
    private val new = Work("another", Source.JAVDB, "ABC-123", "样本", "https://javdb.com/v/another",
        flags = Status.FAVORITE.bit)
    private val lists = mapOf("personal" to "原站清单", "empty" to "空清单")

    @Test fun commitIsAtomicAndRepeatableAfterBackupAndLocalEdits() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val state = StateService(store)
            val repository = RoomLibraryRepository(store, state)
            state.edit(listOf(old), WorkEdit.Flag(Status.BLOCKED, true))
            state.edit(listOf(old), WorkEdit.Rating(4, "本地备注"))
            val before = store.data()
            for (failure in listOf(CancellationException(), CatalogAccessRequired("javdb"))) {
                var checks = 0
                val result = runCatching {
                    state.importLibrary(listOf(imported, new), lists) {
                        if (++checks == 2) throw failure
                    }
                }
                assertTrue(result.isFailure)
                assertEquals(2, checks)
                assertEquals(before, store.data())
            }
            assertEquals(LibraryImportResult(1, 1, 0, 0, 2), state.importLibrary(listOf(imported, new), lists) {})
            val member = store.query(LibraryQuery(collection = "personal")).single()
            assertEquals(old.number, member.number)
            assertEquals("本地标题", member.title)
            assertEquals("本地备注", member.note)
            assertEquals(4, member.personalRating)
            assertEquals(Status.WATCHED.bit or Status.BLOCKED.bit, member.flags)
            assertNull(store.query(LibraryQuery(flags = Status.FAVORITE.bit)).single().personalRating)
            assertEquals(lists, repository.collections.first())
            repository.renameCollection("personal", "本地名称")
            state.edit(listOf(member), WorkEdit.Membership("personal", false))
            val backup = PortableBackupService(store)
            backup.import(backup.export(false))
            val saved = store.data()
            assertEquals(LibraryImportResult(0, 0, 2, 0, 0), state.importLibrary(listOf(imported, new), lists) {})
            assertEquals(saved, store.data())
            assertEquals("本地名称", repository.collections.first()["personal"])
        } finally { database.close() }
    }

    @Test fun verifiedSiteActionDoesNotOverwriteAConcurrentLocalRating() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val repository = RoomLibraryRepository(store, StateService(store))
            assertTrue(repository.acceptJavDbMark(old, Status.WATCHED, 4) { true })
            assertFalse(repository.acceptJavDbMark(old, Status.WATCHED, 2) { true })
            val local = store.query(LibraryQuery()).single()
            assertEquals(4, local.personalRating)
            assertEquals(Status.WATCHED.bit, local.flags)
        } finally { database.close() }
    }

    @Test fun remoteChangesKeepTheExistingFc2KeyAndRejectCompetingIdentities() = runBlocking {
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val state = StateService(store)
            val repository = RoomLibraryRepository(store, state)
            state.edit(listOf(old), WorkEdit.Rating(3, "原备注"))
            val detail = imported.copy(flags = 0, personalRating = 3)
            assertTrue(repository.acceptJavDbMark(detail, Status.WATCHED, 4) { true })
            val saved = store.query(LibraryQuery()).single()
            assertEquals(old.number, saved.number)
            assertEquals(4, saved.personalRating)
            assertEquals("原备注", saved.note)
            val other = saved.copy(id = "other", url = "https://javdb.com/v/other")
            assertFalse(repository.acceptJavDbMark(other, Status.FAVORITE, null) { true })
            state.edit(listOf(imported), WorkEdit.Save)
            assertEquals(2, store.remoteCandidates(requireNotNull(old.number)).size)
            assertFalse(repository.acceptJavDbMark(saved, Status.FAVORITE, null) { true })
            assertTrue(store.query(LibraryQuery(flags = Status.FAVORITE.bit)).isEmpty())
        } finally { database.close() }
    }
}
