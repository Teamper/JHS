package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class RelatedListsTest {
    private val work = Work("sample", Source.JAVDB, "ABC-123", "样本", "https://javdb.com/v/sample?lang=zh")
    private val listUrl = "https://javdb.com/lists/demo_1".toHttpUrl()
    private val tab = JavDbTabs.endpoint(work, 1, reviews = false)
    private fun fixture(name: String) = requireNotNull(javaClass.getResource("/javdb/$name.html")).readText()

    private fun service(reply: (Request) -> String) = CatalogService(JhsHttp(OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        Response.Builder().request(request).code(200).protocol(Protocol.HTTP_1_1).message("OK")
            .body(reply(request).toResponseBody()).build()
    }.build()))

    @Test fun publicTabToListKeepsTheRightPageAndIgnoresRecommendations() = runBlocking {
        val requests = mutableListOf<Request>()
        val service = service {
            requests += it
            if (it.url.encodedPath == tab.encodedPath) fixture("related-rows") else fixture("list-works")
        }
        val lists = service.relatedLists(work, 1)
        assertEquals(RemoteList("demo_1", "清单 <样本>", "https://javdb.com/lists/demo_1", 1234), lists.items.single())
        assertEquals(2, lists.nextPage)
        service.relatedLists(work, requireNotNull(lists.nextPage))
        val page = service.listWorks(lists.items.single().id, 1)
        assertEquals(listOf("one", "two"), page.works.map(Work::id))
        assertEquals("2026-01-02", page.works.first().releaseDate)
        assertEquals(Source.FC2, page.works.last().source)
        assertEquals(2, page.nextPage)
        service.listWorks(lists.items.single().id, requireNotNull(page.nextPage))
        assertEquals(listOf("https://javdb.com/v/sample/lists/related", "https://javdb.com/v/sample/lists/related?page=2",
            "https://javdb.com/lists/demo_1", "https://javdb.com/lists/demo_1?page=2"), requests.map { it.url.toString() })
        assertTrue(requests.all { it.method == "GET" && it.header("Accept") == "text/html" && it.header("Cookie") == null })
        assertEquals(listOf("XMLHttpRequest", "XMLHttpRequest", null, null), requests.map { it.header("X-Requested-With") })
    }

    @Test fun relatedFragmentsKeepColumnAndListRowsButNeverOverrideAnExplicitPanel() {
        val html = fixture("related-fragment")
        val rows = JavDbTabs.relatedLists(html, tab)
        assertEquals(listOf("demo_1", "demo_2"), rows.items.map(RemoteList::id))
        assertEquals(listOf("片单甲", "片单乙"), rows.items.map(RemoteList::name))
        assertEquals(12, rows.items.last().count)
        assertEquals(2, rows.nextPage)
        assertEquals("demo_3", JavDbTabs.relatedLists("<div><a href='/lists/demo_3'>片单丙</a></div>", tab).items.single().id)
        val explicit = fixture("related-rows")
        assertEquals(JavDbTabs.relatedLists(explicit, tab).items, JavDbTabs.relatedLists(html + explicit, tab).items)
        assertTrue(JavDbTabs.relatedLists(html + fixture("related-empty"), tab).items.isEmpty())
        for (other in listOf("<main>$html</main>", "<html><body>$html</body></html>",
            "<nav><ul><li><a href='/lists/other'>导航</a></li></ul></nav>",
            "<div class='recommendations'><ul><li><a href='/lists/other'>推荐</a></li></ul></div>")) {
            assertThrows(IllegalArgumentException::class.java) { JavDbTabs.relatedLists(other, tab) }
        }
        assertThrows(IllegalArgumentException::class.java) { JavDbTabs.relatedLists(html, listUrl) }
    }

    @Test fun mainAndRankingLayoutsRequireStandardMovieCardsOutsideUnrelatedSections() {
        val html = fixture("list-cards")
        val rank = html.replace("<main>", "<section class='rank-list'>").replace("</main>", "</section>")
        for (source in listOf(html, rank)) {
            val page = JavDbTabs.listWorks(source, listUrl)
            assertEquals(listOf("one", "two"), page.works.map(Work::id))
            assertEquals(listOf("ABC-123", "ABC-456"), page.works.map(Work::number))
            assertEquals(2, page.nextPage)
        }
        val preferred = "<div class='movie-list'><a class='item' href='/v/primary'><div class='video-title'>正片</div></a></div>"
        assertEquals("primary", JavDbTabs.listWorks(html + preferred, listUrl).works.single().id)
        for (invalid in listOf("<main></main>", "<div class='rank-list'></div>",
            "<main><a href='/v/stray'><span class='video-title'>无关链接</span></a></main>",
            "<main><a class='tile-item' href='/v/stray'>无作品信息</a></main>",
            "<main><div class='related'>$preferred</div></main>")) {
            assertThrows(IllegalArgumentException::class.java) { JavDbTabs.listWorks(invalid, listUrl) }
        }
    }

    @Test fun explicitEmptyListMessageSurvivesPanelHeadingAndPagination() {
        assertEquals(DetailBatch<RemoteList>(emptyList()), JavDbTabs.relatedLists(fixture("related-empty"), tab))
    }

    @Test fun unrelatedMarkupAndUnrelatedEmptyMessagesAreNotSuccess() {
        for (html in listOf("暂无短评", "暂无权限", "No comments", "<main>unknown</main>",
            """{"lists":"<a href='/lists/demo'>other</a>"}""",
            "<aside><a href='/lists/demo'>other</a></aside>", "<div class='video-panel'></div>")) {
            assertThrows(html, IllegalArgumentException::class.java) { JavDbTabs.relatedLists(html, tab) }
        }
    }

    @Test fun emptyListWorksAreDistinctFromAMalformedPage() = runBlocking {
        for (html in listOf("<div class='movie-list'></div>", "<main><p class='message-body'>暫無作品</p></main>")) {
            assertEquals(CatalogPage(), service { html }.listWorks("demo_1", 1))
        }
        for (html in listOf("<main><a href='/v/one'>other</a></main>", "<main><div class='no-results'>出错了</div></main>",
            "<div class='movie-list'><a href='/v/other'>unexpected markup</a></div>",
            """{"data":"<div class='movie-list'></div>"}""", "<div class='movie-list'><p>稍后重试</p></div>")) {
            assertTrue(runCatching { service { html }.listWorks("demo_1", 1) }.exceptionOrNull() is IllegalArgumentException)
        }
    }

    @Test fun signInChallengesAndMembershipPromptsTakePrecedenceOverEmptyResults() {
        val login = fixture("list-access")
        for (html in listOf(login, "need_login", "window.openAuthModal('signin')", "<form id='challenge-form'></form>",
            "<title>Just a moment...</title>", "<form action='/users/sign_in'></form>")) {
            assertThrows(CatalogAccessRequired::class.java) { JavDbTabs.relatedLists(html, tab) }
            assertThrows(CatalogAccessRequired::class.java) { JavDbTabs.listWorks(html, listUrl) }
        }
        for (html in listOf("need_vip", "<div class='need_vip'></div>", login.replace("/login", "/plans")
            .replace("登录后查看清单", "升级会员"))) {
            assertThrows(JavDbListMembershipRequired::class.java) { JavDbTabs.relatedLists(html, tab) }
            assertThrows(JavDbListMembershipRequired::class.java) { JavDbTabs.listWorks(html, listUrl) }
        }
    }

    @Test fun paginationAndRedirectsStayBoundToTheRequestedListAndPage() {
        val html = fixture("list-works")
        for (path in listOf("/lists/other?page=2", "?page=3", "?page=2&page=3", "https://other.example/lists/demo_1?page=2")) {
            assertNull(JavDbTabs.listWorks(html.replace("/lists/demo_1?page=2", path), listUrl).nextPage)
        }
        assertEquals(2, JavDbTabs.listWorks(html.replace("class=\"pagination-next\"", "id=\"next\""), listUrl).nextPage)
        assertNull(JavDbTabs.listWorks(html.replace("class=\"pagination-next\"", "class=\"pagination-next\" disabled"), listUrl).nextPage)
        JavDbTabs.checkListRedirect(listUrl, listUrl.resolve("?page=1")!!)
        val second = requireNotNull(listUrl.resolve("?page=2"))
        for (path in listOf("/lists/other?page=2", "?page=1", "?page=2&page=3", "https://other.example/lists/demo_1?page=2")) {
            assertThrows(IllegalArgumentException::class.java) { JavDbTabs.checkListRedirect(second, second.resolve(path)!!) }
        }
        assertThrows(JavDbListMembershipRequired::class.java) { JavDbTabs.checkListRedirect(tab, tab.resolve("/plans/monthly")!!) }
        JavDbTabs.checkListRedirect(second, second.resolve("/lists/demo_1/?page=2")!!)
    }
}
