package io.github.teamper.jhs.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SharedLibraryDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val old = Work("sample", Source.FC2, "FC2-1234567", "原有标题", "https://javdb.com/v/sample",
        cover = "https://javdb.com/sample.jpg", releaseDate = "2020-01-01", actorNames = listOf("样本"))
    private val alias = "FC2-PPV-1234567"
    private val mark = SharedAction.Mark(Status.FAVORITE)

    @Test fun historyAndShareAgreeWhenAnotherFc2SpellingHasOnlyARating() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val library = RoomLibraryRepository(store, StateService(store))
            val shares = SharedLibrary(store, library) {}
            store.apply(mapOf("car_list" to JsonArray(listOf(old.portableFields())),
                "personal_ratings" to buildJsonObject {
                    putJsonObject(alias) { put("rating", 4); put("updatedAt", "2026-10-01T00:00:00Z") }
                }))
            val expected = store.data()
            val item = shares.preview(listOf(alias)).items.single()
            assertTrue(item.ambiguous)
            assertNull(library.historyWork(alias))
            assertNull(library.historyWork(requireNotNull(old.number)))
            assertTrue(runCatching { shares.apply(listOf(item), mark) }.isFailure)
            assertEquals(expected, store.data())
        } finally { db.close() }
    }

    @Test fun oneAuditEntryPreservesMetadataAndUndoRestoresAllSelectedRows() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val state = StateService(store)
            val library = RoomLibraryRepository(store, state)
            var initialized = 0
            val shares = SharedLibrary(store, library) { initialized++ }
            library.edit(listOf(old), WorkEdit.Flag(Status.WATCHED, true))
            library.edit(listOf(old), WorkEdit.Rating(4, "原有备注"))
            library.edit(listOf(old), WorkEdit.Membership("other", true))
            val previous = store.query(LibraryQuery()).single()
            val before = store.data()
            val audits = store.operations().size
            val numbers = listOf(alias) + (1..75).map { "ABC-$it" }
            val preview = shares.preview(numbers)
            assertEquals(previous, preview.items.first().local)
            assertEquals(0, initialized)
            assertEquals(before, store.data())
            val result = shares.apply(preview.items, mark)
            val undo = requireNotNull(result.undo)
            assertEquals(SharedResult(75, 1, 0, undo), result)
            assertEquals(audits + 1, store.operations().size)
            assertEquals(previous.copy(flags = Status.FAVORITE.bit or Status.WATCHED.bit),
                store.remoteCandidates(alias).single())
            val again = shares.apply(shares.preview(numbers).items, mark)
            assertEquals(SharedResult(0, 0, 76, null), again)
            assertEquals(audits + 1, store.operations().size)
            shares.undo(undo)
            assertEquals(listOf(previous), store.query(LibraryQuery()))
            val one = shares.preview(listOf(alias)).items
            val joined = shares.apply(one, SharedAction.Create("新清单"))
            val key = shares.preview(listOf(alias)).collections.entries.single { it.value == "新清单" }.key
            assertEquals(setOf("other", key), store.remoteCandidates(alias).single().collections)
            shares.undo(requireNotNull(joined.undo))
            assertEquals(previous, store.remoteCandidates(alias).single())
            val existing = shares.apply(one, SharedAction.Join(key, "新清单"))
            assertEquals(1, existing.updated)
            shares.undo(requireNotNull(existing.undo))
            assertEquals(previous, store.remoteCandidates(alias).single())
        } finally { db.close() }
    }

    @Test fun ambiguousReadOnlyStaleOrMalformedIdentitiesCannotBeWritten() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val state = StateService(store)
            val library = RoomLibraryRepository(store, state)
            val shares = SharedLibrary(store, library) {}
            val readOnly = buildJsonObject {
                put("carNum", "ABC-123")
                put("stateEligibility", buildJsonObject { put("eligible", false) })
            }
            store.apply(mapOf("car_list" to JsonArray(listOf(readOnly, old.portableFields(), old.copy(number = alias).portableFields()))))
            val blocked = shares.preview(listOf("ABC-123", alias))
            assertTrue(blocked.items.none { it.selectable })
            val before = store.data()
            for (item in blocked.items + SharedItem("BAD") + SharedItem("FC2")) {
                assertTrue(runCatching { shares.apply(listOf(item), mark) }.isFailure)
            }
            assertEquals(before, store.data())
            val selection = shares.preview(listOf("ABC-111", "ABC-222")).items
            state.createCollection("saved", "之前", emptyList())
            val target = SharedAction.Join("saved", "之前")
            library.renameCollection("saved", "现在")
            assertTrue(runCatching { shares.apply(selection, target) }.isFailure)
            library.edit(listOf(Work("one", Source.JAVDB, "ABC-222", "本地更新")), WorkEdit.Save)
            val updated = store.data()
            assertTrue(runCatching { shares.apply(selection, mark) }.isFailure)
            assertEquals(updated, store.data())
            assertTrue(store.remoteCandidates("ABC-111").isEmpty())
        } finally { db.close() }
    }
}
