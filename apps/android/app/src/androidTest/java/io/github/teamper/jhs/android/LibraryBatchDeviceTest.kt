package io.github.teamper.jhs.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.RoomLibraryRepository
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.model.*
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LibraryBatchDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val query = LibraryQuery(sort = LibrarySort.NUMBER)
    private fun work(index: Int) = Work("work$index", Source.JAVDB, "ABC-$index", "北岸样本",
        url = "https://javdb.com/v/work$index")

    private fun rating(number: String, score: Int) = buildJsonObject {
        put(number, buildJsonObject { put("rating", score); put("updatedAt", "2026-10-01T00:00:00Z") })
    }

    @Test fun snapshotIgnoresNewArrivalsAndRejectsMissingMembersWithoutPartialWrites() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val state = StateService(store)
            val repo = RoomLibraryRepository(store, state)
            val works = (1..120).map(::work)
            state.createCollection("weekend", "周末", works)
            state.edit(listOf(work(121)), WorkEdit.Save)
            val filter = query.copy(collection = "weekend", text = "北岸样", excludedFlags = Status.WATCHED.bit,
                offset = 50, limit = 50)
            val numbers = repo.observeMatchingNumbers(filter).first()
            assertEquals(120, numbers.size)
            val snapshot = WorkBatch.Local(filter, numbers - setOf("ABC-52", "ABC-53"))
            state.edit(listOf(work(121)), WorkEdit.Membership("weekend", true))
            val set = BatchChange.Edit(WorkEdit.Flag(Status.WATCHED, true))
            val undo = requireNotNull(repo.commitBatch(snapshot, set))
            assertEquals(118, Json.parseToJsonElement(store.operations().first().changes).arrayValue().size)
            assertEquals(listOf("ABC-52", "ABC-53", "ABC-121"), store.matchingNumbers(filter))
            repo.undo(undo)
            assertEquals(121, store.matchingNumbers(filter).size)
            val remove = BatchChange.Edit(WorkEdit.Membership("weekend", false))
            val membership = requireNotNull(repo.commitBatch(snapshot, remove))
            assertEquals(3, store.matchingNumbers(filter).size)
            val before = store.data()
            assertTrue(runCatching { repo.commitBatch(snapshot, set) }.isFailure)
            assertEquals(before, store.data())
            repo.undo(membership)
            assertEquals(121, store.matchingNumbers(filter).size)
            state.edit(listOf(work(70)), WorkEdit.Remove)
            assertTrue(runCatching { repo.commitBatch(snapshot, BatchChange.Create("不能部分新建")) }.isFailure)
            assertEquals(mapOf("weekend" to "周末"), repo.collections.first())
            assertFalse("ABC-70" in store.matchingNumbers(query))
        } finally { db.close() }
    }

    @Test fun thousandPlusSelectionIncludesStandaloneRatingsSkipsAmbiguousRowsAndUndoesOneAtomicChange() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val repo = RoomLibraryRepository(store, StateService(store))
            val rows = (1..1020).map { work(it).portableFields() }
            val readOnly = JsonObject(work(1021).portableFields() + ("stateEligibility" to buildJsonObject { put("eligible", false) }))
            val duplicate = work(1022).portableFields()
            store.apply(mapOf("car_list" to JsonArray(rows + listOf(readOnly, duplicate, duplicate)),
                "personal_ratings" to rating("ABC-1023", 4)))
            val numbers = store.matchingNumbers(query)
            assertEquals((1..1020).map { "ABC-$it" } + "ABC-1023", numbers)
            val target = WorkBatch.Local(query, numbers)
            val rated = query.copy(rated = true)
            assertEquals(listOf("ABC-1023"), store.matchingNumbers(rated))
            assertNull(repo.commitBatch(target, BatchChange.Edit(WorkEdit.Flag(Status.FAVORITE, false))))
            assertTrue(store.query(rated).single().ratingOnly)
            val undo = requireNotNull(repo.commitBatch(target, BatchChange.Create("全部目标")))
            val id = repo.collections.first().keys.single()
            assertEquals(numbers, store.matchingNumbers(query.copy(collection = id)))
            assertEquals(4, store.query(rated).single().personalRating)
            assertFalse(store.query(rated).single().ratingOnly)
            repo.undo(undo)
            assertTrue(store.matchingNumbers(query.copy(collection = id)).isEmpty())
            assertTrue(store.query(rated).single().ratingOnly)
            val delete = requireNotNull(repo.commitBatch(WorkBatch.Local(rated, listOf("ABC-1023")), BatchChange.Edit(WorkEdit.Remove)))
            assertTrue(store.matchingNumbers(rated).isEmpty())
            repo.undo(delete)
            assertTrue(store.query(rated).single().ratingOnly)
            assertEquals(numbers, store.matchingNumbers(query))
        } finally { db.close() }
    }

    @Test fun visitsDoNotRebuildTheLoadedWindowOrRequeryOverlayNumbersButRatingAndImportDo() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val repo = RoomLibraryRepository(store, StateService(store))
            val rows = (1..1025).map { work(it).portableFields() }
            store.apply(mapOf("car_list" to JsonArray(rows)))
            withTimeout(30_000) {
                val subscriptions = AtomicInteger()
                val reads = AtomicInteger()
                // Counting the input traversal catches a redundant byNumbers() even when distinctUntilChanged hides it.
                val numbers = object : AbstractList<String>() {
                    override val size = 1026
                    override fun get(index: Int): String {
                        reads.incrementAndGet()
                        return "ABC-" + (index + 1)
                    }
                }
                val limits = MutableStateFlow(1000)
                val pages = Channel<List<Work>>(Channel.UNLIMITED)
                val overlays = Channel<Map<String, Work>>(Channel.UNLIMITED)
                val visits = Channel<JsonElement?>(Channel.UNLIMITED)
                val jobs = listOf(
                    launch { store.observeWorks(query, limits.onStart { subscriptions.incrementAndGet() }).collect(pages::send) },
                    launch { store.observeWorksByNumber(numbers).collect(overlays::send) },
                    launch { store.observeDomain("jhs_native_recent").collect(visits::send) },
                )
                try {
                    val initial = pages.receive()
                    assertEquals(1000, initial.size)
                    assertEquals(1025, overlays.receive().size)
                    assertNull(visits.receive())
                    val firstReads = reads.get()
                    assertTrue(firstReads > 0)
                    for (i in 1..5) {
                        repo.recordVisit(work(i))
                        assertEquals(i, visits.receive().arrayValue().size)
                    }
                    limits.value = 1100
                    val extended = pages.receive()
                    assertEquals(1025, extended.size)
                    assertSame(initial.first(), extended.first())
                    assertEquals(1, subscriptions.get())
                    assertEquals(firstReads, reads.get())
                    store.store("personal_ratings", rating("ABC-1026", 5))
                    assertEquals(1026, pages.receive().size)
                    assertEquals(5, overlays.receive().getValue("ABC-1026").personalRating)
                    assertEquals(2, subscriptions.get())
                    assertEquals(firstReads * 2, reads.get())
                    store.apply(mapOf("car_list" to JsonArray(listOf(writeFlags(rows.first(), Status.BLOCKED.bit))),
                        "personal_ratings" to rating("ABC-1", 3)))
                    val restored = pages.receive().single()
                    assertEquals(Status.BLOCKED.bit, restored.flags)
                    assertEquals(3, restored.personalRating)
                    assertEquals(restored, overlays.receive().values.single())
                } finally { jobs.forEach { it.cancelAndJoin() } }
            }
        } finally { db.close() }
    }
}
