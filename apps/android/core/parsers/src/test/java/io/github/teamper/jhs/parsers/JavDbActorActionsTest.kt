package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.jsoup.Jsoup
import org.junit.Assert.*
import org.junit.Test

class JavDbActorActionsTest {
    private fun fixture(name: String) = File(System.getProperty("jhs.repository"),
        "tests/fixtures/integrations/javdb/actor-$name").readText()
    private val first = fixture("collection.html")
    private val last = first.substringBefore("<a class=\"pagination-next\"").replace("actor_1", "actor_2")
    private val root = "https://javdb.com/".toHttpUrl()
    private val account = JavDbAccount("id:sample", "fresh")
    private fun page(href: String) = Jsoup.parse("""<a id="button-collect-actor" href="/actors/a/$href"></a>""")

    @Test fun authenticatedPagesAreRateLimitedAndBoundToCollectionAndIdentity() = runBlocking {
        val paths = mutableListOf<String>()
        val progress = mutableListOf<Pair<Int, Int>>()
        var waits = 0
        val reader = JavDbLibraryReader({ 7 }, { account.identity }, { waits++ }) { url, version, json ->
            assertFalse(json)
            assertEquals(7, version)
            paths += url.toString().removePrefix(root.toString())
            if (paths.size == 1) first else last
        }
        val rows = reader.readActors(account.identity, 7) { page, size -> progress += page to size }
        assertEquals(listOf("users/collection_actors", "users/collection_actors?page=2"), paths)
        assertEquals(1, waits)
        assertEquals(listOf(1 to 1, 2 to 2), progress)
        assertEquals(listOf("actor_1", "actor_2"), rows.map(Actor::key))
        assertEquals(Actor("actor_1", "演员甲", Source.JAVDB, "https://c0.jdbstatic.com/actors/sample.jpg", "uncensored"), rows.first())
    }

    @Test fun malformedRepeatedForeignOrRetiredPagesCannotBeImported() {
        for (html in listOf(first, first.replace("sample", "other"), last.replace("/actors/", "https://foreign.example/actors/"),
            first.replace("?page=2", "?page=3"), last.replace("actor_2", "a/b"), "<form action='/login'></form>", "<main/>")) {
            val reader = JavDbLibraryReader({ 7 }, { account.identity }) { _, _, _ -> html }
            assertThrows(Exception::class.java) { runBlocking { reader.readActors(account.identity, 7) } }
        }
        var version = 7
        val changed = JavDbLibraryReader({ version }, { account.identity }) { _, _, _ -> version++; last }
        assertThrows(CatalogAccessRequired::class.java) { runBlocking { changed.readActors(account.identity, 7) } }
        val wrongAccount = JavDbLibraryReader({ 7 }, { "id:other" }) { _, _, _ -> last }
        assertThrows(CatalogAccessRequired::class.java) { runBlocking { wrongAccount.readActors(account.identity, 7) } }
        val empty = JavDbLibraryReader({ 7 }, { account.identity }) { _, _, _ -> "<main id='actors'></main>" }
        assertTrue(runBlocking { empty.readActors(account.identity, 7) }.isEmpty())
    }

    @Test fun explicitWritesUseFreshCsrfAndReadBackTheTargetBeforeRetrying() = runBlocking {
        var selected = false
        val sent = mutableListOf<String>()
        var checks = 0
        val actions = JavDbActorActions(root, { 5 }, { account.copy(csrf = "token-${++checks}") }, { url, version, id ->
            assertEquals("/actors/a", url.encodedPath)
            assertEquals(5, version)
            assertEquals(account.identity, id)
            page(if (selected) "uncollect" else "collect")
        }) { url, version, csrf ->
            assertEquals(5, version)
            assertEquals("token-$checks", csrf)
            assertTrue(checks >= 2)
            sent += url.encodedPath
            selected = !selected
            fixture(if (selected) "collect-response.js" else "uncollect-response.js")
        }
        for (enabled in listOf(true, true, false, false))
            assertTrue(actions.change("a", enabled) { it == account.identity })
        assertEquals(listOf("/actors/a/collect", "/actors/a/uncollect"), sent)
    }

    @Test fun ambiguousResultsOrMismatchedReadbackAreNotSuccess() = runBlocking {
        val collect = fixture("collect-response.js")
        val uncollect = fixture("uncollect-response.js")
        assertEquals(true, actorResponse(collect))
        assertEquals(false, actorResponse(uncollect))
        assertNull(actorResponse(collect + uncollect))
        assertNull(actorResponse(collect.replace("button-collect-actor", "other")))
        assertNull(actorResponse("<html>$collect</html>"))
        val unchanged = JavDbActorActions(root, { 0 }, { account }, { _, _, _ -> page("collect") }) { _, _, _ -> collect }
        assertFalse(unchanged.change("a", true) { true })
    }

    @Test fun invalidIdentityRetiredSessionAndUnexpectedAccountNeverPost() {
        for (failure in listOf("invalid", "identity", "generation", "denied", "csrf", "target")) {
            var version = 1
            var reads = 0
            val actions = JavDbActorActions(root, { version }, {
                if (++reads == 2 && failure == "identity") JavDbAccount("id:changed", "token")
                else if (failure == "csrf") account.copy(csrf = "") else account
            }, { _, _, _ ->
                if (failure == "generation") version++
                if (failure == "target") page("wrong") else page("collect")
            }) { _, _, _ -> throw AssertionError("unexpected write") }
            assertThrows(Exception::class.java) { runBlocking {
                actions.change(if (failure == "invalid") "../a" else "a", true) { failure != "denied" }
            } }
        }
    }
}
