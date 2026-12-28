package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.session.JhsHttp
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class MediaLibraryIdentityTest {
    private val address = "https://media.example.invalid/reverse/"
    private val fixture = File(System.getProperty("jhs.repository"),
        "tests/fixtures/integrations/media-library/android-strict-items.json").readText()

    @Test fun onlyCompleteUnambiguousMovieCodesMatch() {
        fun hits(code: String) = ProviderParser.mediaItems(fixture, code, address.toHttpUrl())
            .map { it.url.substringAfter("id=") }
        assertEquals(listOf("name", "original", "source", "metadata", "folder"), hits("ABC-123"))
        assertEquals(hits("ABC-123"), hits("abc123"))
        assertEquals(listOf("fc2", "fc2-id"), hits("fc2_ppv_1234567"))
        assertEquals(listOf("not-suffix"), hits("ABC-123A"))
        assertTrue(ProviderParser.mediaItems(fixture, "ABC-123", (address + "?key=unsafe").toHttpUrl()).isEmpty())
        for (query in listOf("ABC", "ABC-12", "JAVDB-12345", "1234567", "ABC-123 title")) {
            assertTrue(hits(query).isEmpty())
        }
    }

    @Test fun configuredProxyPathIsPreservedAndCredentialsStayInHeaders() = runBlocking {
        val requests = mutableListOf<Request>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            requests += chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(fixture.toResponseBody()).build()
        }.build()
        val service = MediaService(JhsHttp(client))
        for (jellyfin in listOf(false, true)) {
            val hits = service.searchServer(address, "fixture-token", "abc_123", jellyfin)
            assertEquals(5, hits.size)
            assertTrue(hits.all { it.url.startsWith(address + "web/") && "fixture-token" !in it.url })
            assertEquals(address + (if (jellyfin) "web/#/details?id=name" else "web/index.html#!/item?id=name"),
                hits.first().url)
            assertTrue(hits.all { trustedMediaItem(address.toHttpUrl(), jellyfin, it.url) })
            val request = requests.last()
            assertEquals("/reverse/Items", request.url.encodedPath)
            assertEquals("ABC-123", request.url.queryParameter(if (jellyfin) "searchTerm" else "SearchTerm"))
            assertFalse(request.url.toString().contains("fixture-token"))
            if (jellyfin) assertEquals("MediaBrowser Token=\"fixture-token\"", request.header("Authorization"))
            else assertEquals("fixture-token", request.header("X-Emby-Token"))
        }
        assertTrue(service.searchServer(address, "fixture-token", "JAVDB-123", false).isEmpty())
        assertTrue(runCatching { service.searchServer(address + "?key=unsafe", "fixture-token", null, false) }.isFailure)
        val invalid = runCatching { service.searchServer(address, "fixture-token\n", null, false) }.exceptionOrNull()
        assertNotNull(invalid)
        assertFalse(invalid.toString().contains("fixture-token"))
        assertEquals(2, requests.size)
    }

    @Test fun itemLinksKeepOnlySafeIdentifiersAndIgnoreForeignUrls() {
        val emby = (address + "emby/").toHttpUrl()
        val items = """{"Items":[
            {"Id":"item-a","Name":"ABC-123","ServerId":"server-1","Url":"https://foreign.invalid/"},
            {"Id":"item-b","Name":"ABC-123","ServerId":"bad&api_key=secret"},
            {"Id":"item-c&api_key=secret","Name":"ABC-123"}]}"""
        val hits = ProviderParser.mediaItems(items, "ABC-123", emby)
        val expected = address + "web/index.html#!/item?id=item-a&serverId=server-1"
        assertEquals(listOf(expected, address + "web/index.html#!/item?id=item-b"), hits.map { it.url })
        assertTrue(trustedMediaItem(emby, false, expected))
        assertFalse(trustedMediaItem(emby, true, expected))
        for (bad in listOf(expected.replace("media.", "other."), expected.replace("reverse/", ""),
            expected.replace("https", "http"), expected + "&api_key=secret", expected.replace("#", "?auth=secret#"))) {
            assertFalse(trustedMediaItem(emby, false, bad))
        }
    }

    @Test fun conflictingProviderCodesCannotSelectAnEntryByTitleAlone() {
        val items = """{"Items":[
            {"Id":"wrong","Name":"ABC-123","ProviderIds":{"Code":"ABC-1234"}},
            {"Id":"wrong-fc2","Name":"ABC-123","ProviderIds":{"FC2":"1234567"}},
            {"Id":"right","Name":"ABC-123","ProviderIds":{"Code":"abc123","Tmdb":"XYZ-234"}}]}"""
        val hits = ProviderParser.mediaItems(items, "ABC-123", address.toHttpUrl())
        assertEquals(listOf("right"), hits.map { it.url.substringAfter("id=") })
    }
}
