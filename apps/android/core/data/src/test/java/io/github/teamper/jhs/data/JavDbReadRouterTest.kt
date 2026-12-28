package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.parsers.JavDbListMembershipRequired
import io.github.teamper.jhs.session.*
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class JavDbReadRouterTest {
    private val seed = Work("m1", Source.JAVDB, "ABC-123", "seed", "https://javdb.com/v/m1")
    private var time = 100L
    private var enabled = true
    private val paths = mutableListOf<String>()
    private val webLists = DetailBatch(listOf(RemoteList("web", "网页", "https://javdb.com/lists/web")))
    private val appList = """{"lists":[{"id":"app","name":"清单"}]}"""
    private val detail = """{"movie":{"id":"m1","number":"ABC-123","title":"App 详情"}}"""
    private fun router(reply: suspend (String) -> String) = JavDbReadRouter(JavDbAppReader { path, _, _ ->
        paths.add(path)
        Json.parseToJsonElement(reply(path)).jsonObject
    }, enabled = { enabled }, now = { time })

    @Test fun readsSettingWithoutMutatingBackupsAndRespectsExplicitOptOut() = runTest {
        assertTrue(javDbAppEnabled(null))
        assertTrue(javDbAppEnabled(buildJsonObject { put("enableJavDbApp", "yes") }))
        for (off in listOf(JsonPrimitive("no"), JsonPrimitive(false), JsonPrimitive(0))) {
            assertFalse(javDbAppEnabled(buildJsonObject { put("enableJavDbApp", off) }))
        }
        enabled = false
        val router = router { error("App disabled") }
        assertSame(webLists, router.related(seed, 1) { webLists })
        assertSame(seed, router.detail(seed) { seed })
        assertTrue(paths.isEmpty())
    }

    @Test fun repositoryTriesAppBeforeActualHtmlParserAndPreservesWebAccessErrors() = runTest {
        var webRequests = 0
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            webRequests++
            val html = if (chain.request().url.encodedPath.endsWith("related"))
                """<div id="lists"><a href="/lists/web">网页</a></div>"""
            else """<div class="review-list"><div class="review-item"><div class="content">网页短评</div></div></div>"""
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(html.toResponseBody()).build()
        }.build()
        var failed = false
        val router = router {
            if (failed) throw JavDbAppException(AppFailure.NETWORK)
            if (it.endsWith("related")) appList else """{"reviews":[{"content":"App 短评"}]}"""
        }
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp(transport)), { works, _ -> flowOf(works) }, appRouter = router)
        assertEquals("app", repository.relatedLists(seed, 1).items.single().id)
        assertEquals("App 短评", repository.reviews(seed, 1).items.single().text)
        assertEquals(0, webRequests)
        failed = true
        assertEquals("web", repository.relatedLists(seed, 1).items.single().id)
        assertEquals("网页短评", repository.reviews(seed, 1).items.single().text)
        assertEquals(2, webRequests)
        val denied = JavDbListMembershipRequired()
        assertSame(denied, runCatching { router.related(seed, 1) { throw denied } }.exceptionOrNull())
    }

    @Test fun cooldownIsPerCapabilityUntilProtocolRejectionAndOnlyOneCallerProbes() = runTest {
        val probe = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val router = router {
            when (paths.size) {
                1 -> throw JavDbAppException(AppFailure.RATE_LIMITED)
                2 -> """{"reviews":[]}"""
                3 -> { probe.complete(Unit); release.await(); appList }
                4 -> throw JavDbAppException(AppFailure.PROTOCOL_REJECTED)
                else -> appList
            }
        }
        assertSame(webLists, router.related(seed, 1) { webLists })
        time += 29_999
        assertSame(webLists, router.related(seed, 1) { webLists })
        assertTrue(router.reviews(seed, 1) { error("unexpected web") }.items.isEmpty())
        time++
        val first = async { router.related(seed, 1) { webLists } }
        probe.await()
        assertSame(webLists, router.related(seed, 1) { webLists })
        release.complete(Unit)
        assertEquals("app", first.await().items.single().id)
        assertSame(webLists, router.related(seed, 1) { webLists })
        assertNull(router.reviews(seed, 1) { DetailBatch(emptyList()) }.nextPage)
        assertEquals(4, paths.size)
        time += 300_000
        assertEquals("app", router.related(seed, 1) { webLists }.items.single().id)
    }

    @Test fun malformedStreakCoolsDownButAuthAndNotFoundNeverDo() = runTest {
        val router = router {
            when (paths.size) {
                1, 2, 3 -> throw JavDbAppException(AppFailure.AUTH_REQUIRED)
                4 -> throw JavDbAppException(AppFailure.RESOURCE_MISSING)
                else -> "{}"
            }
        }
        repeat(10) { assertSame(webLists, router.related(seed, 1) { webLists }) }
        assertEquals(7, paths.size)
        router.reset()
        router.related(seed, 1) { webLists }
        assertEquals(8, paths.size)
    }

    @Test fun webFirstRecoversDetailAndNumberLookupsAndKeepsValidWebFields() = runTest {
        val router = router {
            when (it) {
                "/v2/search" -> """{"movies":[{"id":"m1","number":"ABC-123"}]}"""
                "/v4/movies/m1" -> detail
                "/v1/movies/m1/magnets" -> """{"magnets":[{"hash":"${"b".repeat(40)}","cnsub":true}]}"""
                else -> error("unknown path")
            }
        }
        val fromWeb = seed.copy(title = "网页详情", magnets = listOf(Magnet("uri", "web")))
        assertSame(fromWeb, router.detail(seed) { fromWeb })
        assertTrue(paths.isEmpty())
        val fallback = router.detail(seed) { throw IOException() }
        assertEquals("App 详情", fallback.title)
        assertTrue(fallback.magnets.single().subtitle)
        assertEquals(listOf("/v4/movies/m1", "/v1/movies/m1/magnets"), paths)
        val supplemented = router.detail(seed) { fromWeb.copy(magnets = emptyList()) }
        assertEquals("网页详情", supplemented.title)
        assertEquals(fallback.magnets, supplemented.magnets)
        val local = seed.copy(id = "ABC-123", url = null)
        assertEquals("m1", router.detail(local) { local }.id)
        assertEquals("m1", router.list(CatalogQuery(text = "ABC-123")) { CatalogPage() }.works.single().id)
        assertEquals(2, paths.count { it == "/v2/search" })
    }

    @Test fun onlyLibraryFallsThroughFuzzyCoverlessAndFailedWebResultsToExactAppDetail() = runTest {
        val query = CatalogQuery(text = "ZEX-363")
        val fuzzy = CatalogPage(listOf(seed.copy(number = "ZEX-3630")), nextPage = 2)
        val rejected = seed.copy(number = query.text, cover = "https://invalid.example/a.jpg")
        val router = router { path ->
            when (path) {
                "/v2/search" -> """{"movies":[{"id":"m1","number":"ZEX-363"},{"id":"m2","number":"ZEX-3630"}]}"""
                "/v4/movies/m1" -> """{"movie":{"id":"m1","number":"ZEX-363","title":"App 标题",
                    "cover_url":"https://jdforrepam.com/rhe951l4q/covers/a.jpg"}}"""
                else -> error("unexpected path")
            }
        }
        assertSame(fuzzy, router.list(query) { fuzzy })
        val good = CatalogPage(listOf(rejected.copy(cover = "https://jdbstatic.com/good.jpg")))
        assertSame(good, router.libraryList(query, null) { good })
        assertTrue(paths.isEmpty())
        for (web in listOf(fuzzy, CatalogPage(listOf(rejected)), CatalogPage(), null)) {
            val result = router.libraryList(query, null) { web ?: throw IOException() }
            val best = requireNotNull(result.works.bestLibraryCard(query, null))
            assertEquals("https://c0.jdbstatic.com/covers/a.jpg", best.cover)
            assertEquals("App 标题", best.title)
        }
        assertEquals(4, paths.count { it == "/v2/search" })
        assertEquals(4, paths.count { it == "/v4/movies/m1" })
    }

    @Test fun exactAppSearchUsesArtworkEvenWhenDetailIsUnavailableAndHonorsGates() = runTest {
        val query = CatalogQuery(text = "YMDD-505")
        val web = CatalogPage(listOf(seed))
        val router = router { path ->
            if (path == "/v2/search") """{"movies":[{"id":"a","number":"YMDD-505"},
                {"id":"b","number":"YMDD-505","thumb_url":"https://jdforrepam.com/rhe951l4q/thumbs/b.jpg"}]}"""
            else throw JavDbAppException(AppFailure.RATE_LIMITED)
        }
        repeat(2) {
            val cards = router.libraryList(query, null) { web }.works
            assertEquals("https://c0.jdbstatic.com/thumbs/b.jpg", cards.bestLibraryCard(query, null)?.cover)
        }
        assertEquals(listOf("/v2/search", "/v4/movies/b", "/v2/search"), paths)
        enabled = false
        assertSame(web, router.libraryList(query, null) { web })
        assertTrue(runCatching { router.libraryList(query, null) { throw CancellationException() } }
            .exceptionOrNull() is CancellationException)
        assertEquals(3, paths.size)
    }

    @Test fun idOnlyLookupCanSupplyMissingMetadataWithoutSearchingOrReusingWebAccessErrors() = runTest {
        val router = router { if (it.endsWith("magnets")) throw JavDbAppException(AppFailure.AUTH_REQUIRED) else detail }
        val local = seed.copy(url = null, number = null, eligible = false)
        val result = router.detail(local) { local }
        assertEquals("ABC-123", result.number)
        assertEquals("https://javdb.com/v/m1", result.url)
        assertTrue(result.magnets.isEmpty())
        assertEquals(listOf("/v4/movies/m1", "/v1/movies/m1/magnets"), paths)
    }

    @Test fun identityMismatchAndInvalidOriginCannotAttachResources() = runTest {
        val router = router { detail.replace("ABC-123", "ABC-124") }
        val failure = IOException()
        assertSame(failure, runCatching { router.detail(seed) { throw failure } }.exceptionOrNull())
        val wrong = seed.copy(url = "https://example.org/v/m1")
        assertSame(wrong, router.detail(wrong) { wrong })
        assertTrue(runCatching { router.related(wrong, 1) { webLists } }.exceptionOrNull() is IllegalArgumentException)
        assertEquals(listOf("/v4/movies/m1"), paths)
    }

    @Test fun cancellationAndSessionResetDoNotFallThroughToWebOrFillCache() = runTest {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val router = router {
            if (it.endsWith("related")) throw CancellationException()
            if (paths.size == 2) { started.complete(Unit); release.await() }
            if (it.endsWith("magnets")) """{"magnets":[]}""" else detail
        }
        assertTrue(runCatching { router.related(seed, 1) { error("web") } }.exceptionOrNull() is CancellationException)
        val repo = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) }, appRouter = router) {
            throw IOException()
        }
        val pending = async { runCatching { repo.detail(seed) } }
        started.await()
        repo.invalidateSession("javdb")
        release.complete(Unit)
        assertTrue(pending.await().exceptionOrNull() is CancellationException)
        assertEquals("App 详情", repo.detail(seed).title)
        assertEquals(2, paths.count { it == "/v4/movies/m1" })
    }
}
