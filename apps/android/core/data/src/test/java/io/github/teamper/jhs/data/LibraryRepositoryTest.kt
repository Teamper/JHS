package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryRepositoryTest {
    @Test fun stateRulesAndUndoProjectOnTheSameFlowWithoutReloadingTheCatalog() = runTest {
        val person = Actor("person1", "样本演员", Source.JAVDB)
        val a = Work("a", Source.JAVDB, "ABC-123", "样本一", cast = listOf(person))
        val b = Work("b", Source.JAVDB, "ABC-124", "样本二")
        val empty = RuleDraft(emptyList(), emptyList(), emptyList(), emptyList())
        val updates = mutableListOf<List<Work>>()
        val storage = MutableStateFlow(emptyMap<String, Work>())
        val rules = MutableStateFlow(empty)
        backgroundScope.launch { observeLocalOverlay(listOf(a, b), storage, rules).collect { updates += it } }
        runCurrent()
        assertEquals(listOf(a, b), updates.last())

        val changed = a.copy(flags = Status.FAVORITE.bit, personalRating = 4, note = "备注", collections = setOf("list"))
        storage.value = mapOf(a.number!! to changed)
        runCurrent()
        assertEquals(listOf(changed, b), updates.last())

        storage.value = storage.value + ("OTHER-001" to b)
        runCurrent()
        assertEquals(2, updates.size)
        rules.value = empty.copy(actors = listOf(person.key))
        runCurrent()
        assertEquals(listOf(b), updates.last())

        storage.value = emptyMap()
        rules.value = empty
        runCurrent()
        assertEquals(listOf(a, b), updates.last())
    }
}
