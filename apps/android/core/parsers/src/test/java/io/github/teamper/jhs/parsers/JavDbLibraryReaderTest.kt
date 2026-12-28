package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.jsoup.Jsoup
import org.junit.Assert.*
import org.junit.Test

class JavDbLibraryReaderTest {
    private fun fixture(name: String) = requireNotNull(javaClass.getResource("/javdb/account-$name")).readText()
    private val want = fixture("want.html")
    private val last = fixture("last.html")
    private val directory = fixture("directory.json")
    private val directoryLast = fixture("directory-last.json")
    private val root = "https://javdb.com"

    @Test fun accountShelvesAndListsUseOnlyBoundPagesIncludingEmptyLists() = runBlocking {
        val pages = mutableListOf<JavDbImportPage>()
        val requested = mutableListOf<String>()
        var pauses = 0
        val reader = JavDbLibraryReader({ 4 }, { "id:sample" }, { pauses++ }) { url, version, json ->
            assertEquals(4, version)
            assertEquals(url.encodedPath == "/users/simple_lists", json)
            assertEquals("javdb.com", url.host)
            requested += url.toString().removePrefix(root)
            when (requested.last()) {
                "/users/want_watch_videos", "/lists/personal_1" -> want
                "/users/want_watch_videos?page=2", "/users/watched_videos", "/lists/personal_1?page=2" -> last
                "/users/simple_lists" -> directory
                "/users/simple_lists?page=2" -> directoryLast
                "/lists/personal_2" -> "<main><p class='empty-message'>暂无作品</p></main>"
                else -> error("unknown route")
            }
        }
        reader.read("id:sample", 4, pages::add)
        assertEquals(8, requested.size)
        assertEquals(7, pauses)
        assertEquals(8, pages.size)
        assertEquals(1, pages.first().skipped)
        assertEquals("ABC-123", pages.first().works.single().number)
        assertEquals("$root/v/movie_1", pages.first().works.single().url)
        assertEquals(listOf("私人 <清单>", "空清单"), pages.mapNotNull { it.list?.name }.distinct())
        assertEquals(2, pages[6].page)
        assertTrue(pages.last().works.isEmpty())
        assertTrue(pages.flatMap { it.works }.all { it.personalRating == null && it.flags == 0 })
    }

