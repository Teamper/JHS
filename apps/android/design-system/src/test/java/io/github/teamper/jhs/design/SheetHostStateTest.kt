package io.github.teamper.jhs.design

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class SheetHostStateTest {
    private fun entry() = SheetEntry(
        mutableStateOf<() -> Unit>({}),
        mutableStateOf<@Composable ColumnScope.() -> Unit>({}),
    )

    @Test fun previousSheetOnlyRegainsInputAfterTheOutgoingSheetLeavesTheStack() {
        val host = SheetHostState()
        val lower = entry()
        val upper = entry()
        host.entries.add(lower)
        assertSame(lower, host.interactiveEntry(parentBlocked = false))
        host.entries.add(upper)
        assertSame(upper, host.interactiveEntry(parentBlocked = false))
        assertNull(host.interactiveEntry(parentBlocked = true))
        upper.visibility.targetState = false
        assertNull(host.interactiveEntry(parentBlocked = false))
        host.entries.remove(upper)
        assertNull(host.interactiveEntry(parentBlocked = true))
        assertSame(lower, host.interactiveEntry(parentBlocked = false))
        lower.visibility.targetState = false
        assertNull(host.interactiveEntry(parentBlocked = false))
    }
}
