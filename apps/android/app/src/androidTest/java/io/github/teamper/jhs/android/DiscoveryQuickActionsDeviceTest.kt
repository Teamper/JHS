package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.SheetPolicy
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.MediaService
import io.github.teamper.jhs.session.JhsHttp
import kotlinx.coroutines.flow.flowOf
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DiscoveryQuickActionsDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val sample = Work("sample", Source.JAVDB, "ABC-123", "列表样本", magnets = listOf(
        Magnet("magnet:?xt=urn:btih:" + "a".repeat(40), "ABC-123 样本磁力")))

    @Test fun noDetailNavigationOrSubmissionBeforeConfirmation() {
        val http = JhsHttp(OkHttpClient.Builder().addInterceptor { error("手动长图不应自动访问网络") }.build())
        val loader = SheetLoader(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, MediaService(http), http)
        val policies = flowOf(SheetPolicy(manual = true))
        val events = mutableListOf<ResourceEvent>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                var menu by remember { mutableStateOf(false) }
                var action by remember { mutableStateOf<DetailAction?>(null) }
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    WorkCard(sample, false, false, { error("不应进入详情") }, { menu = true })
                    if (menu) QuickSheet(sample, { menu = false }, {}, {}, {}, {}, { menu = false; action = it })
                    if (action == DetailAction.LONG) {
                        QuickLongPreview(sample, Preferences(dataSaver = true), policies, loader, true, emptyList(),
                            false, remember { SnackbarHostState() }, {}, { action = it }, {}) { action = null }
                    }
                    if (action == DetailAction.MAGNETS) {
                        val state = remember { ResourceUiState(ResourceRequest(sample, DetailAction.MAGNETS)) }
                        QuickOfflineSheet(state, { events += it }, {}, {}, { action = null })
                    }
                }, overlay = {})
            }
        }
        compose.onNodeWithContentDescription("快捷标记").performClick()
        compose.onNodeWithText("预览长缩略图").performScrollTo().performClick()
        compose.onNodeWithTag("quick-long-preview").assertIsDisplayed()
        compose.onNodeWithContentDescription("关闭长缩略图").performClick()
        compose.onNodeWithContentDescription("快捷标记").performClick()
        compose.onNodeWithText("快速离线下载").performScrollTo().performClick()
        compose.onNodeWithText("投递 115").performScrollTo().performClick()
        compose.onNodeWithText("重新选择").performScrollTo().performClick()
        compose.onNodeWithText("投递 123").performScrollTo().performClick()
        compose.runOnIdle { assertTrue(events.none { it is ResourceEvent.Submit }) }
        compose.onNodeWithText("确认投递").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(listOf(ResourceEvent.Submit("pan123", sample.magnets.single())), events.filterIsInstance<ResourceEvent.Submit>())
        }
    }

    @Test fun failedAggregateResultOpensTheTaskInsteadOfSubmittingUnderTheCurrentLogin() {
        val receipt = DownloadReceipt("local", "ABC-123", "one115", "a".repeat(40), DownloadState.FAILED, 1,
            attemptId = "attempt", retryable = true)
        val search = MagnetSearchState(results = mapOf("BTSOW" to sample.magnets))
        var opened = 0
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                DetailPage(sample.copy(magnets = emptyList()), false, null, PaddingValues(0.dp), copy = {},
                    flag = {}, rate = {}, selected = emptySet(), more = {}, action = {}, open = {}, showActor = {},
                    magnetPreview = MagnetPreview(search), defaultCloud = "one115", feed = DetailFeed(downloads = listOf(receipt)),
                    submitMagnet = { _, _ -> error("已有回执不能作为新任务投递") }, tasks = { opened++ })
            }
        }
        compose.onNodeWithTag("work-detail").performScrollToNode(hasText("查看失败任务"))
        compose.onNodeWithText("查看失败任务").performClick()
        compose.runOnIdle { assertEquals(1, opened) }
    }

    @Test fun emptyFilteredPagesStopAtABoundedManualContinuationAndClearingRestoresCards() {
        var frame by mutableStateOf(DiscoverUiState(feed = CatalogFeed(works = listOf(sample)),
            preferences = Preferences(autoPage = false)))
        var pages = 0
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    DiscoverScreen(frame, { event ->
                        frame = when (event) {
                            is DiscoverUiEvent.FilterChanged -> frame.copy(options = frame.options.toggle(event.value))
                            DiscoverUiEvent.ClearLocalFilters -> frame.copy(options = frame.options.copy(filters = emptySet()))
                            DiscoverUiEvent.NextPage -> {
                                pages++
                                frame.copy(feed = frame.feed.copy(nextPage = pages + 2))
                            }
                            DiscoverUiEvent.ReadFacets, DiscoverUiEvent.CloseFacets -> frame
                            else -> error("意外操作 $event")
                        }
                    }, PaddingValues(0.dp), emptySet(), {}, {}, {}, {}, {})
                }, overlay = {})
            }
        }
        val filter = compose.onNodeWithContentDescription("筛选与排序")
        compose.onNodeWithText("隐藏已下载").assertDoesNotExist()
        compose.onNodeWithText("仅带字幕").assertDoesNotExist()
        filter.performClick()
        compose.onNodeWithText("隐藏已下载").performScrollTo().performClick().assertIsSelected()
        compose.onNodeWithText("仅带字幕").performScrollTo().performClick().assertIsSelected()
        compose.onNodeWithText("完成").performScrollTo().performClick()
        filter.assert(hasStateDescription("已启用 2 项条件"))
        compose.onNodeWithTag("filter-badge").assertTextEquals("2")
        compose.onNodeWithText(sample.title).assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(2, frame.options.filters.size)
            frame = frame.copy(feed = frame.feed.copy(nextPage = 2), preferences = Preferences(autoPage = true))
        }
        compose.onNodeWithText("加载下一页").assertExists()
        compose.runOnIdle {
            assertEquals(3, pages)
            frame = frame.copy(preferences = Preferences(autoPage = false))
        }
        compose.onNodeWithText("清除本地筛选").performClick()
        compose.onNodeWithTag("filter-badge").assertDoesNotExist()
        compose.onNodeWithText(sample.title).assertExists()
        compose.runOnIdle { assertEquals(3, pages) }
    }

    @Test fun libraryBadgeFollowsConfigurationInListAndDetail() {
        var lookup by mutableStateOf(MediaBadgeLookup { it == sample.number })
        var detail by mutableStateOf(false)
        val actions = mutableListOf<DetailAction>()
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                CompositionLocalProvider(LocalMediaBadgeLookup provides lookup) {
                    if (detail) DetailPage(sample, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                        selected = emptySet(), more = {}, action = { actions += it }, open = {}, showActor = {})
                    else WorkCard(sample, true, false, { detail = true }, {})
                }
            }
        }
        fun waitForBadge() = compose.waitUntil(5_000) {
            compose.onAllNodesWithText("库内已有", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        waitForBadge()
        compose.onNodeWithText(sample.title).performClick()
        compose.onNodeWithTag("detail-number").assertExists()
        waitForBadge()
        compose.onNodeWithTag("detail-open-media").performClick()
        compose.runOnIdle { assertEquals(listOf(DetailAction.MEDIA), actions) }
        compose.runOnIdle { lookup = MediaBadgeLookup { false } }
        compose.onNodeWithText("库内已有", useUnmergedTree = true).assertDoesNotExist()
    }
}
