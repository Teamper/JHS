package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.portableFields
import io.github.teamper.jhs.model.validCollectionId
import io.github.teamper.jhs.parsers.parseSharedText
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryRepositoryTest {
    @Test fun reopeningASharedDetailMovesTheKnownVisitWithoutLosingItsNumberOrCover() {
        val known = Work("one", Source.JAVDB, "ABC-123", "本地标题", "https://javdb.com/v/one",
            cover = "https://javdb.com/sample.jpg", actorNames = listOf("样本"))
        val seed = requireNotNull(parseSharedText("其他标题 https://javdb.com/v/one?locale=zh").detail)
        var recent = recentWithVisit(JsonArray(emptyList()), known)
        repeat(11) { recent = recentWithVisit(recent, known.copy(url = "https://javdb.com/v/id$it")) }
        val reopened = recentWithVisit(recent, seed)
        assertEquals(12, reopened.size)
        assertEquals(known.portableFields(), reopened.first())
        assertEquals(recent.take(11), reopened.drop(1))
        assertEquals(reopened.take(11), recentWithVisit(reopened, known.copy(url = "https://javdb.com/v/next")).drop(1))
    }

    @Test fun portableManualModeAndBothSourceStorageFormatsAreRespected() {
        val providers = buildJsonArray { add(buildJsonObject { put("id", "javstore"); put("enabled", false) }) }
        for (value in listOf(providers, JsonPrimitive(providers.toString()))) {
            val result = sheetPolicy(buildJsonObject { put("screenshotMode", "manual"); put("screenshotProviders", value) })
            assertEquals(SheetPolicy(true, setOf("JAVSTORE")), result)
        }
        assertTrue(sheetPolicy(buildJsonObject { put("enableLoadScreenShot", "no") }).manual)
    }

    @Test fun collectionKeysAlwaysFitWebContract() {
        val keys = List(100) { newCollectionId() }
        assertTrue(keys.all { Regex("[a-z][a-z0-9-]{0,31}").matches(it) })
        assertEquals(keys.size, keys.toSet().size)
        assertTrue(keys.all(::validCollectionId))
        assertTrue(validCollectionId("a"))
        assertTrue(validCollectionId("1234abcd-2345-4789-89ab-0123456789ab"))
        assertFalse(validCollectionId("a.b"))
        assertFalse(validCollectionId("a".repeat(33)))
    }

    @Test fun filteringRespectsExplicitBlocksAndNeverProjectsRulesIntoSavedFlags() = runTest {
        val a = Work("a", Source.JAVDB, "ABC-123", "样本")
        val b = Work("b", Source.JAVDB, "ABC-124", "其他")
        val blocked = b.copy(flags = Status.BLOCKED.bit or Status.FAVORITE.bit)
        val saved = flowOf(mapOf("ABC-124" to blocked))
        val empty = RuleDraft(emptyList(), emptyList(), emptyList(), emptyList())
        val works = listOf(a, b)
        assertEquals(listOf(a), observeLocalOverlay(works, saved, flowOf(empty)).first())
        for (rules in listOf(empty.copy(title = listOf("样本")), empty.copy(numbers = listOf("abc123")))) {
            assertTrue(observeLocalOverlay(works, saved, flowOf(rules)).first().isEmpty())
        }
        assertEquals(listOf(a, blocked), observeLocalOverlay(works, saved, flowOf(null)).first())
        assertEquals(works, observeLocalOverlay(works, flowOf(emptyMap()), flowOf(empty)).first())
    }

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
