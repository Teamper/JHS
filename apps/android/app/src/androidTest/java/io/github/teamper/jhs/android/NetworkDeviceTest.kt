package io.github.teamper.jhs.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.annotation.DelicateCoilApi
import coil3.disk.DiskCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import io.github.teamper.jhs.parsers.TitleTranslationService
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.parsers.TranslationProvider
import io.github.teamper.jhs.session.JhsHttp
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import okio.Path.Companion.toOkioPath
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NetworkDeviceTest {
    @get:Rule val compose = createComposeRule()

    @OptIn(DelicateCoilApi::class)
    @Test fun emptyImageUsesAnAlternateAndCorruptDiskEntryCanBeRetried() {
        HttpsFixture().use { fixture ->
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val cache = context.cacheDir.resolve("jhs-test-artwork-${UUID.randomUUID()}")
            val previous = SingletonImageLoader.get(context)
            val client = JhsHttp(fixture.client).imageClient({ it.host == "localhost" && it.port == fixture.server.port }, { null })
            val loader = ImageLoader.Builder(context)
                .diskCache { DiskCache.Builder().directory(cache.toOkioPath()).build() }
                .components { add(OkHttpNetworkFetcherFactory(callFactory = { client })) }.build()
            val png = ByteArrayOutputStream().use { bytes ->
                val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(0xff3366aa.toInt())
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)
                bitmap.recycle()
                bytes.toByteArray()
            }
            fun validImage() = MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(png))
            fixture.server.enqueue(MockResponse().setHeader("Content-Type", "image/png"))
            fixture.server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody("broken image"))
            fixture.server.enqueue(MockResponse().setHeader("Content-Type", "image/png"))
            fixture.server.enqueue(validImage())
            SingletonImageLoader.setUnsafe(loader)
            try {
                compose.setContent {
                    JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                        Column {
                            Artwork(null, Modifier.size(130.dp))
                            Artwork(fixture.server.url("/empty").toString(), Modifier.size(150.dp),
                                alternates = listOf(fixture.server.url("/alternate").toString()))
                        }
                    }
                }
                compose.onNodeWithText("暂无封面").assertIsDisplayed()
                compose.waitUntil(12_000) { compose.onAllNodesWithText("封面加载失败").fetchSemanticsNodes().isNotEmpty() }
                compose.onNodeWithText("重试").performClick()
                compose.waitUntil(12_000) { compose.onAllNodesWithTag("jhs-artwork-loaded").fetchSemanticsNodes().isNotEmpty() }
                compose.onNodeWithTag("jhs-artwork-loaded").assertIsDisplayed()
                compose.onNodeWithText("封面加载失败").assertDoesNotExist()
                assertEquals(4, fixture.server.requestCount)
                assertEquals(listOf("/empty", "/alternate", "/empty", "/alternate"),
                    List(4) { fixture.server.takeRequest().path })
            } finally {
                SingletonImageLoader.setUnsafe(previous)
                loader.shutdown()
                cache.deleteRecursively()
            }
        }
    }

    @Test fun translationFallsBackAndTheNextAttemptCanRecover() = runBlocking {
        HttpsFixture().use { fixture ->
            val client = fixture.client.newBuilder().addInterceptor { chain ->
                val request = chain.request()
                require(request.url.host == "localhost" && request.url.port == 443)
                chain.proceed(request.newBuilder().url(fixture.server.url(request.url.encodedPath)).build())
            }.build()
            val diagnostics = DiagnosticsLogger()
            val translator = TitleTranslationService(JhsHttp(client, diagnostics))
            val profiles = listOf(
                TranslationProfile(TranslationProvider.OPENAI, enabled = true, endpoint = "https://localhost/primary", apiKey = "fixture-key"),
                TranslationProfile(TranslationProvider.DEEPLX, enabled = true, endpoint = "https://localhost/secondary"),
            )
            fixture.server.enqueue(MockResponse().setResponseCode(503))
            fixture.server.enqueue(MockResponse().setBody("""{"code":200,"data":"备用服务译文"}"""))
            assertEquals("备用服务译文", translator.translate("翻译样本", profiles))
            repeat(2) { fixture.server.enqueue(MockResponse().setResponseCode(503)) }
            val error = runCatching { translator.translate("重试样本", profiles) }.exceptionOrNull()
            assertTrue(error is IOException)
            fixture.server.enqueue(MockResponse().setBody("""{"choices":[{"finish_reason":"stop","message":{"content":"首选服务恢复"}}]}"""))
            assertEquals("首选服务恢复", translator.translate("重试样本", profiles))
            assertEquals(listOf("/primary", "/secondary", "/primary", "/secondary", "/primary"),
                List(5) { fixture.server.takeRequest().path })
            assertEquals(listOf(503, 503, 503), diagnostics.entries.value.map { it.httpStatus })
            assertTrue(diagnostics.entries.value.all { it.event == DiagnosticEvent.NETWORK_FAILURE })
            assertFalse(diagnostics.report().contains("fixture-key"))
        }
    }
}

internal class HttpsFixture : AutoCloseable {
    private val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
    private val trust = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
    val client: OkHttpClient = OkHttpClient.Builder().sslSocketFactory(trust.sslSocketFactory(), trust.trustManager).build()
    val server = MockWebServer().apply {
        val keys = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        useHttps(keys.sslSocketFactory(), false)
        start()
    }

    override fun close() = server.close()
}
