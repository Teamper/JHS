package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ActorImportTest {
    @Test fun repeatingFollowOrImportPreservesLocalIdentityMetadataAndCachedReleases() {
        val rows = Json.parseToJsonElement("""[
            {"starId":"javbus:abc","name":"JavBus","newVideoList":["OLD-001"]},
            {"starId":"abc","name":"本地名","coverUrl":"local","actressProfile":{"height":"165"},
             "actressType":"local","newVideoList":[{"carNum":"ABC-123"}],"custom":42},
            {"starId":123,"url":"https://www.javbus.com/star/123","name":"Legacy"}
        ]""").jsonArray
        val actor = Actor("abc", "原站名", Source.JAVDB, "remote", "remote", 170)
        val followed = mergeFollowedActors(rows, listOf(actor))
        assertEquals(rows.size, followed.size)
        assertEquals(rows[0], followed[0])
        assertEquals(rows[2], followed[2])
        for ((key, value) in rows[1].jsonObject) assertEquals(value, followed[1].jsonObject[key])
        assertEquals(170L, followed[1].jsonObject.number("jhsNativeHeightCm"))
        val remote = actor.copy(id = "123")
        val imported = mergeFollowedActors(followed, listOf(actor, remote, remote))
        assertEquals(4, imported.size)
        assertEquals("123", imported.last().jsonObject.string("starId"))
        assertTrue(imported.last().jsonObject["newVideoList"]!!.jsonArray.isEmpty())
        assertEquals(imported, mergeFollowedActors(imported, listOf(actor, remote)))
    }
}