    @Test fun invalidPaginationAndMalformedDirectoryAreNeverTreatedAsTheLastPage() {
        val base = "$root/users/want_watch_videos".toHttpUrl()
        for (link in listOf("?page=1", "?page=3", "?page=2&page=2", "?page=2&vid=other", "/users/watched_videos?page=2",
            "https://foreign.example/users/want_watch_videos?page=2", "?page=2#evil")) {
            assertThrows(IllegalArgumentException::class.java) {
                JavDbLibraryReader.nextPage(Jsoup.parse(want.replace("?page=2", link)), base)
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            JavDbLibraryReader.nextPage(Jsoup.parse(want + "<a rel='next' href='?page=2'>2</a>"), base)
        }
        assertThrows(IllegalArgumentException::class.java) {
            JavDbLibraryReader.directoryPage("""{"lists":"","page":4}""", "$root/users/simple_lists".toHttpUrl())
        }
        assertThrows(CatalogAccessRequired::class.java) {
            JavDbLibraryReader.directoryPage(directory.replace("<label>", "<label data-current-user-id='other'>"),
                "$root/users/simple_lists".toHttpUrl(), "id:sample")
        }
    }

    @Test fun sessionSwitchLoginLoopAndCancellationRejectTheRead() {
        for (sample in listOf(want.replace("sample", "else"), "<form action='/login'></form>", "<p>unknown</p>", want)) {
            val reader = JavDbLibraryReader({ 1 }, { "id:sample" }) { _, _, _ -> sample }
            assertThrows(Exception::class.java) { runBlocking { reader.read("id:sample", 1) {} } }
        }
        var generation = 1
        val switched = JavDbLibraryReader({ generation }, { "id:sample" }) { _, _, _ -> generation++; last }
        assertThrows(IllegalStateException::class.java) { runBlocking { switched.read("id:sample", 1) { fail() } } }
        val cancelled = JavDbLibraryReader({ 1 }, { "id:sample" }) { _, _, _ -> throw CancellationException() }
        assertThrows(CancellationException::class.java) { runBlocking { cancelled.read("id:sample", 1) { fail() } } }
        val changed = JavDbLibraryReader({ 1 }, { "id:other" }) { _, _, json -> if (json) """{"lists":""}""" else last }
        assertThrows(CatalogAccessRequired::class.java) { runBlocking { changed.read("id:sample", 1) {} } }
    }

    @Test fun accountEvidenceMustBeUnambiguous() {
        val html = "<meta name='csrf-token' content='test'><meta name='current-user-id' content='sample'>"
        assertEquals("id:sample", JavDbActions.parseAccount(Jsoup.parse(html))?.identity)
        assertNull(JavDbActions.parseAccount(Jsoup.parse(html + "<nav data-current-user-id='other'></nav>")))
        assertNull(JavDbActions.parseAccount(Jsoup.parse(html + "<form action='/login'></form>")))
        val menu = """<meta name="csrf-token" content="fixture"><div class="navbar-end"><div class="navbar-item has-dropdown">
            <a class="navbar-link" href="/users/profile">fixture-user</a><div><a href="/logout">登出</a></div>
            </div></div>"""
        assertEquals("name:fixture-user", JavDbActions.parseAccount(Jsoup.parse(menu))?.identity)
        assertNull(JavDbActions.parseAccount(Jsoup.parse(menu.replace("/logout", "/other"))))
        assertThrows(CatalogAccessRequired::class.java) { JavDbLibraryReader.checkPage(Jsoup.parse(menu), "name:other") }
    }

    private fun review(name: String) = Jsoup.parse(File(System.getProperty("jhs.repository"),
        "tests/fixtures/integrations/javdb/fc2-web-review-$name.html").readText())
    private val movie = "$root/v/fixture-id".toHttpUrl()
    private val work = Work("fixture-id", Source.FC2, "FC2-4995326", "样本", movie.toString())

    @Test fun importedFc2IdentitySurvivesOpeningDetailAndRemovingAReview() {
        val page = review("watched")
        val imported = work.copy(number = "FC2-PPV-4995326")
        val detail = CatalogParser.detail(page.outerHtml(), movie, imported)
        assertTrue(detail.eligible)
        assertEquals(imported.number, detail.number)
        assertEquals("DELETE", ReviewForm.prepare(page, movie, detail, true, null, ReviewChange.REMOVE)?.method)
        assertFalse(CatalogParser.detail(page.outerHtml(), movie, imported.copy(number = "FC2-PPV-49953260")).eligible)
        assertThrows(IllegalArgumentException::class.java) {
            ReviewForm.prepare(page, movie, work.copy(number = "JAVDB-FIXTURE-ID"), true, null, ReviewChange.REMOVE)
        }
    }

    @Test fun removeNeedsMatchingStatusDeleteLinkAndTokenAndProtectsComments() {
        for (watched in listOf(true, false)) {
            val page = review(if (watched) "watched" else "want-watch")
            val change = ReviewChange.REMOVE
            assertNull(ReviewForm.prepare(page, movie, work, !watched, null, change))
            val request = requireNotNull(ReviewForm.prepare(page, movie, work, watched, null, change))
            assertEquals("DELETE", request.method)
            assertEquals(0, request.body.size)
            assertEquals("fixture-page-csrf", request.csrf)
            assertTrue(ReviewForm.verified(review("unmarked"), movie, work, watched, null, change))
            assertFalse(ReviewForm.verified(page, movie, work, watched, null, change))
            page.select("textarea").single().text("保留短评")
            assertThrows(ProtectedReview::class.java) { ReviewForm.prepare(page, movie, work, watched, null, change) }
            page.select("textarea").single().text("")
            page.select("a[data-method=delete]").attr("href", "/v/other/reviews/100000001")
            assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(page, movie, work, watched, null, change) }
        }
    }

    @Test fun scoreChangesRequireAnExplicitScoreAndVerifiedReadback() {
        val page = review("watched")
        page.select("textarea").single().text("原评 & 示例")
        val change = ReviewChange.RATE
        val request = requireNotNull(ReviewForm.prepare(page, movie, work, true, 4, change))
        val fields = (0 until request.body.size).associate { request.body.name(it) to request.body.value(it) }
        assertEquals("put", fields["_method"])
        assertEquals("4", fields["video_review[score]"])
        assertEquals("原评 & 示例", fields["video_review[content]"])
        assertNotNull(ReviewForm.prepare(page, movie, work, true, 4, ReviewChange.SAVE_RATED))
        assertNotNull(ReviewForm.prepare(review("unmarked"), movie, work, true, 4, ReviewChange.SAVE_RATED))
        assertFalse(ReviewForm.verified(page, movie, work, true, 4, change))
        page.select("input[value=4]").attr("checked", "")
        assertTrue(ReviewForm.verified(page, movie, work, true, 4, change))
        assertNull(ReviewForm.prepare(page, movie, work, true, 4, change))
        assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(page, movie, work, true, null, change) }
        assertThrows(IllegalArgumentException::class.java) { ReviewForm.prepare(review("want-watch"), movie, work, true, 5, change) }
    }
}
