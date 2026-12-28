package io.github.teamper.jhs.detail

import io.github.teamper.jhs.data.SheetPolicy
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.SheetSource
import org.junit.Assert.*
import org.junit.Test

class QuickWorkActionsTest {
    private val item = Magnet("magnet:?xt=urn:btih:" + "a".repeat(40), "ABC-123")
    private val work = Work("test", Source.JAVDB, "ABC-123", "列表作品", magnets = listOf(item))

    @Test fun previewHonorsBothPoliciesAndRejectsNonSearchableIdentifiers() {
        val local = Preferences(disabledSheets = setOf("JAVSTORE"))
        val saved = SheetPolicy(disabled = setOf("PROJECTJAV"))
        val target = previewTarget(work, local, saved)
        assertEquals(listOf(SheetSource.JAVFREE), target.allowed)
        assertEquals(work.number, target.number)
        assertFalse(target.manual)
        assertTrue(previewTarget(work, local.copy(dataSaver = true), saved).manual)
        assertTrue(previewTarget(work, local, saved.copy(manual = true)).manual)
        assertTrue(previewTarget(work.copy(source = Source.JAVBUS), local, saved).manual)
        assertTrue(previewTarget(work.copy(eligible = false), local, saved).allowed.isEmpty())
        assertTrue(previewTarget(work.copy(number = "JAVDB-123"), local, saved).allowed.isEmpty())
    }

    @Test fun onlyAChosenCurrentResultAndSupportedCloudCanBeConfirmed() {
        val state = ResourceUiState(ResourceRequest(work, DetailAction.MAGNETS))
        val choice = ResourceEvent.Submit("one115", item)
        assertTrue(state.canConfirm(choice))
        assertTrue(state.canConfirm(choice.copy(site = "pan123")))
        assertFalse(state.canConfirm(choice.copy(site = "unknown")))
        assertFalse(state.copy(work = work.copy(magnets = emptyList())).canConfirm(choice))
        assertFalse(state.copy(work = work.copy(eligible = false)).canConfirm(choice))
        assertFalse(state.copy(busy = true).canConfirm(choice))
        assertFalse(state.copy(ready = false).canConfirm(choice))
        assertFalse(state.copy(magnetSearch = MagnetSearchState(pending = setOf("BTSOW"))).canConfirm(choice))
    }
}
