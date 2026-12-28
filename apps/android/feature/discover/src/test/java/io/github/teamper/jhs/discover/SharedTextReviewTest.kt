package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.Status
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SharedTextReviewTest {
    private val saved = SavedStateHandle()
    private val destinations = mutableListOf<ShareDestination>()
    private val mark = SharedAction.Mark(Status.FAVORITE)
    private val join = SharedAction.Join("list", "个人清单")
    private val writes = mutableListOf<Pair<List<String>, SharedAction>>()
    private val undos = mutableListOf<String>()
    private var reads = 0
    private var failRead = false
    private var failWrite = false
    private var responseGate: CompletableDeferred<Unit>? = null
    private val repo = object : ShareRepository {
        override suspend fun preview(numbers: List<String>): SharedPreview {
            reads++
            responseGate?.let { withContext(NonCancellable) { it.await() } }
            check(!failRead)
            return SharedPreview(numbers.map { SharedItem(it, ambiguous = it == "ABC-999") },
                mapOf(join.id to join.name))
        }

        override suspend fun apply(items: List<SharedItem>, action: SharedAction): SharedResult {
            check(!failWrite)
            writes += items.map { it.number } to action
            return SharedResult(items.size, 0, 0, "ticket")
        }

        override suspend fun undo(id: String) { undos += id }
    }

    private fun CoroutineScope.review() = SharedTextReview(this, saved, repo, destinations::add)
    private fun SharedTextReview.shown() = checkNotNull(state.value)
    private fun SharedTextReview.send(event: ShareEvent) = onEvent(shown(), event)

    @Test fun previewEditAndCancelDontNavigateOrWriteAndLateReadsCannotReplaceNewerShares() = runTest {
        val model = review()
        val gate = CompletableDeferred<Unit>()
        responseGate = gate
        model.receive(ShareInput("ABC-1"))
        runCurrent()
        val old = model.shown()
        responseGate = null
        model.receive(ShareInput("ABC-2\nABC-3"))
        runCurrent()
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(setOf("ABC-2", "ABC-3"), model.shown().selected)
        model.onEvent(old, ShareEvent.Open)
        model.send(ShareEvent.Open)
        model.send(ShareEvent.Edit("ABC-4"))
        model.send(ShareEvent.Back)
        advanceUntilIdle()
        assertNull(model.state.value)
        assertNull(review().state.value)
        assertTrue(destinations.isEmpty())
        assertTrue(writes.isEmpty())
    }

    @Test fun onlyAnExplicitOpenNavigatesOnceAndRestorationCannotReplayIt() = runTest {
        val model = review()
        model.receive(ShareInput("ABC-123 https://evil.test/v/id"))
        model.send(ShareEvent.Open)
        assertTrue(destinations.isEmpty())
        model.send(ShareEvent.Edit("标题 https://javdb.com/v/OK"))
        assertEquals(0, reads)
        val link = model.shown()
        repeat(2) { model.onEvent(link, ShareEvent.Open) }
        assertEquals("https://javdb.com/v/OK", (destinations.single() as ShareDestination.Detail).work.url)
        model.receive(ShareInput("ABC-456"))
        model.send(ShareEvent.Edit("ＦＣ２＿１２３４５６７"))
        advanceUntilIdle()
        val restored = review()
        advanceUntilIdle()
        val single = restored.shown()
        repeat(2) { restored.onEvent(single, ShareEvent.Open) }
        assertEquals(ShareDestination.Search("FC2-PPV-1234567"), destinations.last())
        assertEquals(2, destinations.size)
        assertNull(review().state.value)
        assertTrue(writes.isEmpty())
    }

    @Test fun repeatedSharesAndChangedSelectionsRetireOldConfirmationsEvenForIdenticalText() = runTest {
        val model = review()
        val input = ShareInput("ABC-1 ABC-1 ABC-2 bad ABC-999")
        model.receive(input)
        advanceUntilIdle()
        model.send(ShareEvent.Review(mark))
        val old = model.shown()
        model.receive(input)
        advanceUntilIdle()
        model.onEvent(old, ShareEvent.Confirm)
        model.send(ShareEvent.Review(mark))
        val stale = model.shown()
        model.send(ShareEvent.Back)
        model.send(ShareEvent.Edit("ABC-3 ABC-4"))
        advanceUntilIdle()
        model.send(ShareEvent.Select(setOf("ABC-4", "ABC-999", "BAD")))
        model.send(ShareEvent.Review(join))
        model.onEvent(stale, ShareEvent.Confirm)
        advanceUntilIdle()
        assertTrue(writes.isEmpty())
        val restored = review()
        advanceUntilIdle()
        assertNull(restored.shown().confirmation)
        assertEquals(setOf("ABC-4"), restored.shown().selected)
        restored.send(ShareEvent.Review(join))
        val confirmation = restored.shown()
        repeat(2) { restored.onEvent(confirmation, ShareEvent.Confirm) }
        advanceUntilIdle()
        assertEquals(listOf(listOf("ABC-4") to join), writes)
        assertNull(review().state.value)
        val result = restored.shown()
        assertEquals(1, result.result?.added)
        repeat(2) { restored.onEvent(result, ShareEvent.Undo) }
        advanceUntilIdle()
        assertEquals(listOf("ticket"), undos)
        assertTrue(restored.shown().undone)
        assertTrue(destinations.isEmpty())
    }

    @Test fun readOrWriteFailureRequiresAnotherReviewAndOneCommitCoversTheWholeSelection() = runTest {
        val model = review()
        failRead = true
        model.receive(ShareInput((1..76).joinToString(" ") { "ABC-$it" } + " ABC-999"))
        advanceUntilIdle()
        assertNotNull(model.shown().error)
        model.send(ShareEvent.Review(mark))
        model.send(ShareEvent.Confirm)
        assertTrue(writes.isEmpty())
        failRead = false
        model.send(ShareEvent.Retry)
        advanceUntilIdle()
        assertEquals(76, model.shown().selected.size)
        failWrite = true
        model.send(ShareEvent.Review(mark))
        val failed = model.shown()
        model.send(ShareEvent.Confirm)
        advanceUntilIdle()
        assertNotNull(model.shown().error)
        assertNull(model.shown().confirmation)
        failWrite = false
        model.onEvent(failed, ShareEvent.Confirm)
        advanceUntilIdle()
        assertTrue(writes.isEmpty())
        model.send(ShareEvent.Review(mark))
        model.send(ShareEvent.Confirm)
        model.receive(ShareInput("ABC-1234"))
        advanceUntilIdle()
        assertEquals(76, writes.single().first.size)
        assertEquals(76, model.shown().result?.added)
        model.send(ShareEvent.Back)
        advanceUntilIdle()
        assertEquals(setOf("ABC-1234"), model.shown().selected)
        assertTrue(destinations.isEmpty())
    }
}
