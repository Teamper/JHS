package io.github.teamper.jhs.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.MediaLibraryBadges
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.MediaService
import io.github.teamper.jhs.session.JhsHttp
import java.lang.reflect.Proxy
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MediaLibraryOpenDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun directAndChosenEntriesOpenOnceAndPauseRetiresTheChoices() {
        val owner = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val catalog = object : CatalogRepository by unused<CatalogRepository>() {
            override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        }
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            check("fixture-key" !in request.url.toString())
            val title = if (request.url.host == "emby.invalid") "高清" else "字幕"
            val json = """{"Items":[{"Id":"video","Name":"ABC-123 $title"},{"Id":"near","Name":"ABC-1234"}]}"""
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody()).build()
        }.build()
        val media = MediaService(JhsHttp(client))
        val version = MutableStateFlow(0)
        val lookup = MediaLibraryBadges(owner, version, { kind ->
            if (kind == "jellyfin" && version.value == 0) null else "https://$kind.invalid/tv/" to "fixture-key"
        }, media::searchServer)
        val model = ResourceViewModel(catalog, lookup, media, unused(), unused(), client)
        val request = ResourceRequest(Work("sample", Source.JAVDB, "ABC-123", "样本"), DetailAction.MEDIA)
        val opened = mutableListOf<String>()
        try {
            compose.setContent {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    GlassRoot(Modifier.fillMaxSize(), surface = {
                        model.state.collectAsState().value?.let { ui ->
                            ResourceScreen(ui.request, model, { _, _ -> }, { link, configured ->
                                assertTrue(configured)
                                opened += link
                            }, { _, _ -> }, {}, model::close)
                        }
                    }, overlay = {})
                }
            }
            compose.runOnIdle { repeat(2) { model.open(request) } }
            compose.waitUntil(5_000) { model.state.value == null }
            compose.runOnIdle {
                assertEquals(listOf("https://emby.invalid/tv/web/index.html#!/item?id=video"), opened)
                version.value++
                model.open(request.copy())
            }
            fun waitForChoices() = compose.waitUntil(5_000) {
                compose.onAllNodesWithText("选择已有视频").fetchSemanticsNodes().isNotEmpty()
            }
            waitForChoices()
            compose.onNodeWithText("ABC-123 字幕").performScrollTo().performClick()
            compose.runOnIdle {
                assertEquals("https://jellyfin.invalid/tv/web/#/details?id=video", opened.last())
                assertEquals(2, opened.size)
                model.open(request.copy())
            }
            waitForChoices()
            compose.runOnIdle { version.value++ }
            compose.waitUntil(5_000) { model.state.value == null }
            compose.runOnIdle { model.open(request.copy()) }
            waitForChoices()
            compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
            assertNull(model.state.value)
            compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            compose.runOnIdle { assertEquals(2, opened.size) }
        } finally {
            model.viewModelScope.cancel()
            owner.cancel()
        }
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> throw AssertionError("Unexpected call: $method")
    } as T
}
