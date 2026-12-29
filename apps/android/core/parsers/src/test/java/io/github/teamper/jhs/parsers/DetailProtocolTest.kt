package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import io.github.teamper.jhs.session.JhsHttp
import org.junit.Assert.*
import org.junit.Test

class DetailProtocolTest {
    private fun fixture(name: String) = File(System.getProperty("jhs.repository"), "tests/fixtures/integrations/$name.html").readText()
    private val work = Work("sample", Source.JAVDB, "ABC-123", "样本", "https://javdb.com/v/sample?lang=zh")
    private val store = SheetSource.JAVSTORE
    private val article = "https://javstore.net/ABC-123-pn.html".toHttpUrl()

    @Test fun publicTabsUseRealPageParametersAndListWorkLinksUseTheSameCatalog() = runBlocking {
        val paths = mutableListOf<String>()
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val url = request.url
            paths += url.toString()
            val fixture = when (url.encodedPath) {
                "/v/sample/reviews/lastest" -> "web-short-reviews"
                "/v/sample/lists/related" -> "web-related-lists"
                "/lists/abc7" -> "actor-movies"
                else -> throw java.io.IOException("unexpected request")
            }
            if (url.encodedPath.startsWith("/v/") && request.header("X-Requested-With") != "XMLHttpRequest")
                throw java.io.IOException("missing tab header")
            Response.Builder().request(request).code(200).protocol(Protocol.HTTP_1_1).message("OK")
                .body(fixture("javdb/$fixture").toResponseBody()).build()
        }.build()
        val service = CatalogService(JhsHttp(transport))
        assertEquals("review-item-17", service.reviews(work, 2).items.single().id)
        val list = service.relatedLists(work, 1).items.single()
        val linked = service.listWorks(list.id, 3).works.single()
        assertEquals("https://javdb.com/v/a", linked.url)
        assertEquals(listOf("https://javdb.com/v/sample/reviews/lastest?page=2",
            "https://javdb.com/v/sample/lists/related", "https://javdb.com/lists/abc7?page=3"), paths)
        assertTrue(runCatching { service.listWorks("../users", 2) }.isFailure)
    }

    @Test fun reviewMetadataLineBreaksAndStrictNextPage() {
        val url = JavDbTabs.endpoint(work, 1, true)
        assertEquals("https://javdb.com/v/sample/reviews/lastest?page=1", url.toString())
        val html = fixture("javdb/web-short-reviews")
        val page = JavDbTabs.reviews(html, url)
        assertEquals(Comment("测试昵称", "示例\n第二行 <img>", "2026-12-14", "review-item-17", 1, 2), page.items.single())
        assertNull(page.nextPage)
        val next = html.replace("</nav>", """<a rel="next" href="?page=2">next</a></nav>""")
        assertEquals(2, JavDbTabs.reviews(next, url).nextPage)
        assertNull(JavDbTabs.reviews(next, JavDbTabs.endpoint(work, 2, true)).nextPage)
        assertThrows(CatalogAccessRequired::class.java) { JavDbTabs.reviews("need_login", url) }
        assertThrows(IllegalArgumentException::class.java) { JavDbTabs.reviews("<main>error</main>", url) }
    }

    @Test fun onlyCanonicalPublicListsAndSameMoviePaginationSurvive() {
        val url = JavDbTabs.endpoint(work, 1, false)
        assertEquals("https://javdb.com/v/sample/lists/related", url.toString())
        val html = fixture("javdb/web-related-lists")
        val result = JavDbTabs.relatedLists(html, url)
        assertEquals(RemoteList("abc7", "清单 <示例>", "https://javdb.com/lists/abc7"), result.items.single())
        assertEquals(2, result.nextPage)
        assertEquals(1012, JavDbTabs.relatedLists(html.replace("</strong>", "</strong><span>1,012 部作品</span>"), url).items.single().count)
        for (path in listOf("https://example.org/?page=2", "/v/other/lists/related?page=2", "?page=4", "?page=2&page=1")) {
            assertNull(JavDbTabs.relatedLists(html.replace("?page=2", path), url).nextPage)
        }
        assertFalse(JavDbTabs.supports(work.copy(id = "other")))
    }

    @Test fun shortReviewTabDistinguishesSignInEmptyAndBrokenResponses() {
        val url = JavDbTabs.endpoint(work, 1, true)
        val panel = """<article class="video-panel"><h4>短评</h4><div class="message-body">No reviews yet</div></article>"""
        assertTrue(JavDbTabs.reviews(panel, url).items.isEmpty())
        val gated = panel.replace("No reviews yet", """<a href="/login">登录后查看短评</a>""")
        assertThrows(CatalogAccessRequired::class.java) { JavDbTabs.reviews(gated, url) }
        val empty = """<dl class="review-items"><p>暫無短評</p></dl><a rel="next" href="?page=2">下一页</a>"""
        assertNull(JavDbTabs.reviews(empty, url).nextPage)
        assertThrows(IllegalArgumentException::class.java) { JavDbTabs.reviews(empty.replace("暫無短評", "error"), url) }
        val alternate = """<div class="review-list"><div class="item"><div class="content">短评正文</div></div></div>"""
        assertEquals("短评正文", JavDbTabs.reviews(alternate, url).items.single().text)
    }

    @Test fun btsowSearchConvertsOnlySameSiteHashLinksAndRecognizesRealEmptyResults() {
        val base = "https://so2.btsow.top/search?key=Ubuntu".toHttpUrl()
        val html = fixture("torrent-sources/btsow-results")
        val rows = ProviderParser.externalMagnets(html, base)
        assertEquals(2, rows.size)
        assertEquals("Ubuntu 中文样本", rows.first().title)
        assertEquals("1.50 GB · 2026-10-01", rows.first().metadata)
        assertEquals("0".repeat(40), CatalogParser.magnetHash(rows.last().uri))
        assertEquals(1, ProviderParser.externalMagnets(html.replace("https://so2.btsow.top", "https://other.invalid"), base).size)
        assertTrue(ProviderParser.externalMagnets(fixture("torrent-sources/btsow-empty"), base).isEmpty())
        assertThrows(IllegalArgumentException::class.java) { ProviderParser.externalMagnets("<main>error</main>", base) }
    }

    @Test fun sukebeiSearchSkipsCommentLinksAndUnrelatedCodesWithoutMistakingResolutionForDigits() {
        val base = "https://sukebei.nyaa.si/".toHttpUrl()
        val html = fixture("torrent-sources/sukebei-comments")
        val rows = ProviderParser.externalMagnets(html, base, "FC2-PPV-1234567")
        assertEquals(listOf("FC2-PPV-1234567 中文字幕样本", "FC2-PPV-1234567 no comments", "FC2 1234567 文本标题"),
            rows.map { it.title })
        assertTrue(rows.first().subtitle)
        assertEquals(12, rows.first().seeders)
        assertTrue(ProviderParser.externalMagnets(html, base, "FC2-123456").isEmpty())
        val sample = html.replace("ABC-999 unrelated", "ABC123 1080p")
        assertEquals("ABC123 1080p", ProviderParser.externalMagnets(sample, base, "ABC-123").single().title)
    }

    @Test fun cardScopesPaddingAndArticleIdsCannotBecomeOtherWorkNumbers() {
        fun articles(name: String, number: String) = SheetParser.articles(fixture("javstore/$name"), store.search(number), number)
        assertEquals(4, articles("search-article-ids", "IPZZ-479").size)
        assertEquals(1, articles("search-dmm-padding", "SONE-917").size)
        assertEquals(1, articles("search-dmm-prefix", "NHDTC-262").size)
        assertEquals(1, articles("search-title-date", "SNOS-439").size)
        assertEquals(1, articles("search-fc2-4995326", "FC2-PPV-4995326").size)
        assertEquals(1, articles("first-open-search", "ABC-170").size)
        assertEquals(1, articles("gana-search", "GANA-3471").size)
        assertEquals(4, articles("msfh-search", "MSFH-021").size)
        assertEquals(listOf("/grid-first.html", "/legacy-ABC-123-pn.html", "/abc_123-final.html"),
            articles("grid-search", "ABC-123").map { it.encodedPath })
    }

    @Test fun exactJavStoreSearchContinuesPastFiveAndKeepsTheSeventhIfTheSixthIsWrong() = runBlocking {
        val search = fixture("javstore/midv-search")
        val detail = fixture("javstore/midv-detail")
        for (wrongSixth in listOf(false, true)) {
            val paths = mutableListOf<String>()
            val lookup = SheetLookup { url ->
                paths += url.encodedPath.substringBefore('-')
                SheetPage(url, when (paths.last()) {
                    "/search" -> search
                    "/447638" -> if (wrongSixth) detail.replace("midv-233_s", "midv-234_s") else detail
                    "/275530" -> if (wrongSixth) detail else "<main/>"
                    else -> "<main><article><h1>MIDV-233</h1><img src='/cover.jpg'></article></main>"
                })
            }
            val image = lookup.load(store, "MIDV-233", false).single()
            assertEquals(MatchConfidence.CONFIRMED, image.confidence)
            assertTrue(image.url.encodedPath.endsWith("midv-233_s.jpg"))
            assertEquals(listOf("/search", "/275494", "/276042", "/276442", "/277389", "/282577", "/447638", "/275530"), paths)
        }
    }

    @Test fun exactCardsOutrankWeakCardsAndCoverAliasesRequireTheCompleteStructure() {
        val target = "TENN-052"
        fun articles(html: String) = SheetParser.articles(html, store.search(target), target)
        val cards = fixture("javstore/tenn-search")
        assertEquals(2, articles(cards).size)
        assertTrue(articles(cards.replace("tenn00052", "tenn00053").replace("tenn052", "tenn053")).isEmpty())
        assertTrue(articles(cards.replace("pics.dmm.co.jp", "pics.dmm.co.jp.example")).isEmpty())
        assertTrue(articles(cards.replace("TENN-052 Fixture", "TENN-052 ABC-123")).isEmpty())
        assertTrue(articles(cards.replace("TENN-052 Fixture", "TENN-052 CASE-01")).isEmpty())
        assertTrue(articles("""<a href="/TENN-052.html"><img src="/1tenn00053pl.jpg">TENN-052</a>""").isEmpty())
        assertEquals(1, SheetParser.articles("""<a href="/SDAB-123.html">SDAB-123</a>""", store.search("SDAB-123"), "SDAB-123").size)
        val weak = """<a href="/first.html"><img src="/TENN-052.jpg"></a>"""
        val exact = """<a href="/second.html"><h3>TENN-052 Fixture Chapter04</h3></a>"""
        assertEquals(listOf("/second.html", "/first.html"), articles(weak + exact).map { it.encodedPath })
        assertTrue(SheetParser.articles(fixture("javstore/gana-search").replace("/3471/", "/3472/"),
            store.search("GANA-3471"), "GANA-3471").isEmpty())
        assertEquals("FC2-PPV-123456", store.search("FC2-123456").queryParameter("q"))
        assertEquals(store.search("FC2-123456"), store.search("FC2-PPV-123456"))
    }

    @Test fun confirmedAndCandidateViewersAreResolvedAndRankedDespiteBrokenSiblings() = runBlocking {
        val lookup = SheetLookup { url ->
            SheetPage(url, when (url.host) {
                "javstore.net" -> if (url.encodedPath == "/search") """<a href="/JUY-738-pn.html">JUY-738</a>"""
                else """<main><article><h1>JUY-738</h1>
                    <a href="https://www.imagetwist.com/aaaaaaaaaaaa/opaque.jpg">CLICK HERE!</a>
                    <a href="https://imagetwist.com/bbbbbbbbbbbb/JUY-738.jpg">CLICK HERE!</a>
                    <a href="https://imagetwist.com/i4mdj5lrvazr/JUY-738.jpg">CLICK HERE!</a>
                    <a href="/JUY-738_s.jpg">CLICK HERE!</a>
                    <a href="/JUY-739_s.jpg">CLICK HERE!</a>
                </article></main>"""
                "www.imagetwist.com" -> """<img class="pic" src="https://img119.imagetwist.com/i/1/aaaaaaaaaaaa.jpg/opaque.jpg">"""
                else -> if (url.encodedPath.startsWith("/bbb")) throw java.io.IOException("offline")
                    else fixture("javstore/juy-imagetwist")
            })
        }
        val matches = lookup.load(store, "JUY-738", false)
        assertEquals(listOf(MatchConfidence.CONFIRMED, MatchConfidence.CONFIRMED, MatchConfidence.CANDIDATE),
            matches.map { it.confidence })
        assertEquals(listOf("img119.imagetwist.com", "javstore.net", "img119.imagetwist.com"), matches.map { it.url.host })
        assertTrue(matches.last().url.encodedPath.endsWith("/aaaaaaaaaaaa.jpg/opaque.jpg"))
    }

    @Test fun providerRedirectsUseFinalBaseAndRejectDowngradesLoopsAndOtherProviders() = runBlocking {
        val requests = mutableListOf<String>()
        var redirect = "https://www.javstore.net/results/"
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            requests += request.url.toString()
            val first = request.url.encodedPath == "/search"
            val html = when (request.url.encodedPath) {
                "/results/" -> """<main><a href="ABC-123.html">ABC-123</a></main>"""
                "/results/ABC-123.html" -> """<main><a href="ABC-123_s.jpg">CLICK HERE!</a></main>"""
                else -> ""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("OK")
                .code(if (first) 302 else 200).apply { if (first) header("Location", redirect) }
                .body(html.toResponseBody()).build()
        }.build()
        val media = MediaService(JhsHttp(transport))
        assertEquals("https://www.javstore.net/results/ABC-123_s.jpg",
            media.sheets(store, "ABC-123", false).single().url.toString())
        for (bad in listOf("http://javstore.net/", "https://javstore.net.invalid/", "https://javfree.me/",
            "https://user@javstore.net/", "https://javstore.net:8443/", store.search("ABC-123").toString())) {
            requests.clear()
            redirect = bad
            assertTrue(runCatching { media.sheets(store, "ABC-123", true) }.isFailure)
            assertEquals(listOf(store.search("ABC-123").toString()), requests)
        }
    }

    @Test fun noMixedSheetsOrCoverStillsAndNoUnconfirmedAutoDisplay() {
        fun images(name: String, number: String) = SheetParser.images(fixture("javstore/$name"),
            ("https://javstore.net/$number-pn.html").toHttpUrl(), number)
        assertEquals("/XYZ-987_s.jpg", images("first-open-detail", "XYZ-987").single().url.encodedPath)
        assertEquals("/ABC-123.jpg", images("detail-conflicting-link", "ABC-123").single().url.encodedPath)
        assertTrue(images("detail-small-preview", "ABC-123").isEmpty())
        assertTrue(images("msfh-detail-1", "MSFH-021").isEmpty())
        assertTrue(images("msfh-detail-2", "MSFH-021").isEmpty())
        assertEquals(MatchConfidence.CONFIRMED, images("msfh-detail-3", "MSFH-021").single().confidence)
        assertEquals(2, images("tenn-detail-1", "TENN-052").count { it.url.isHttps })
        assertEquals(MatchConfidence.CONFIRMED, images("gana-detail", "GANA-3471").single().confidence)
        val html = """<main><h1>ABC-123</h1><a href="/opaque_s.jpg">CLICK HERE!</a></main>"""
        assertEquals(MatchConfidence.CANDIDATE, SheetParser.images(html, article, "ABC-123").single().confidence)
        assertTrue(ProviderParser.longImages(html, article, "ABC-123").isEmpty())
        assertTrue(SheetParser.images(html.replace("opaque", "ABC-1234"), article, "ABC-123").isEmpty())
        assertTrue(SheetParser.images(html.replace("ABC-123", "XYZ-999"), article, "ABC-123").isEmpty())
        val viewer = images("juy-detail", "JUY-738").single()
        assertTrue(SheetParser.imageTwist(fixture("javstore/juy-imagetwist"), viewer.url, "JUY-738")!!.encodedPath.contains("i4mdj5lrvazr.jpg"))
    }

    @Test fun otherProvidersOnlyAcceptTheirOwnScreenshotAssets() {
        for (source in listOf(SheetSource.PROJECTJAV, SheetSource.JAVFREE)) {
            val id = source.name.lowercase()
            val target = SheetParser.articles(fixture("$id/search"), source.search("SSIS-001"), "SSIS-001").single()
            val sheet = SheetParser.images(fixture("$id/detail"), target, "SSIS-001").single()
            assertEquals(MatchConfidence.CONFIRMED, sheet.confidence)
            assertTrue(sheet.url.host.endsWith("." + source.domain))
        }
    }

    @Test fun failuresAndEmptyLookupsAreCachedSeparatelyAndCancellationIsNeverCached() = runBlocking {
        var calls = 0
        val lookup = SheetLookup {
            when (++calls) {
                1 -> throw CancellationException()
                2 -> error("offline")
                else -> SheetPage(it, "<main></main>")
            }
        }
        repeat(3) { runCatching { lookup.load(store, "ABC-123", false) } }
        assertEquals(2, calls)
        assertTrue(lookup.load(store, "ABC-123", true).isEmpty())
        assertTrue(lookup.load(store, "ABC-123", false).isEmpty())
        assertTrue(lookup.load(store, "ABC-124", false).isEmpty())
        assertEquals(4, calls)
    }

    @Test fun reviewFormsRequireTheRightMovieAndExplicitScoreAndPreserveOriginalText() {
        val movie = "https://javdb.com/v/fixture-id".toHttpUrl()
        val data = Work("fixture-id", Source.FC2, "FC2-PPV-4995326", "样本", movie.toString())
        fun form(name: String) = org.jsoup.Jsoup.parse(fixture("javdb/fc2-web-review-$name"), movie.toString())
        val page = form("unmarked")
        assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(page, movie, data, true, null) }
        assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(page, movie, data.copy(number = "ABC-123"), true, 3) }
        assertEquals("/v/fixture-id/reviews/want_to_watch", ReviewForm.prepare(page, movie, data, false, null)!!.url.encodedPath)
        val want = form("want-watch")
        want.selectFirst("textarea")!!.text("我的原评")
        assertNull(ReviewForm.prepare(want, movie, data, false, null))
        val body = ReviewForm.prepare(want, movie, data, true, 3)!!.body
        val values = (0 until body.size).associate { body.name(it) to body.value(it) }
        assertEquals("我的原评", values["video_review[content]"])
        assertEquals("3", values["video_review[score]"])
        assertNull(ReviewForm.prepare(form("watched"), movie, data, true, 3))
        assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(form("watched"), movie, data, false, null) }
    }
}
