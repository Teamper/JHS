package io.github.teamper.jhs.follow

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.FollowDisposition
import io.github.teamper.jhs.model.FollowWork
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FollowFiltersTest {
    private val actor = Actor("1", "甲", Source.JAVDB, heightCm = 163)
    private val work = Work("2", Source.JAVDB, "ABC-123", "样本")
    private val rows = FollowRows(listOf(actor), listOf(FollowWork(work, actor)))

    @Test fun clearingAnEmptyReleaseViewKeepsTheChosenGrouping() {
        val filters = FollowFilters(groupByActor = false, height = ActorHeight.TALL, disposition = FollowDisposition.HANDLED)
        assertEquals(2, filters.activeCount)
        assertTrue(FollowCatalog(rows, filters).updates.isEmpty())
        val cleared = filters.cleared()
        assertEquals(FollowFilters(groupByActor = false), cleared)
        assertEquals(listOf(work), FollowCatalog(rows, cleared).selectableWorks)
    }

    @Test fun clearingActorFiltersLeavesTheHiddenReleaseFilterAlone() {
        val filters = FollowFilters(actorsView = true, classification = "分类", disposition = FollowDisposition.IGNORED)
        assertEquals(1, filters.activeCount)
        assertTrue(FollowCatalog(rows, filters).actors.isEmpty())
        val cleared = filters.cleared()
        assertEquals(0, cleared.activeCount)
        assertEquals(FollowDisposition.IGNORED, cleared.disposition)
        assertEquals(listOf(actor), FollowCatalog(rows, cleared).actors)
        assertTrue(FollowCatalog(rows, cleared).selectableWorks.isEmpty())
    }
}
