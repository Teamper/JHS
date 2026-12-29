package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.AppFailure
import io.github.teamper.jhs.session.JavDbAppException
import io.github.teamper.jhs.session.JavDbAppReader
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class JavDbAppCatalogTest {
    private var response = "{}"
    private var path = ""
    private var params = emptyMap<String, String>()
    private var authenticated = false
    private val app = JavDbAppCatalog(JavDbAppReader { route, query, auth ->
        path = route
        params = query
        authenticated = auth
        Json.parseToJsonElement(response).jsonObject
    })

    @Test fun relatedMapsListIdentityCountsAndPagination() = runTest {
        response = """{"lists":[{"id":"l_1","name":"推荐","movies_count":"23"},{"id":2,"name":"新作"}],
            "pagination":{"total_count":41}}"""
        val batch = app.listRelated("m-1", 2)
        assertEquals("/v1/lists/related", path)
        assertEquals(mapOf("movie_id" to "m-1", "limit" to "20", "page" to "2"), params)
        assertFalse(authenticated)
        assertEquals(3, batch.nextPage)
        assertEquals(RemoteList("l_1", "推荐", "https://javdb.com/lists/l_1", 23), batch.items.first())
        assertNull(batch.items.last().count)
        response = """{"lists":[],"has_next":false,"next_page":2}"""
        assertEquals(DetailBatch<RemoteList>(emptyList()), app.listRelated("m-1", 1))
    }

    @Test fun reviewsCountNullSlotsAndHonorServerPaging() = runTest {
        val item = """{"id":31,"username":"A","content":"好看","score":4,"created_at":"今天","likes_count":"6"}"""
        response = """{"reviews":[$item,{"content":"匿名"},null,null,null,null,null,null,null,null]}"""
        val batch = app.listReviews("M1", 3)
        assertEquals("/v1/movies/M1/reviews", path)
        assertEquals(mapOf("limit" to "10", "page" to "3"), params)
        assertFalse(authenticated)
        assertEquals(4, batch.nextPage)
        assertEquals(Comment("A", "好看", "今天", "31", 4, 6), batch.items.first())
        assertEquals("匿名用户", batch.items.last().author)
        response = """{"reviews":[null],"pagination":{"next_page":null,"total_pages":9}}"""
        assertNull(app.listReviews("M1", 1).nextPage)
        response = """{"reviews":[null],"pagination":{"has_next":true}}"""
        assertNull(app.listReviews("M1", 9999).nextPage)
    }

    @Test fun rejectsMalformedRowsAndPathsBeforeProducingLinks() = runTest {
        for (invalid in listOf("{}", """{"lists":[null]}""", """{"lists":[{"id":true,"name":"A"}]}""",
            """{"lists":[{"id":"../x","name":"A"}]}""")) {
            response = invalid
            val error = runCatching { app.listRelated("m", 1) }.exceptionOrNull() as JavDbAppException
            assertEquals(AppFailure.MALFORMED, error.reason)
        }
        response = """{"reviews":[1]}"""
        assertTrue(runCatching { app.listReviews("m", 1) }.exceptionOrNull() is JavDbAppException)
        path = ""
        assertTrue(runCatching { app.listReviews("x/y", 1) }.isFailure)
        assertTrue(runCatching { app.listRelated("x", 0) }.isFailure)
        assertEquals("", path)
    }

    @Test fun numberResolutionPrefersExactAndRejectsAmbiguousOrContradictoryMatches() = runTest {
        response = """{"movies":[{"number":"ZZ123","id":1},{"number":"ZZ-123","id":"right"}]}"""
        assertEquals("right", app.resolveMovie("zz-123"))
        assertEquals("/v2/search", path)
        assertEquals("ZZ-123", params["q"])
        assertTrue(authenticated)
        response = """{"movies":[{"number":"ZZ123","id":1},{"number":"ZZ123","id":2}]}"""
        assertNull(app.resolveMovie("ZZ-123"))
        val seed = Work("a", Source.FC2, "FC2-123", "seed", eligible = false)
        response = """{"movie":{"id":"a","number":"FC2-PPV-123","title":"详情","score":"4.1","duration":120,
            "actors":[{"id":12,"name":"演员"},{"name":"待确认"}],"cover_url":"https://evil.test/cover",
            "preview_images":[{"large_url":"http://javdb.com/x"},{"thumb_url":"https://img.jdbstatic.com/y"}]}}"""
        val detail = app.getDetail(seed, "a")
        assertEquals("/v4/movies/a", path)
        assertEquals("FC2-123", detail.number)
        assertEquals("详情", detail.title)
        assertEquals(4.1, detail.publicRating)
        assertEquals(listOf("演员", "待确认"), detail.actorNames)
        assertEquals(listOf("12"), detail.cast.map { it.id })
        assertEquals("https://img.jdbstatic.com/y", detail.stills.single().url)
        assertNull(detail.cover)
        assertFalse(detail.eligible)
        assertTrue(runCatching { app.getDetail(seed, "b") }.isFailure)
        assertTrue(runCatching { app.getDetail(seed.copy(number = "FC2-124"), "a") }.isFailure)
    }

    @Test fun onlyTrustedProxyImagePathsAreRestoredOnTheCdn() = runTest {
        val seed = Work("m1", Source.JAVDB, "YMDS-309", "")
        response = """{"movie":{"id":"m1","number":"YMDS-309",
            "cover_url":"https://jdforrepam.com/rhe951l4q/covers/ab/a.jpg?token=discard",
            "preview_images":[{"thumb_url":"https://jdforrepam.com/rhe951l4q/thumbs/a.jpg"}]}}"""
        val card = app.getDetail(seed, "m1")
        assertEquals("https://c0.jdbstatic.com/covers/ab/a.jpg", card.cover)
        assertEquals("https://c0.jdbstatic.com/thumbs/a.jpg", card.stills.single().thumbnail)
        for (url in listOf("https://jdforrepam.com.example/rhe951l4q/covers/a.jpg",
            "https://jdforrepam.com:8443/x/thumbs/a", "http://jdforrepam.com/x/covers/a",
            "https://jdforrepam.com/x/api/profile", "https://user@jdforrepam.com/x/covers/a")) {
            response = """{"movie":{"number":"YMDS-309","cover_url":"$url"}}"""
            assertNull(app.getDetail(seed, "m1").cover)
        }
    }

    @Test fun magnetsNormalizeDeduplicateAndRejectInjectedParameters() = runTest {
        val hash = "A".repeat(40)
        response = """{"magnets":[{"hash":"$hash","name":"第一项","cnsub":true,"size":42,"seeders":7},
            {"hash":"${hash.lowercase()}"},{"hash":"$hash&tr=other"}]}"""
        val item = app.listMagnets("a").single()
        assertEquals("/v1/movies/a/magnets", path)
        assertTrue(authenticated)
        assertEquals("magnet:?xt=urn:btih:${hash.lowercase()}", item.uri)
        assertTrue(item.subtitle)
        assertEquals(7, item.seeders)
        response = """{"magnets":[{"hash":"$hash&tr=other"}]}"""
        assertTrue(runCatching { app.listMagnets("a") }.exceptionOrNull() is JavDbAppException)
    }
}
