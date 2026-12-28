package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.session.JhsHttp
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class MagnetSourcesTest {
    private fun fixture(name: String) = File(System.getProperty("jhs.repository"),
        "tests/fixtures/integrations/torrent-sources/android-$name.html").readText()

    @Test fun u9a9UsesTheResultColumnsAndIgnoresPinnedRowsBannersAndLongerNumbers() {
        val base = "https://u9a9.com/".toHttpUrl()
        val row = ProviderParser.externalMagnets(fixture("u9a9"), base, "ABC-123").single()
        assertEquals("ABC_123 1080p 中字", row.title)
        assertEquals("2.5 GiB · 2026-09-18", row.metadata)
        assertEquals(1024, row.seeders)
        assertTrue(row.subtitle)
        assertEquals("1".repeat(40), CatalogParser.magnetHash(row.uri))
    }

    @Test fun u3c3ReadsOnlyTheSearchFormValueAndUsesAFixedPublicOrigin() = runBlocking {
        val urls = mutableListOf<String>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            urls += request.url.toString()
            val page = if (request.url.query == null) "u3c3-home" else "u3c3"
            Response.Builder().request(request).code(200).protocol(Protocol.HTTP_1_1).message("OK")
                .body(fixture(page).toResponseBody()).build()
        }.build()
        val row = MediaService(JhsHttp(client)).magnets("U3C3", "ABC-123").single()
        assertEquals(listOf("https://www.u3c3.com/", "https://www.u3c3.com/?search2=sample42&search=ABC-123"), urls)
        assertEquals("ABC-123 4K 无字幕", row.title)
        assertFalse(row.subtitle)
        assertEquals(0, row.seeders)
        val home = fixture("u3c3-home")
        assertEquals("changed", ProviderParser.u3c3SearchValue(home.replace("sample42", "changed")))
        assertTrue(runCatching { ProviderParser.u3c3SearchValue(home.replace("sample42", "a&search=other")) }.isFailure)
    }

    @Test fun emptyResultsAreDistinctFromGatesAndUnrecognizedPages() {
        assertThrows(IllegalArgumentException::class.java) {
            ProviderParser.externalMagnets(fixture("u3c3").replace("1".repeat(40), "bad"), "https://www.u3c3.com/".toHttpUrl())
        }
        for (host in listOf("u9a9.com", "www.u3c3.com", "sukebei.nyaa.si")) {
            val url = "https://$host/".toHttpUrl()
            assertTrue(ProviderParser.externalMagnets("<p>No results found</p>", url, "ABC-123").isEmpty())
            assertTrue(ProviderParser.externalMagnets("<table class=torrent-list></table>", url).isEmpty())
            assertThrows(IllegalArgumentException::class.java) { ProviderParser.externalMagnets("<main>error</main>", url) }
            assertThrows(IllegalStateException::class.java) {
                ProviderParser.externalMagnets("<title>Just a moment</title><table class=torrent-list></table>", url)
            }
        }
    }
}
