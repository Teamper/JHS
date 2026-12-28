package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.cloud.*
import io.github.teamper.jhs.database.LibraryDatabase
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.ReceiptDatabase
import io.github.teamper.jhs.database.ReceiptRow
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.mine.CloudTasksScreen
import io.github.teamper.jhs.mine.CloudTasksViewModel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import java.lang.reflect.Proxy
import java.util.UUID
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class DownloadTasksDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val hash = "a".repeat(40)
    private val magnet = Magnet("magnet:?xt=urn:btih:$hash", "ABC-123 样本")
    private val work = Work("sample", Source.JAVDB, "ABC-123", "样本", magnets = listOf(magnet))
    private val receipt = DownloadReceipt("local:one", "ABC-123", "one115", hash,
        DownloadState.PENDING, 1_788_000_000_000, attemptId = "first")

    @Test fun durableReceiptsVetoDuplicateStaleAndUnconfirmedChoicesBeforeAnyNetworkOrLogin() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "task-test-" + UUID.randomUUID() + ".sqlite"
        val database = ReceiptDatabase.open(context, name)
        val library = LibraryDatabase.inMemory(context)
        try {
            val store = database.receipts()
            val http = JhsHttp(OkHttpClient.Builder().addInterceptor { error("不应发送请求") }.build())
            val cloud = CloudOperations(http, JhsDeviceStore(context), store, LibraryStore(library),
                autoMark = { false }, markDownloaded = { error("不应标记下载") })
            fun draft(attempt: String) = ReceiptRow(receipt.key, buildJsonObject {
                put("carNum", "ABC-123")
                put("resource", magnet.uri)
                put("state", "pending")
                put("providerId", "one115")
                put("attemptId", attempt)
                put("accountBinding", "fixture-only")
            }.toString())
            store.put(draft("old"))
            val rows = cloud.downloads.first()
            val old = rows.single()
            val conflict = rows.downloadPlan(work.number, "pan123", magnet.uri)
            assertEquals(old, cloud.submit("one115", work, magnet).receipt)
            assertNull(cloud.submit("pan123", work, magnet).receipt)
            store.put(draft("new"))
            assertNull(cloud.submit("pan123", work, magnet, conflict).receipt)
            assertEquals(Verification.STALE, cloud.verifyDownload(old))
            assertEquals(listOf(draft("new")), store.list())
        } finally {
            library.close()
            database.close()
            context.deleteDatabase(name)
        }
    }

    @Test fun dockNamesItsDestinationAndChangingResourcesRequiresConfirmation() {
        val submitted = mutableListOf<Pair<String, Magnet>>()
        val confirmed = mutableListOf<DetailUiEvent.SubmitMagnet>()
        var feed by mutableStateOf(DetailFeed())
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {}, selected = emptySet(),
                    more = {}, action = {}, open = {}, showActor = {}, defaultCloud = "pan123", feed = feed,
                    submitMagnet = { site, item -> submitted += site to item },
                    event = { if (it is DetailUiEvent.SubmitMagnet) confirmed += it })
            }
        }
        compose.onNodeWithTag("detail-download").assertTextContains("投递 123").performClick()
        compose.runOnIdle {
            assertEquals(listOf("pan123" to magnet), submitted)
            feed = DetailFeed(downloads = listOf(receipt.copy(hash = "c".repeat(40))))
        }
        compose.onNodeWithTag("detail-download").performClick()
        compose.onNodeWithText("同番号已有其他资源", substring = true).assertExists()
        compose.onNodeWithText("重新选择").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, submitted.size); assertTrue(confirmed.isEmpty()) }
        compose.onNodeWithTag("detail-download").performClick()
        compose.onNodeWithText("确认投递").performScrollTo().performClick()
        compose.runOnIdle {
            val choice = confirmed.single()
            assertEquals("pan123", choice.site)
            assertEquals(feed.downloads, choice.confirmation?.conflicts)
            assertEquals(1, submitted.size)
        }
    }

    @Test fun quickChoiceCannotBeConfirmedIfItsConflictIsReplaced() {
        val events = mutableListOf<ResourceEvent>()
        var state by mutableStateOf(ResourceUiState(ResourceRequest(work, DetailAction.MAGNETS), downloads = listOf(receipt)))
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    QuickOfflineSheet(state, { events += it }, {}, {}, {})
                }, overlay = {})
            }
        }
        compose.onNodeWithText("投递 115").assertDoesNotExist()
        compose.onNodeWithText("投递 123").performScrollTo().performClick()
        compose.onNodeWithText("另一云盘已有这条资源", substring = true).assertExists()
        compose.runOnIdle { state = state.copy(downloads = listOf(receipt.copy(attemptId = "replacement"))) }
        compose.onNodeWithText("确认投递").assertIsNotEnabled()
        compose.onNodeWithText("重新选择").performScrollTo().performClick()
        compose.runOnIdle { assertTrue(events.none { it is ResourceEvent.Submit }) }
    }

    @Test fun detailLetsTheUserChooseBetweenDrivesAndDoesNotFollowAReplacedAttempt() {
        val other = receipt.copy(key = "local:two", site = "pan123", attemptId = "other",
            state = DownloadState.FAILED, retryable = true)
        val different = receipt.copy(key = "local:three", hash = "c".repeat(40), attemptId = "different")
        val opened = mutableListOf<DownloadReceipt>()
        var feed by mutableStateOf(DetailFeed(downloads = listOf(different, other, receipt)))
        var preview by mutableStateOf(MagnetPreview())
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {}, selected = emptySet(),
                    more = {}, action = {}, open = {}, showActor = {}, defaultCloud = "one115", feed = feed,
                    magnetPreview = preview, viewTask = { opened += it },
                    submitMagnet = { _, _ -> error("不可重投") }, event = { check(it !is DetailUiEvent.SubmitMagnet) })
            }
        }
        compose.onNodeWithTag("detail-download").assertTextContains("2 项任务").performClick()
        compose.onNodeWithText("选择下载任务").assertExists()
        compose.onNodeWithText("123 云盘", substring = true).performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(listOf(other), opened)
            preview = MagnetPreview(result = receipt)
            feed = feed.copy(downloads = listOf(receipt.copy(attemptId = "replacement")))
        }
        compose.onNodeWithTag("detail-download").assertTextContains("回执已更新").performClick()
        compose.runOnIdle { assertEquals(listOf(other, receipt), opened) }
    }

    @Test fun moreResourcesRequiresNewConsentAfterChangingTheDestinationAccount() {
        val sent = mutableListOf<DetailUiEvent.SubmitMagnet>()
        var feed by mutableStateOf(DetailFeed(downloads = listOf(receipt)))
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {}, selected = emptySet(),
                    more = {}, action = {}, open = {}, showActor = {}, feed = feed,
                    submitMagnet = { _, _ -> error("跨盘须确认") },
                    event = { if (it is DetailUiEvent.SubmitMagnet) sent += it })
            }
        }
        compose.onNodeWithTag("work-detail").performScrollToNode(hasText("更多资源 ›"))
        compose.onNodeWithText("更多资源 ›").performClick()
        compose.onNodeWithText("投递 115").assertDoesNotExist()
        compose.onNodeWithText("投递 123").performScrollTo().performClick()
        compose.runOnIdle { feed = feed.copy(sessions = mapOf("pan123" to 1)) }
        compose.onNodeWithText("确认投递").assertIsNotEnabled()
        compose.onNodeWithText("重新选择").performScrollTo().performClick()
        compose.onNodeWithText("投递 123").performScrollTo().performClick()
        compose.onNodeWithText("确认投递").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals("pan123", sent.single().site)
            assertEquals(1, sent.single().session)
            assertEquals(listOf(receipt), sent.single().confirmation?.conflicts)
        }
    }

    @Test fun openingOneOfTwoDrivesPinsTheAttemptAndNeverFollowsAReplacement() {
        val other = receipt.copy(key = "local:two", site = "pan123", attemptId = "other",
            state = DownloadState.FAILED, retryable = true)
        val rows = MutableStateFlow(listOf(other, receipt))
        val type = CloudRepository::class.java
        val unused = Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, _ ->
            error("不应访问云盘 " + method.name)
        } as CloudRepository
        val cloud = object : CloudRepository by unused {
            override val downloads = rows
            override suspend fun pending() = emptyList<Nothing>()
            override suspend fun verifyDownload(item: DownloadReceipt): Verification {
                assertEquals(receipt, item)
                return Verification.INCOMPLETE
            }
        }
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                val nav = rememberNavController()
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    NavHost(nav, startDestination = DiscoverRoute) {
                        composable<DiscoverRoute> {
                            val downloads by rows.collectAsState()
                            val state = ResourceUiState(ResourceRequest(work, DetailAction.MAGNETS), downloads = downloads)
                            QuickOfflineSheet(state, { check(it !is ResourceEvent.Submit) }, {}, {}, {}, nav::openDownloadTask)
                        }
                        composable<CloudTasksRoute> { entry ->
                            val model = remember(entry) { CloudTasksViewModel(cloud, entry.toRoute<CloudTasksRoute>().target()) }
                            DisposableEffect(model) { onDispose { model.viewModelScope.cancel() } }
                            CloudTasksScreen(model, PaddingValues(8.dp))
                        }
                    }
                }, overlay = {})
            }
        }
        compose.onNodeWithText("投递 115").assertDoesNotExist()
        compose.onNodeWithText("投递 123").assertDoesNotExist()
        compose.onNodeWithText("115 云盘 · 待核实").assertExists()
        compose.onNodeWithText("123 云盘 · 失败").assertExists()
        compose.onNodeWithText("查看任务").performScrollTo().performClick()
        compose.waitUntilAtLeastOneExists(hasText("本次任务"), 5_000)
        compose.onNodeWithText("核实").performClick()
        compose.onNodeWithText(Verification.INCOMPLETE.message).assertExists()
        compose.onNodeWithText("重试").assertDoesNotExist()
        compose.runOnIdle { rows.value = listOf(receipt.copy(attemptId = "next", state = DownloadState.DOWNLOADING), other) }
        compose.waitUntilAtLeastOneExists(hasText("未找到本次任务"), 5_000)
        compose.onNodeWithText("核实").assertDoesNotExist()
        compose.onNodeWithText("全部任务").performClick()
        compose.onNode(hasText("失败") and hasClickAction()).performClick()
        compose.onNodeWithText("重试").assertExists()
        compose.onNodeWithText("核实").assertDoesNotExist()
        compose.onNodeWithText("清除筛选").performClick()
        compose.onNodeWithText("核实").assertExists()
    }
}
