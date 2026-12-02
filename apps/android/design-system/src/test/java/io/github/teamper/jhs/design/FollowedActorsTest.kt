package io.github.teamper.jhs.design

import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FollowedActorsTest {
    @Test fun workMatchesByStableActorKeyOrNormalizedName() {
        val actor = Actor("p1", "Ｋａｉ", Source.JAVDB)
        val followed = FollowedActors(listOf(actor))
        val work = Work("work", Source.JAVDB, "ABC-100", "样本")

        assertTrue(followed.matches(work.copy(cast = listOf(actor.copy(name = "站点别名")))))
        assertTrue(followed.matches(work.copy(actorNames = listOf(" kai "))))
        assertFalse(followed.matches(work.copy(cast = listOf(Actor("p1", "其他人", Source.JAVBUS)))))
    }
}
