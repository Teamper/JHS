package io.github.teamper.jhs.feature.common

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.JavDbLinkStore
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.*
import java.lang.reflect.Proxy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class WorkSelectionTest {
    @get:Rule val files = TemporaryFolder()
    private val rows = (1..120).map { Work("item-$it", Source.JAVDB, "ABC-" + it.toString().padStart(3, '0'), "样本") }
    private val numbers = rows.map { requireNotNull(it.number) }
    private val query = LibraryQuery(text = "ABC", collection = "weekend", sort = LibrarySort.NUMBER)
    private val initial = WorkSelection(query).loaded(rows.take(50)).refreshed(numbers)

    @Test fun loadedAndAllMatchingHaveDifferentScopeAndHonorExclusionsOnLaterPages() {
        assertEquals(50, initial.count)
        assertEquals(numbers.take(50), initial.freeze().numbers)
        val all = initial.all()
        assertEquals(120, all.count)
        val chosen = all.toggle(rows[51]).toggle(rows[52])
        assertEquals(118, chosen.count)
        assertEquals(48, chosen.selectedKeys(rows.subList(50, 100)).size)
        assertEquals(numbers - setOf("ABC-052", "ABC-053"), chosen.freeze().numbers)
        assertEquals(119, chosen.toggle(rows[52]).count)
        assertEquals(50, chosen.loaded(rows.take(50)).count)
        assertFalse(chosen.loaded(rows.take(50)).allMatching)
    }

    @Test fun pagingAndSortingPreservePicksAndExclusionsButEveryFilterSwitchClearsBoth() {
        for (original in listOf(initial, initial.all().toggle(rows[28]))) {
            val paged = original.page(query.copy(limit = 120, offset = 50).selectionQuery(), rows)
            assertEquals(original, paged)
            val sorted = original.page(query.copy(sort = LibrarySort.RELEASE), emptyList()).refreshed(numbers.reversed())
            assertEquals(original.freeze().numbers.reversed(), sorted.freeze().numbers)
            assertEquals(original.excluded, sorted.excluded)
            for (filter in listOf(query.copy(flags = 1), query.copy(excludedFlags = 2), query.copy(rated = true),
                query.copy(unrated = true), query.copy(text = ""), query.copy(collection = "another"), query.copy(exactNumber = true))) {
                val changed = original.page(filter, emptyList())
                assertFalse(changed.active)
                assertTrue(changed.excluded.isEmpty())
                assertFalse(changed.allMatching)
            }
        }
    }

    @Test fun passiveChangesRecountWithoutRewritingTheFrozenBatchAndLastExclusionLeavesSelection() {
        val live = initial.all().toggle(rows[0]).toggle(rows[1])
        val frozen = live.freeze() as WorkBatch.Local
        val changed = live.refreshed(numbers.drop(3) + "ABC-121")
        assertEquals(118, changed.count)
        assertEquals(emptySet<String>(), changed.excluded)
        assertEquals("ABC-121", changed.freeze().numbers.last())
        assertEquals(frozen, changed.refreshed(numbers).freeze())
        assertEquals(numbers.drop(2), frozen.numbers)
        assertEquals(query, frozen.query)
        assertFalse(initial.all().refreshed(numbers.take(1)).toggle(rows.first()).active)
        assertFalse(initial.all().refreshed(emptyList()).allMatching)
        assertEquals(48, initial.refreshed(numbers.drop(2)).count)
    }

    @Test fun onlineSelectionNeverExpandsOrKeepsHiddenTargetsAndDeduplicatesNumbers() {
        val c = rows[2].copy(eligible = false)
        val online = WorkSelection().loaded(rows.take(2) + c + rows[0] + rows[3].copy(number = null))
        assertEquals(2, online.count)
        assertFalse(online.all().allMatching)
        val now = online.page(null, rows.drop(1).take(5))
        assertEquals(numbers.slice(1..1), now.freeze().numbers)
        assertEquals(listOf(rows[1]), (now.freeze() as WorkBatch.Displayed).works)
        assertFalse(now.page(null, emptyList()).active)
    }

    @Test fun lastRemainingWorkWithAnEnabledAccountNeverCreatesARemoteIntent() = runBlocking {
        val job = Job()
        try {
            val prefs = PreferenceDataStoreFactory.create(scope = CoroutineScope(coroutineContext + job)) {
                files.root.resolve("links.preferences_pb")
            }
            val links = JavDbLinkStore(prefs) { _, _, _, _ -> error("unexpected remote write") }
            links.bind("id:fixture")
            links.enable("id:fixture", Status.FAVORITE, true)
            val before = prefs.data.first()
            val type = LibraryRepository::class.java
            val repo = Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, args ->
                when (method.name) {
                    "getJavDbLinks" -> links
                    "commitBatch" -> {
                        assertEquals(listOf("ABC-001"), (args[0] as WorkBatch).numbers)
                        "local-only"
                    }
                    else -> error("Unexpected ${method.name}")
                }
            } as LibraryRepository
            val notices = mutableListOf<Notice>()
            val actions = WorkActions(this, repo, notices::add)
            val first = rows.first().copy(url = "https://javdb.com/v/item1", id = "item1")
            actions.selectAll(listOf(first, rows[1]))
            actions.toggle(rows[1])
            actions.commit(actions.selection.value.freeze(), BatchChange.Edit(WorkEdit.Flag(Status.FAVORITE, true)))
            yield()
            assertEquals("local-only", notices.single().undo)
            assertNull(notices.single().link)
            assertEquals(before, prefs.data.first())
        } finally { job.cancelAndJoin() }
    }

    @Test fun largeCopyOneNumberPerLineAndFailureOrNoOpPreservesSelectionUntilSuccessfulCommit() = runBlocking {
        val matches = numbers + (121..1503).map { "ABC-$it" }
        val notified = mutableListOf<Notice>()
        val writes = mutableListOf<WorkBatch>()
        val type = LibraryRepository::class.java
        val repository = Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, args ->
            when (method.name.substringBefore('-')) {
                "observeMatchingNumbers" -> flowOf(matches)
                "commitBatch" -> {
                    writes += args[0] as WorkBatch
                    when (writes.size) {
                        1 -> error("internal exception")
                        2 -> null
                        else -> "undo-id"
                    }
                }
                else -> error("Unexpected ${method.name}")
            }
        } as LibraryRepository
        val actions = WorkActions(this, repository, notified::add, links = null)
        actions.showPage(query, rows.take(50))
        actions.toggle(rows.first())
        actions.observeSelection(query)
        actions.selectMatching()
        actions.toggle(rows[2])
        var copy = ""
        actions.copyNumbers { copy = it }
        assertEquals((matches - "ABC-003").joinToString("\n"), copy)
        val frozen = actions.selection.value.freeze()
        val change = BatchChange.Edit(WorkEdit.Flag(Status.FAVORITE, true))
        repeat(3) { attempt ->
            actions.commit(frozen, change)
            actions.commit(frozen, change)
            yield()
            if (attempt < 2) {
                assertEquals(1502, actions.selection.value.count)
                assertEquals(setOf("ABC-003"), actions.selection.value.excluded)
                assertNull(notified.last().undo)
            }
        }
        assertEquals(List(3) { frozen }, writes)
        assertFalse(actions.selection.value.active)
        assertEquals("undo-id", notified.last().undo)
        assertTrue(notified.none { it.link != null || "internal exception" in it.message })
    }
}
