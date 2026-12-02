package io.github.teamper.jhs.sync

import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SyncGoldenTest {
    private val golden = Json.parseToJsonElement(
        File(System.getProperty("jhs.repository"), "tests/fixtures/sync-computation-golden.json").readText()
    ).jsonObject

    @Test fun repositoryGolden() {
        val data = golden.getValue("data").jsonObject
        val after = golden.getValue("changed").jsonObject
        val before = SyncModel.project(data)
        assertEquals(golden["projection"], before)
        val original = SyncModel.diff(SyncModel.empty(), JsonObject(emptyMap()), before, golden.getValue("version").jsonArray).model
        assertEquals(golden["model"], original)
        val v2 = JsonArray(listOf(JsonPrimitive(2), golden.getValue("version").jsonArray[1]))
        val difference = SyncModel.diff(original, before, SyncModel.project(after), v2)
        assertEquals(golden["difference"], buildJsonObject { put("model", difference.model); put("changed", difference.changed) })
        val joined = SyncModel.join(original, difference.model)
        assertEquals(golden["joined"], joined)
        assertEquals(golden["visible"], SyncModel.visible(joined))
        val expected = JsonObject(golden.getValue("materialized").jsonObject + ("personal_ratings" to JsonObject(emptyMap())))
        assertEquals(expected, SyncModel.materialize(joined, data, setOf("a1")))
        assertEquals(golden.getValue("canonical").jsonPrimitive.content, SyncModel.canonical(joined))
    }
}
