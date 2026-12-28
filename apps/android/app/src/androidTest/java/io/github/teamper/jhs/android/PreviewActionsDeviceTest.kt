package io.github.teamper.jhs.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.SheetPolicy
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PreviewActionsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val hash = "a".repeat(40)
    private val sample = Work("example", Source.JAVDB, "ABC-123", "列表样本",
        magnets = listOf(Magnet("magnet:?xt=urn:btih:$hash", "ABC-123 高清")))

    private fun loader(): SheetLoader {
        val bitmap = Bitmap.createBitmap(256, 4096, Bitmap.Config.RGB_565)
        val png = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        bitmap.recycle()
        val url = "https://javstore.net/fixture.png".toHttpUrl()
        val http = JhsHttp(OkHttpClient.Builder().addInterceptor { chain ->
            check(chain.request().url == url)
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(png.toResponseBody("image/png".toMediaType())).build()
        }.build())
        val media = object : MediaRepository by MediaService(http) {
            override suspend fun sheets(source: SheetSource, number: String, refresh: Boolean) =
                listOf(SheetMatch(url, MatchConfidence.CONFIRMED))
        }
        return SheetLoader(compose.activity.cacheDir, media, http)
    }

    @Test fun cancelDownloadRestoresTheScrolledImageAndItsUndoEvenAfterTheCardDisappears() {
        val loader = loader()
        val policies = flowOf(SheetPolicy())
        val events = mutableListOf<ResourceEvent>()
        var work by mutableStateOf(sample)
        val snackbar = SnackbarHostState()
        compose.setContent {
            val scope = rememberCoroutineScope()
            var choosing by remember { mutableStateOf(false) }
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    if (work.flags == 0) WorkCard(work, false, false, {}, {})
                    QuickLongPreview(work, Preferences(), policies, loader, true, emptyList(), choosing, snackbar,
                        favorite = { enabled ->
                            val previous = work
                            work = work.copy(flags = if (enabled) Status.FAVORITE.bit else 0)
                            scope.launch {
                                if (snackbar.showSnackbar("已更新", "撤销", duration = SnackbarDuration.Short) ==
                                    SnackbarResult.ActionPerformed) work = previous
                            }
                        },
                        resource = { assertEquals(DetailAction.MAGNETS, it); choosing = true },
                        openTask = { error("没有任务") }, dismiss = { error("关闭下载不应退出预览") })
                    if (choosing) QuickOfflineSheet(remember { ResourceUiState(ResourceRequest(work, DetailAction.MAGNETS)) },
                        { events += it }, {}, {}, { choosing = false })
                }, overlay = {})
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("quick-long-list").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("quick-long-list").performScrollToIndex(8)
        val tile = compose.onNodeWithTag("sheet-tile-2048")
        val position = tile.getUnclippedBoundsInRoot()
        compose.onNodeWithTag("preview-favorite").assertIsOff().performClick()
        compose.onNodeWithTag("preview-favorite").assertIsOn()
        compose.onNodeWithText(sample.title).assertDoesNotExist()
        compose.onNodeWithText("选资源下载").performClick()
        compose.onAllNodesWithText("快速离线下载").assertCountEquals(1)
        compose.onNodeWithText("投递 115").performScrollTo().performClick()
        compose.onNodeWithText("重新选择").performScrollTo().performClick()
        compose.mainClock.advanceTimeBy(6_000)
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("quick-long-preview").assertIsDisplayed()
        compose.onNodeWithText("撤销").performClick()
        compose.onNodeWithTag("preview-favorite").assertIsOff()
        assertEquals(position, tile.getUnclippedBoundsInRoot())
        compose.runOnIdle { assertTrue(events.none { it is ResourceEvent.Submit }) }
    }

    @Test fun aCoveredMediaButtonKeepsTheLastTileInPlaceAtLargeFontAndRapidFavoriteTapsAreIgnored() {
        val loader = loader()
        val policies = flowOf(SheetPolicy())
        val badge = MediaBadgeLookup { true }
        val waiting = CompletableDeferred<Unit>()
        val changes = mutableListOf<Boolean>()
        var work by mutableStateOf(sample)
        compose.setContent {
            var choosing by remember { mutableStateOf(false) }
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f),
                    LocalMediaBadgeLookup provides badge) {
                    Box(Modifier.width(280.dp).height(560.dp)) {
                        GlassRoot(Modifier.fillMaxSize(), surface = {
                            QuickLongPreview(work, Preferences(), policies, loader, true, emptyList(), choosing,
                                remember { SnackbarHostState() }, favorite = {
                                    changes += it
                                    waiting.await()
                                    work = sample.copy(flags = Status.FAVORITE.bit)
                                }, resource = { choosing = true }, openTask = {}, dismiss = { error("应留在预览") })
                            if (choosing) QuickOfflineSheet(remember { ResourceUiState(ResourceRequest(work, DetailAction.MAGNETS)) },
                                { check(it !is ResourceEvent.Submit) }, {}, {}, { choosing = false })
                        }, overlay = {})
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("quick-long-list").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("preview-media").assertIsDisplayed()
        val favorite = compose.onNodeWithTag("preview-favorite")
        favorite.performClick()
        favorite.assertIsNotEnabled().performTouchInput { click() }
        compose.runOnIdle { assertEquals(listOf(true), changes); waiting.complete(Unit) }
        favorite.assertIsEnabled().assertIsOn()
        compose.onNodeWithTag("quick-long-list").performScrollToIndex(15)
        val last = compose.onNodeWithTag("sheet-tile-3840")
        val position = last.getUnclippedBoundsInRoot()
        compose.onNodeWithTag("preview-download").assertIsDisplayed().performClick()
        compose.onNodeWithText("快速离线下载").assertExists()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("preview-media").assertIsDisplayed()
        assertEquals(position, last.getUnclippedBoundsInRoot())
    }

    @Test fun openKnownVideosOrChooseAnExactReceiptWithoutSubmitting() {
        val loader = loader()
        val policies = flowOf(SheetPolicy(manual = true))
        val pending = DownloadReceipt("one", "ABC-123", "one115", hash, DownloadState.PENDING, 1)
        val other = pending.copy(key = "two", site = "pan123", state = DownloadState.SUBMITTED)
        var tasks by mutableStateOf(listOf(pending, other))
        val opened = mutableListOf<DownloadReceipt>()
        val actions = mutableListOf<DetailAction>()
        val badge = MediaBadgeLookup { true }
        compose.setContent {
            var menu by remember { mutableStateOf(true) }
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                CompositionLocalProvider(LocalMediaBadgeLookup provides badge) {
                    GlassRoot(Modifier.fillMaxSize(), surface = {
                        if (menu) QuickSheet(sample, {}, {}, {}, {}, {}, { actions += it; menu = false })
                        else QuickLongPreview(sample, Preferences(), policies, loader, true, tasks, false,
                            remember { SnackbarHostState() }, {}, { actions += it }, { opened += it }, {})
                    }, overlay = {})
                }
            }
        }
        compose.onNodeWithText("打开已有视频").performScrollTo().performClick()
        compose.onNodeWithTag("preview-media").performClick()
        compose.onNodeWithTag("preview-tasks").performClick()
        compose.onNodeWithText("选择下载任务").assertExists()
        compose.onNodeWithText("123 云盘", substring = true).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf(other), opened); tasks = listOf(pending) }
        compose.onNodeWithTag("preview-tasks").performClick()
        compose.onNodeWithText("其他版本").performClick()
        compose.runOnIdle {
            assertEquals(listOf(other, pending), opened)
            assertEquals(listOf(DetailAction.MEDIA, DetailAction.MEDIA, DetailAction.MAGNETS), actions)
        }
    }
}
