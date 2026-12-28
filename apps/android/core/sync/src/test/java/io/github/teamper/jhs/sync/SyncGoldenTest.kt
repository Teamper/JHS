package io.github.teamper.jhs.sync

import java.io.File
import io.github.teamper.jhs.model.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SyncGoldenTest {
    private val golden = Json.parseToJsonElement(
        File(System.getProperty("jhs.repository"), "tests/fixtures/sync-computation-golden.json").readText()
    ).jsonObject

    @Test fun versionFourRoundTripPreservesJavDbKeysAndBothCollectionFormats() {
        val uuid = "1234abcd-2345-4789-89ab-0123456789ab"
        val data = PortableData.normalize(Json.parseToJsonElement("""{
            "data_version":4, "setting":{"jhsNativeCollections":{"$uuid":"旧清单","c-new":"新清单"}},
            "car_list":[{"carNum":"JAVDB-A_B","collectionMembership":{"$uuid":true,"c-new":true}},
                {"carNum":"JAVDB-A-B","collectionMembership":{"$uuid":false}}],
            "personal_ratings":{"JAVDB-VPKBR":{"rating":4,"updatedAt":"2026-12-01T00:00:00Z"}}
        }""").jsonObject)
        val model = SyncModel.diff(SyncModel.empty(), buildJsonObject {}, SyncModel.project(data), golden.getValue("version").jsonArray).model
        SyncModel.validate(model)
        val restored = SyncModel.materialize(model, buildJsonObject {})
        val works = restored["car_list"].arrayValue().map { savedWork(it.jsonObject) }.associateBy(Work::number)
        assertEquals(setOf(uuid, "c-new"), works.getValue("JAVDB-A_B").collections)
        assertTrue(works.getValue("JAVDB-A-B").collections.isEmpty())
        assertEquals(data["setting"], restored["setting"])
        assertEquals(data["personal_ratings"], restored["personal_ratings"])
    }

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
