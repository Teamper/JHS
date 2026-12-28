package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.RoomLibraryRepository
import io.github.teamper.jhs.database.LibraryDatabase
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.database.StateService
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.discover.ShareInput
import io.github.teamper.jhs.mine.HistoryScreen
import io.github.teamper.jhs.mine.HistoryViewModel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.sync.PortableBackupService
import io.github.teamper.jhs.sync.SyncModel
import java.lang.reflect.Proxy
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class HistoryNavigationDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val item = Work("history", Source.JAVBUS, "ABC-104", "本机样本", "https://www.javbus.com/history")

    @Test fun coldShareAndDeferredLoginShareNavigateOnceAndReturnToTheOriginalPage() {
        val saved = SavedStateHandle()
        val coordinator = compose.runOnUiThread {
            AppCoordinator((context.applicationContext as JhsApplication).graph, saved).apply {
                start(ShareInput("ABC-123"))
            }
        }
        try {
            compose.setContent {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    val nav = rememberNavController()
                    val entry by nav.currentBackStackEntryAsState()
                    val startup by coordinator.state.collectAsStateWithLifecycle()
                    // Keep the real share host and typed routes without loading an online catalog.
                    GlassRoot(surface = {
                        if (startup.ready) NavHost(nav, startDestination = LibraryRoute) {
                            composable<LibraryRoute> { TextAction("返回原页", {}) }
                            composable<ExactSearchRoute> {
                                TextAction("精确 " + it.toRoute<ExactSearchRoute>().exactNumber, { nav.popBackStack() })
                            }
                            composable<WorkDetailRoute> {
                                TextAction("详情 " + it.toRoute<WorkDetailRoute>().seed().url, { nav.popBackStack() })
                            }
                        }
                    }, overlay = { SharedTextHost(coordinator, nav, entry) })
                }
            }
            compose.waitUntilAtLeastOneExists(hasText("识别为 ABC-123"), 8_000)
            compose.onNodeWithTag("share-text").performTextReplacement("ＦＣ２＿１２３")
            compose.waitUntilAtLeastOneExists(hasText("识别为 FC2-PPV-123"), 8_000)
            compose.waitUntil(8_000) { coordinator.shares.state.value?.preview != null }
            compose.runOnIdle { assertFalse(coordinator.state.value.ready) }
            compose.onNodeWithText("精确搜索").performScrollTo().performClick()
            compose.waitUntilAtLeastOneExists(hasText("精确 FC2-PPV-123"), 20_000)
            compose.onNodeWithText("精确 FC2-PPV-123").performClick()
            compose.waitUntilAtLeastOneExists(hasText("返回原页"), 8_000)
            compose.runOnIdle {
                assertNull(coordinator.shareDestination.value)
                saved["activeLoginSite"] = "javdb"
                coordinator.receiveShare(ShareInput("ABC-456"))
                coordinator.receiveShare(ShareInput("标题 https://javdb.com/v/sample?locale=zh"))
            }
            compose.onNodeWithTag("share-review").assertDoesNotExist()
            compose.runOnIdle { saved["activeLoginSite"] = null }
            compose.waitUntilAtLeastOneExists(hasText("打开 JavDB 作品详情"), 8_000)
            compose.onNodeWithText("打开 JavDB 作品详情").performScrollTo().performClick()
            val detail = "详情 https://javdb.com/v/sample"
            compose.waitUntilAtLeastOneExists(hasText(detail), 8_000)
            compose.onNodeWithText(detail).performClick()
            compose.waitUntilAtLeastOneExists(hasText("返回原页"), 8_000)
            compose.onNodeWithTag("share-review").assertDoesNotExist()
            compose.runOnIdle {
                assertNull(coordinator.shares.state.value)
                assertNull(coordinator.shareDestination.value)
            }
        } finally { compose.runOnUiThread { coordinator.viewModelScope.cancel() } }
    }

    @Test fun localLookupRejectsDuplicateRowsAndAliasesAndVisitRemovalNeverChangesPortableData() = runBlocking {
        val db = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(db)
            val library = RoomLibraryRepository(store, StateService(store))
            val short = item.copy(number = "FC2-1234567")
            val long = item.copy(number = "FC2-PPV-1234567")
            store.apply(mapOf("car_list" to JsonArray(listOf(short.portableFields()))))
            assertEquals(short.number, library.historyWork("fc2 ppv 1234567")?.number)
            store.apply(mapOf("car_list" to JsonArray(listOf(item, item, short, long).map(Work::portableFields))))
            assertNull(library.historyWork("ABC-104"))
            assertNull(library.historyWork("FC2-1234567"))
            assertNull(library.historyWork("ABC-105"))
            store.apply(mapOf("car_list" to JsonArray(listOf(item.portableFields()))))
            val before = SyncModel.project(JsonObject(store.data()))
            val other = item.copy(url = "https://www.javbus.com/private", title = "私密浏览")
            library.recordVisit(item)
            library.recordVisit(other)
            library.recordVisit(item)
            assertEquals(listOf(item.url, other.url), library.recent.first().map(Work::url))
            assertFalse(PortableBackupService(store).export(false).contains("私密浏览"))
            assertEquals(before, SyncModel.project(JsonObject(store.data())))
            library.removeVisit(requireNotNull(item.url))
            assertEquals(other.url, library.recent.first().single().url)
            library.clearVisits()
            assertTrue(library.recent.first().isEmpty())
            assertEquals(before, SyncModel.project(JsonObject(store.data())))
            assertTrue(store.operations().isEmpty())
        } finally { db.close() }
    }

    @Test fun expandedFourthNumberReturnsToItsPositionAndUnknownOfflineNumberRequiresConfirmation() {
        val db = LibraryDatabase.inMemory(context)
        val store = LibraryStore(db)
        val library = RoomLibraryRepository(store, StateService(store))
        val cloud = object : CloudRepository by noCloudActions() {
            override val downloads = flowOf(emptyList<DownloadReceipt>())
            override suspend fun pending() = emptyList<Pair<String, JsonObject>>()
        }
        val model = HistoryViewModel(library, cloud, SavedStateHandle())
        try {
            runBlocking {
                store.apply(mapOf("car_list" to JsonArray(listOf(item.portableFields())),
                    "activity_log" to buildJsonObject {
                        put("entries", buildJsonArray {
                            for (i in 1..12) add(buildJsonObject {
                                put("id", "web-$i")
                                put("createdAt", "2026-12-01T12:00:${10 + i}Z")
                                put("type", "history-batch-state")
                                put("commitState", "committed")
                                val codes = if (i == 1) 101..104 else (200 + i)..(200 + i)
                                put("changes", JsonArray(codes.map { buildJsonObject { put("carNum", "ABC-$it") } }))
                            })
                        })
                    }, "offline_history" to buildJsonArray {
                        add(buildJsonObject {
                            put("id", "web-attempt")
                            put("providerId", "115")
                            put("carNum", "ABC-301")
                            put("status", "failed")
                        })
                    }))
                library.recordVisit(item)
                library.recordVisit(item.copy(url = "https://www.javbus.com/other", title = "另一部"))
            }
            compose.setContent {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    GlassRoot(surface = {
                        val nav = rememberNavController()
                        NavHost(nav, startDestination = HistoryRoute) {
                            composable<HistoryRoute> {
                                HistoryScreen(model, PaddingValues(12.dp), { nav.navigate(WorkDetailRoute(it)) }, nav::openExactSearch)
                            }
                            composable<WorkDetailRoute> {
                                TextAction("详情 " + it.toRoute<WorkDetailRoute>().title, { nav.popBackStack() })
                            }
                            composable<ExactSearchRoute> {
                                TextAction("精确 " + it.toRoute<ExactSearchRoute>().exactNumber, { nav.popBackStack() })
                            }
                        }
                    }, overlay = {})
                }
            }
            compose.onNodeWithText("操作记录").performClick()
            compose.onNodeWithTag("history-search").performTextInput("ABC-")
            compose.onNodeWithTag("history-search").performImeAction()
            compose.waitUntilAtLeastOneExists(hasText("ABC-212"), 8_000)
            val list = compose.onNodeWithTag("history-results")
            list.performScrollToNode(hasText("展开其余 1 部"))
            compose.onNodeWithText("展开其余 1 部").performClick()
            list.performScrollToNode(hasText("ABC-104"))
            compose.onNodeWithText("ABC-104").performClick()
            compose.waitUntilAtLeastOneExists(hasText("详情 本机样本"), 8_000)
            compose.onNodeWithText("详情 本机样本").performClick()
            compose.onNodeWithTag("history-search").assertTextContains("ABC-")
            compose.onNodeWithText("ABC-104").assertIsDisplayed()
            compose.onNodeWithText("撤销").assertDoesNotExist()
            compose.onNodeWithText("离线历史").performScrollTo().performClick()
            compose.waitUntilAtLeastOneExists(hasText("ABC-301"), 8_000)
            compose.onNodeWithText("重试").assertDoesNotExist()
            compose.onNodeWithText("ABC-301").performClick()
            compose.waitUntilAtLeastOneExists(hasText("精确搜索"), 8_000)
            compose.onNodeWithText("精确 ABC-301").assertDoesNotExist()
            compose.onNodeWithText("精确搜索").performClick()
            compose.onNodeWithText("精确 ABC-301").performClick()
            compose.onNodeWithText("浏览").performScrollTo().performClick()
            compose.waitUntilAtLeastOneExists(hasText("另一部"), 8_000)
            compose.onAllNodesWithText("移除")[0].performClick()
            compose.waitUntilDoesNotExist(hasText("另一部"), 8_000)
            compose.onNodeWithText("清空浏览记录").performClick()
            compose.onNodeWithText("确认清空").performClick()
            compose.waitUntilAtLeastOneExists(hasText("没有匹配的记录"), 8_000)
            runBlocking {
                assertTrue(library.recent.first().isEmpty())
                assertTrue(store.operations().isEmpty())
                assertEquals(12, library.history.first().operations.size)
            }
        } finally {
            model.viewModelScope.cancel()
            db.close()
        }
    }

    private fun noCloudActions() = Proxy.newProxyInstance(CloudRepository::class.java.classLoader,
        arrayOf(CloudRepository::class.java)) { _, method, _ -> error("Unexpected cloud action $method") } as CloudRepository
}
