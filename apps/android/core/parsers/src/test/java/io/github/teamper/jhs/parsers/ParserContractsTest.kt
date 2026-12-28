package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import java.io.File
import org.jsoup.Jsoup
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class ParserContractsTest {
    private val repository = File(requireNotNull(System.getProperty("jhs.repository")))
    private fun fixture(name: String) = File(repository, "tests/fixtures/$name").readText()
    private fun url(value: String) = requireNotNull(SessionBoundary.https(value))

    @Test fun javDbLabelKeysKeepDistinctPunctuationAndRequireConsistentNativeEvidence() {
        val html = fixture("integrations/javdb/android-label-identity.html")
        val list = CatalogParser.list(html, url("https://javdb.com/"), CatalogQuery()).works
        assertEquals(listOf("JAVDB-A_B", "JAVDB-A-B", "JAVDB-VPKBR"), list.filter(Work::eligible).map(Work::number))
        assertEquals("JAVDB-A_B", normalizeNumber(" javdb-a_b "))
        assertEquals("ABC-123", normalizeNumber("abc_123"))
        val first = list.first()
        val target = url("https://javdb.com/v/a_b/")
        val detail = CatalogParser.detail(html, target, first)
        assertEquals("SAMPLE-LABEL", detail.displayNumber)
        assertEquals(first.number, detail.number)
        assertTrue(detail.eligible)
        assertEquals(detail.number, savedWork(detail.portableFields()).number)
        assertFalse(CatalogParser.detail(html, target, list[1]).eligible)
        assertFalse(CatalogParser.detail(html.replace(">Sample Label</span>", ">Other</span>"), target, first).eligible)
        assertFalse(CatalogParser.detail(html, url("https://example.com/v/a_b"), first).eligible)
        assertFalse(CatalogParser.detail(html, url("https://javdb.com/v/a_b/other"), first).eligible)
        assertFalse(CatalogParser.detail("<main><h1>只有标题</h1></main>", target, first).eligible)
    }

    @Test fun directoryActorsFc2AndCheckedPagination() {
        val origin = url("https://javdb.com/actors/a1")
        val list = CatalogParser.list(fixture("integrations/javdb/actor-movies.html"), origin, CatalogQuery())
        assertEquals("a", list.works.first().id)
        val cast = CatalogParser.list(fixture("integrations/javdb/valid.html"), url("https://javdb.com/search?f=actor"),
            CatalogQuery(actorSearch = true))
        assertEquals("a1", cast.actors.first().id)
        val fc2 = CatalogParser.list(fixture("123av-cards.html"), url("https://123av.com/cn"), CatalogQuery(source = Source.FC2))
        assertEquals("FC2-PPV-4959150", fc2.works.first().number)
        assertEquals("https://icdn.123av.me/img2/s360/4959150/cover.jpg", fc2.works.first().cover)
        assertNull(CatalogParser.list("""<main><div class="empty-message">无结果</div><a class="pagination-next" href="https://[broken">下一页</a></main>""",
            origin, CatalogQuery()).nextPage)
        assertEquals("/rankings/top?p=weekly&page=2", CatalogParser.listUrl(CatalogQuery(ranking = "top", page = 2)).let {
            it.encodedPath + "?" + it.encodedQuery
        })
        assertThrows(IllegalArgumentException::class.java) { CatalogParser.listUrl(CatalogQuery(tags = mapOf("c1" to "https://localhost"))) }
    }

    @Test fun sharedParserEmbeddedDetailsUseSameHtml() {
        val shared = File(repository, "packages/shared-parsers/tests/contract.test.mjs").readText()
        val example = Regex("const html = \\x60([\\s\\S]+?)\\x60;").find(shared)!!.groupValues[1]
        val uri = "magnet:?xt=urn:btih:" + "0".repeat(40)
        val html = example.replace("$" + "{uri}", uri)
        val origin = url("https://javdb.com/v/demo")
        val result = CatalogParser.detail(html, origin, Work("demo", Source.JAVDB, null, "示例"))
        assertEquals("FC2-PPV-1234567", result.number)
        assertEquals(4.8, result.publicRating ?: 0.0, 0.001)
        assertEquals(1240, result.votes)
        assertEquals("2025-05-12", result.releaseDate)
        assertEquals(listOf("demo-actor"), result.cast.map(Actor::id))
        assertEquals(listOf("https://javdb.com/stills/demo.jpg"), result.stills.map(Stills::url))
        assertEquals("https://javdb.com/clip.mp4", result.trailer)
        assertEquals(uri, result.magnets.single().uri)
        assertEquals("next", result.related.single().id)
        assertNull(CatalogParser.detail(html.replace("""class="preview-video-container"""",
            """class="preview-video-container" data-auth-open"""), origin, result).trailer)

    }

    @Test fun retiredJavBusKeepsOfficialBrowserLinksAndRejectsCatalogRequests() {
        val busUrl = url("https://www.javbus.com/ABC-123")
        val work = Work("ABC-123", Source.JAVBUS, "ABC-123", "样本", busUrl.toString())
        assertThrows(IllegalArgumentException::class.java) { CatalogParser.listUrl(CatalogQuery(source = Source.JAVBUS)) }
        assertThrows(IllegalArgumentException::class.java) { CatalogParser.detail("", busUrl, work) }
        assertFalse(ProviderParser.mediaAllowed(busUrl))
        assertFalse(ProviderParser.mediaAllowed(url("https://cdn.buscdn.net/cover.jpg")))
        assertEquals(busUrl, CatalogService(io.github.teamper.jhs.session.JhsHttp()).external(work))
    }

    @Test fun detailIncludesDatedReviewsAndStillsFromTheSameDocument() {
        val origin = url("https://javdb.com/v/inline")
        val html = fixture("integrations/javdb/android-detail-inline.html")
        val result = CatalogParser.detail(html, origin, Work("inline", Source.JAVDB, "ABC-675", "样本"))
        assertEquals(listOf(Comment("北岸", "评论样本文字", "2026-11-21")), result.comments)
        assertEquals(ProviderParser.comments(html, origin), result.comments)
        assertEquals(listOf(Stills("https://c0.jdbstatic.com/fixtures/photo-a.jpg",
            "https://c0.jdbstatic.com/fixtures/thumb-a.jpg")), result.stills)
    }

    @Test fun tagDirectoryCanListFacetsBeforeAnyWorks() {
        val address = url("https://javdb.com/tags")
        val html = """<main><a href="/tags?c1=42">标签样本</a></main>"""
        val directory = CatalogParser.list(html, address, CatalogQuery(facets = true))
        assertEquals(listOf(Facet("c1", "42", "标签样本", "")), directory.facets)
        assertTrue(directory.works.isEmpty())
    }

    @Test fun catalogKeepsApprovedAlternatesAndIgnoresAnEmbeddedLoginForm() {
        val address = url("https://javdb.com/")
        val html = """<form id="new_user"><input type="password"></form>
            <div class="movie-list"><a class="item" href="/v/demo">
                <div class="cover"><img data-src="http://c0.jdbstatic.com/a.jpg"
                    src="https://c0.jdbstatic.com/b.jpg"
                    srcset="https://bad.example/c.jpg 400w, //c0.jdbstatic.com/d.jpg 800w"></div>
                <div class="video-title"><strong>ABC-143</strong>封面样本</div>
                <div class="score"><span class="value">4.8分, 1,240人評價</span></div><div class="meta">2025-05-12</div>
            </a></div>"""
        val work = CatalogParser.list(html, address, CatalogQuery()).works.single()
        assertEquals(1240, work.votes)
        assertEquals("2025-05-12", work.releaseDate)
        assertEquals("https://c0.jdbstatic.com/b.jpg", work.cover)
        assertEquals(listOf("https://c0.jdbstatic.com/d.jpg"), work.coverAlternates)
        assertEquals(work.cover, work.portableFields().string("coverUrl"))
        assertFalse(work.portableFields().containsKey("coverAlternates"))
        val gate = assertThrows(CatalogAccessRequired::class.java) {
            CatalogParser.list("""<form id="challenge-form"></form>""", address, CatalogQuery())
        }
        assertEquals("javdb", gate.site)
    }

    @Test fun previewMagnetsSubtitlesAndRemoteLists() {
        val dmm = url("https://www.dmm.co.jp/sample")
        assertEquals("https://www.dmm.co.jp/preview/sample.mp4", ProviderParser.dmmPreview(fixture("integrations/dmm/preview.html"), dmm))
        val magnets = ProviderParser.externalMagnets(fixture("integrations/torrent-sources/results.html"), url("https://u9a9.com/"))
        assertTrue(magnets.isNotEmpty())
        assertTrue(magnets.all { CatalogParser.magnetHash(it.uri) != null })
        val subs = ProviderParser.subtitles(fixture("integrations/subtitlecat/detail.html"), url("https://www.subtitlecat.com/"), "SSIS-001")
        assertEquals(3, subs.size)
        val lists = JavDbActions.parseCollections(fixture("integrations/javdb/web-lists.html"))
        assertTrue(lists.any { it.id == "list-2" && it.name == "私人 <清单>" })
        assertNotNull(JavDbActions.parseAccount(Jsoup.parse(fixture("integrations/javdb/web-account.html"))))
    }

    @Test fun cloudMediaAndTranslationJson() {
        assertEquals("0123456789012345678901234567890123456789",
            ProviderParser.cloudTasks("one115", fixture("one115-offline-tasks.json")).single().hash)
        assertEquals("1001", ProviderParser.cloudTasks("pan123", fixture("pan123-offline-tasks.json")).single().id)
        assertEquals("翻译结果", ProviderParser.titleTranslation(fixture("integrations/google-translate/translation.json")))
        val resource = ProviderParser.resolve123(Json.parseToJsonElement(fixture("integrations/pan123/resolve.json")).objectValue())
        assertEquals("42", resource.id.content)
        assertEquals(listOf("101", "102"), resource.fileIds.map { it.content })
        assertEquals(SubmissionStatus.ACCEPTED,
            ProviderParser.submission("pan123", Json.parseToJsonElement(fixture("integrations/pan123/submit.json")).objectValue()))
        val media = fixture("integrations/media-library/items.json")
        val matching = ProviderParser.mediaItems(media, "ABC-123", url("https://media.example.invalid/"))
        assertEquals("https://media.example.invalid/web/index.html#!/item?id=fixture-movie-a", matching.single().url)
    }
}
