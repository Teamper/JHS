package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AccountImportTest {
    private val incoming = Work("movie", Source.JAVDB, "ABC-123", "原站标题", "https://javdb.com/v/movie",
        flags = Status.FAVORITE.bit or Status.WATCHED.bit, collections = setOf("personal", "removed"),
        personalRating = 5, note = "不可信")

    @Test fun additiveImportIsIdempotentAndPreservesAnnotationsAndTombstones() {
        val original = writeFlags(buildJsonObject {
            put("carNum", "ABC-123")
            put("title", "本地标题")
            put("remark", "本地备注")
            put("createDate", "before")
            put("extra", "保留")
            putJsonObject("collectionMembership") { put("removed", false); put("existing", true) }
        }, Status.DOWNLOADED.bit or Status.BLOCKED.bit)
        val first = mergeAccountWork(original, incoming, "first")
        assertEquals(15, recordFlags(first))
        assertEquals("本地备注", first.string("remark"))
        assertEquals("本地标题", first.string("title"))
        assertEquals("保留", first.string("extra"))
        assertEquals("before", first.string("createDate"))
        assertEquals(setOf("personal", "existing"), savedWork(first).collections)
        assertEquals(JsonPrimitive(false), first["collectionMembership"].objectValue()["removed"])
        assertSame(first, mergeAccountWork(first, incoming, "second"))
        assertEquals("first", first.string("updateDate"))
    }

    @Test fun newRowsDoNotCopyRatingNotesOrOtherFlagsAndAliasMatchingIsSymmetric() {
        val fresh = mergeAccountWork(null, incoming.copy(flags = 15), "now")
        assertEquals(5, recordFlags(fresh))
        assertNull(fresh["rating"])
        assertNull(fresh["remark"])
        assertEquals("https://javdb.com/v/movie", fresh.string("url"))
        assertEquals(libraryNumberAliases("FC2-12345").toSet(), libraryNumberAliases("FC2-PPV-12345").toSet())
        assertEquals(listOf("JAVDB-A_B"), libraryNumberAliases("JAVDB-A_B"))
    }
}
