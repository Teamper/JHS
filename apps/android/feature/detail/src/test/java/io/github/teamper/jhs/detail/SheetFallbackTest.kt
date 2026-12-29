package io.github.teamper.jhs.detail

import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.parsers.SheetSource.*
import io.github.teamper.jhs.session.JhsHttp
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import javax.imageio.ImageIO
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class SheetFallbackTest {
    private val target = DetailSheet.Target("ABC-123", SheetSource.entries, manual = false)

    @Test fun automaticFallbackUsesPreferenceOrderAndSkipsDisabledProviders() = runBlocking {
        for (allowed in listOf(SheetSource.entries, listOf(JAVSTORE, JAVFREE), listOf(PROJECTJAV, JAVFREE), emptyList())) {
            val calls = mutableListOf<SheetSource>()
            val sheet = DetailSheet(this, initiallyNearby = true) { _, source, _ ->
                calls += source
                when (source) {
                    JAVSTORE -> null
                    PROJECTJAV -> throw IOException("temporarily unavailable")
                    JAVFREE -> SheetImage(File.createTempFile("fallback", ".img"), 512, 1600)
                }
            }
            try {
                sheet.configure(target.copy(allowed = allowed), true)
                if (PROJECTJAV !in allowed) sheet.request(PROJECTJAV, true)
                yield()
                assertEquals(allowed, calls)
                assertEquals(allowed, sheet.state.value.attemptedSources)
                assertEquals(allowed.lastOrNull(), sheet.state.value.selected)
                assertEquals(allowed.isNotEmpty(), sheet.state.value.image != null)
            } finally { sheet.close() }
        }
    }

    @Test fun explicitChoiceIsSingleSourceAndAnInFlightPolicyChangeRetiresTheOldQueue() = runBlocking {
        val calls = mutableListOf<SheetSource>()
        val sheet = DetailSheet(this, initiallyNearby = true) { _, source, _ ->
            calls += source
            if (calls.size == 1) awaitCancellation()
            null
        }
        try {
            sheet.configure(target, true)
            yield()
            sheet.configure(target.copy(allowed = listOf(JAVSTORE, JAVFREE)), true)
            yield()
            assertEquals(listOf(JAVSTORE, JAVSTORE, JAVFREE), calls)
            sheet.configure(target.copy(manual = true), true)
            sheet.request(PROJECTJAV, true)
            yield()
            assertEquals(listOf(JAVSTORE, JAVSTORE, JAVFREE, PROJECTJAV), calls)
            assertEquals(listOf(PROJECTJAV), sheet.state.value.attemptedSources)
        } finally { sheet.close() }
    }

    @Test fun pausingAnExplicitChoiceNeverResumesWithAnotherProvider() = runBlocking {
        val calls = mutableListOf<SheetSource>()
        val sheet = DetailSheet(this) { _, source, _ ->
            calls += source
            if (calls.size == 1) awaitCancellation()
            null
        }
        try {
            sheet.configure(target, true)
            sheet.request(PROJECTJAV, false)
            sheet.viewport(true)
            yield()
            sheet.pause()
            sheet.resume()
            yield()
            assertEquals(listOf(PROJECTJAV, PROJECTJAV), calls)
        } finally { sheet.close() }
    }

    private fun match(name: String, confidence: MatchConfidence = MatchConfidence.CONFIRMED, rank: Int = 0) =
        SheetMatch("https://img.javstore.net/$name.png".toHttpUrl(), confidence, rank)

    private class Assets {
        val cache = Files.createTempDirectory("jhs-fallback").toFile()
        val downloads = mutableListOf<String>()
        val lookups = mutableListOf<Pair<SheetSource, Boolean>>()
        private val png = ByteArrayOutputStream().also {
            ImageIO.write(BufferedImage(256, 512, BufferedImage.TYPE_INT_RGB), "png", it)
        }.toByteArray()
        private val http = JhsHttp(OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val name = request.url.pathSegments.last().substringBefore('.')
            downloads += name
            val bytes = when (name) {
                "corrupt" -> png.copyOf(17)
                "oversized" -> ByteArray(24 * 1024 * 1024 + 1)
                "html" -> "<html>blocked</html>".toByteArray()
                else -> png
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("fixture")
                .code(if (name == "offline") 503 else 200).body(bytes.toResponseBody()).build()
        }.build())

        fun loader(find: (SheetSource) -> List<SheetMatch>): SheetLoader {
            val media = object : MediaRepository by MediaService(http) {
                override suspend fun sheets(source: SheetSource, number: String, refresh: Boolean): List<SheetMatch> {
                    lookups += source to refresh
                    return find(source)
                }
            }
            // JVM unit tests use ImageIO in place of Android's BitmapRegionDecoder.
            return SheetLoader(cache, media, http) { file ->
                val bitmap = requireNotNull(ImageIO.read(file))
                SheetImage(file, bitmap.width, bitmap.height)
            }
        }
    }

    @Test fun corruptOversizedHtmlAndHttpErrorsAdvanceBeforeRankedCandidatesAndRefreshSkipsFailures() = runBlocking {
        val assets = Assets()
        val loader = assets.loader {
            listOf(match("low", MatchConfidence.CANDIDATE), match("corrupt"), match("oversized"), match("html"),
                match("offline"), match("high", MatchConfidence.CANDIDATE, 4), match("corrupt"))
        }
        try {
            val first = listOf("corrupt", "oversized", "html", "offline", "high")
            for (refresh in listOf(false, false, true)) {
                val image = requireNotNull(loader.load("ABC-123", JAVSTORE, refresh))
                assertEquals(MatchConfidence.CANDIDATE, image.confidence)
                assertEquals(1, assets.cache.walk().count { it.isFile })
                image.release()
            }
            assertEquals(first + "high" + first, assets.downloads)
            assertEquals(listOf(false, false, true), assets.lookups.map { it.second })
            assertFalse(assets.cache.walk().any { it.isFile })
        } finally { assets.cache.deleteRecursively() }
    }

    @Test fun confirmedAssetsAcrossProvidersPrecedeCandidatesAndLateTileFailuresResumeAtTheNextUrl() = runBlocking {
        val assets = Assets()
        val loader = assets.loader {
            when (it) {
                JAVSTORE -> listOf(match("candidate", MatchConfidence.CANDIDATE), match("brokenTile"), match("corrupt"))
                PROJECTJAV -> listOf(SheetMatch("https://images.projectjav.com/project.png".toHttpUrl(), MatchConfidence.CONFIRMED))
                JAVFREE -> emptyList()
            }
        }
        val sheet = DetailSheet(this, initiallyNearby = true, load = loader::load)
        try {
            sheet.configure(target, true)
            suspend fun loaded() = withTimeout(5_000) { sheet.state.first { !it.loading } }
            val first = requireNotNull(loaded().image)
            assertEquals(listOf("brokenTile"), assets.downloads)
            sheet.failed(first)
            val next = loaded()
            assertFalse(first.file.exists())
            assertEquals(PROJECTJAV, next.selected)
            assertEquals(MatchConfidence.CONFIRMED, next.confidence)
            sheet.failed(requireNotNull(next.image))
            val last = loaded()
            assertEquals(JAVSTORE, last.selected)
            assertEquals(MatchConfidence.CANDIDATE, last.confidence)
            assertEquals(SheetSource.entries, last.attemptedSources)
            assertEquals(listOf("brokenTile", "corrupt", "project", "candidate"), assets.downloads)
            assertEquals(SheetSource.entries, assets.lookups.map { it.first })
        } finally {
            sheet.close()
            assets.cache.deleteRecursively()
        }
    }

    @Test fun referersContainOnlyKnownOrigins() {
        for (domain in listOf("javstore.net", "projectjav.com", "javfree.me", "imagetwist.com")) {
            assertEquals("https://$domain/", sheetReferer("https://img1.$domain/ABC-123.jpg?x=private".toHttpUrl()))
        }
        assertNull(sheetReferer("https://javstore.net.invalid/a.jpg".toHttpUrl()))
    }
}
