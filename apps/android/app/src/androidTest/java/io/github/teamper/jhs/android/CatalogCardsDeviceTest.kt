package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.cloud.TaskCounts
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.detail.QuickSheet
import io.github.teamper.jhs.detail.WorkEditSheet
import io.github.teamper.jhs.detail.EditSheet
import io.github.teamper.jhs.data.FollowRepository
import io.github.teamper.jhs.detail.DetailPage
import io.github.teamper.jhs.discover.DiscoverScreen
import io.github.teamper.jhs.discover.CatalogFeed
import io.github.teamper.jhs.discover.Channel
import io.github.teamper.jhs.discover.DiscoverUiEvent
import io.github.teamper.jhs.discover.DiscoverUiState
import io.github.teamper.jhs.discover.DiscoverViewModel
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.PreferencesRepository
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.follow.FollowAction
import io.github.teamper.jhs.follow.FollowCatalog
import io.github.teamper.jhs.follow.FollowScreen
import io.github.teamper.jhs.follow.FollowFilters
import io.github.teamper.jhs.follow.FollowQueueState
import io.github.teamper.jhs.follow.FollowRows
import io.github.teamper.jhs.follow.FollowUiEvent
import io.github.teamper.jhs.follow.FollowUiState
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CatalogCardsDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun relatedCardQuickActionTargetsTheCardWithoutOpeningAnotherDetail() {
        val related = Work("related", Source.JAVDB, "ABC-124", "相关作品样本")
        val root = Work("root", Source.JAVDB, "ABC-123", "当前作品样本", related = listOf(related))
        var opened: Work? = null
        var quick: Work? = null
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                DetailPage(root, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                    selected = emptySet(), more = { quick = it }, action = {}, open = { opened = it }, showActor = {})
            }
        }
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex))
            .performScrollToNode(hasText(related.title))
        compose.onNodeWithTag("quick-" + related.key).performClick()
        compose.runOnIdle {
            assertEquals(related, quick)
            assertNull(opened)
        }
    }

    @Test fun discoveringTagsKeepsLoadedPagesAndProjectsLocalEditsWithoutRefetching() {
        val first = Work("first", Source.JAVDB, "ABC-125", "发现首页样本")
        val second = Work("second", Source.JAVDB, "ABC-126", "发现下一页样本")
        val firstPage = listOf(first) + (1..22).map { first.copy(id = "first-$it", title = "发现填充样本 $it") }
        val route = mutableStateOf<Work?>(null)
        val favorite = MutableStateFlow(false)
        val sessions = MutableStateFlow<Map<String, Int>>(emptyMap())
        val pages = mutableListOf<Int>()
        var visible = emptyList<Work>()
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    RetainedPage(route.value == null) {
                        val model = testDiscover(false, false, sessions, load = { query ->
                            if (query.facets) CatalogPage(facets = listOf(Facet("c1", "42", "标签样本", "类别")))
                            else {
                                pages.add(query.page)
                                if (query.page == 1) CatalogPage(works = firstPage, nextPage = 2)
                                else if (pages.count { it == 2 } == 1) throw CatalogAccessRequired("javdb")
                                else CatalogPage(works = listOf(second))
                            }
                        }, project = { rows -> favorite.map { enabled ->
                            rows.map { if (it == first && enabled) it.copy(flags = Status.FAVORITE.bit) else it }
                        } })
                        val frame by model.state.collectAsStateWithLifecycle()
                        SideEffect { visible = frame.works }
                        DiscoverScreen(frame, model::onEvent, PaddingValues(0.dp), emptySet(), manageActors = {},
                            open = { route.value = it }, more = {}, showActor = {}, login = {})
                    }
                    route.value?.let { opened ->
                        PageOverlay(foreground = true) {
                            DetailPage(opened, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                                selected = emptySet(), more = {}, action = {}, open = {}, showActor = {}, back = { route.value = null })
                        }
                    }
                }, overlay = {})
            }
        }
        val grid = compose.onNodeWithTag("discover-results")
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        val toolbarHeight = discoveryToolbarHeight()
        grid.performScrollToNode(hasText("加载下一页"))
        compose.onNodeWithText("加载下一页").performClick()
        grid.performScrollToNode(hasText("打开登录"))
        compose.runOnIdle { sessions.value = mapOf("javbus" to 1) }
        compose.onNodeWithText("打开登录").assertExists()
        compose.runOnIdle {
            assertEquals(listOf(1, 2), pages)
            sessions.value = mapOf("javbus" to 1, "javdb" to 1)
        }
        // All old-session pages must be discarded, including the page before the login challenge.
        compose.waitUntil(6_000) { compose.runOnIdle { pages.size >= 3 } }
        grid.performScrollToIndex(0)
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        grid.performScrollToNode(hasText("加载下一页"))
        compose.onNodeWithText("加载下一页").performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText(second.title).fetchSemanticsNodes().isNotEmpty() }
        val card = compose.onNode(hasText(second.title) and hasClickAction())
        val expected = card.getUnclippedBoundsInRoot()
        card.performClick()
        grid.assertDoesNotExist()
        compose.onNodeWithTag("detail-back").performClick()
        assertEquals(expected, card.getUnclippedBoundsInRoot())
        compose.runOnIdle {
            assertEquals(listOf(1, 2, 1, 2), pages)
            assertEquals(firstPage + second, visible)
        }
        expandDiscoveryToolbar(toolbarHeight)
        val beforeFilters = card.getUnclippedBoundsInRoot()
        compose.onNodeWithContentDescription("筛选与排序").assertIsDisplayed().performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText("标签样本").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("标签样本").assertExists()
        compose.onNodeWithText("完成").performScrollTo().performClick()
        assertEquals(beforeFilters, card.getUnclippedBoundsInRoot())
        compose.runOnIdle { favorite.value = true }
        compose.onNodeWithContentDescription("筛选与排序").performClick()
        compose.onNode(hasText("仅收藏") and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(second.title).assertDoesNotExist()
        compose.runOnIdle {
            assertEquals(listOf(1, 2, 1, 2), pages)
            sessions.value = mapOf("javbus" to 1, "javdb" to 2)
        }
        compose.waitUntil(6_000) { compose.runOnIdle { pages.size == 5 } }
        compose.runOnIdle { assertEquals(listOf(1, 2, 1, 2, 1), pages) }
    }

    @Test fun switchingBackOfflineRestoresTheThirdPageAtTheSameOffsetAndKeepsManualPagination() {
        val calls = mutableListOf<Int>()
        var offline = false
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                val model = testDiscover(true, false, load = { query ->
                    calls += query.page
                    check(!offline)
                    if (query.ranking != null) CatalogPage(listOf(Work("hot", Source.JAVDB, "ABC-999", "热门样本")))
                    else CatalogPage((1..16).map { index ->
                        val id = (query.page - 1) * 16 + index
                        Work("id-$id", Source.JAVDB, "ABC-" + (100 + id), "频道作品 " + id)
                    }, nextPage = query.page + 1)
                })
                val frame by model.state.collectAsStateWithLifecycle()
                DiscoverScreen(frame, model::onEvent, PaddingValues(0.dp), emptySet(), {}, {}, {}, {}, {})
            }
        }
        compose.waitUntil(6_000) { compose.onAllNodesWithText("频道作品 1").fetchSemanticsNodes().isNotEmpty() }
        val grid = compose.onNodeWithTag("discover-results")
        repeat(2) {
            grid.performScrollToNode(hasText("加载下一页"))
            compose.onNodeWithText("加载下一页").performClick()
            compose.waitForIdle()
        }
        grid.performScrollToIndex(35)
        val anchor = compose.onNodeWithText("频道作品 36")
        val bounds = anchor.getUnclippedBoundsInRoot()
        val latest = compose.onNodeWithText("最新")
        latest.performTouchInput {
            down(center)
            moveTo(center + Offset(width * 2f, 0f))
            moveTo(center + Offset(width.toFloat(), 0f))
        }
        latest.assertIsSelected()
        compose.runOnIdle { assertEquals(listOf(1, 2, 3), calls) }
        latest.performTouchInput { up() }
        compose.waitUntil(6_000) { compose.onAllNodesWithText("热门样本").fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { offline = true }
        compose.onNodeWithText("最新").performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText("频道作品 36").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(bounds, anchor.getUnclippedBoundsInRoot())
        compose.runOnIdle {
            assertEquals(listOf(1, 2, 3, 1), calls)
            offline = false
        }
        grid.performScrollToNode(hasText("加载下一页"))
        compose.onNodeWithText("加载下一页").performClick()
        compose.runOnIdle { assertEquals(listOf(1, 2, 3, 1, 4), calls) }
    }

    @Test fun openingAReleaseMarksOnlyThatItemAndSelectionNeverMarksRead() {
        val a = Work("one", Source.JAVDB, "ABC-201", "关注作品甲")
        val b = Work("two", Source.JAVDB, "ABC-202", "关注作品乙")
        val selected = mutableStateOf(setOf(a.key))
        val frame = mutableStateOf(DiscoverUiState(options = Channel.FOLLOWED.defaults(),
            feed = CatalogFeed(listOf(a, b)), readNumbers = emptySet()))
        val snapshots = mutableListOf<Set<String>>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                DiscoverScreen(frame.value, { event ->
                    val current = frame.value
                    when (event) {
                        DiscoverUiEvent.ToggleUnread -> frame.value = current.copy(options = current.options.copy(onlyUnread = true))
                        is DiscoverUiEvent.MarkRead -> {
                            snapshots += event.numbers
                            frame.value = current.copy(readNumbers = current.readNumbers.orEmpty() + event.numbers)
                        }
                        else -> error("意外操作 $event")
                    }
                }, PaddingValues(0.dp), selected.value, {}, {}, {}, {}, {})
            }
        }
        compose.onNodeWithText("未阅 2").assertIsDisplayed()
        compose.onNodeWithText(a.title).performClick()
        compose.runOnIdle { assertTrue(snapshots.isEmpty()); selected.value = emptySet() }
        compose.onNodeWithText("只看未阅").performClick()
        compose.onNodeWithText(a.title).performClick()
        compose.onNodeWithText(a.title).assertDoesNotExist()
        compose.onNodeWithText("未阅 1").assertIsDisplayed()
        compose.onNodeWithText("本次结果标为已阅").performScrollTo().performClick()
        compose.onNodeWithText("未阅 0").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf(setOf("ABC-201"), setOf("ABC-202")), snapshots) }
    }

    @Test fun discoverySortUsesManualPagesAndRestoresTheSourceOrder() {
        val first = Work("sort-a", Source.JAVDB, "ABC-125", "排序甲", votes = 20, releaseDate = "2024-01-01")
        val second = first.copy(id = "sort-b", number = "ABC-126", title = "排序乙", votes = 90, releaseDate = "2023-01-01")
        val later = first.copy(id = "sort-c", number = "ABC-127", title = "排序丙", votes = 60, releaseDate = "2025-01-01")
        val fillers = (1..25).map { first.copy(id = "sort-z$it", title = "填充 $it", votes = null, releaseDate = null) }
        val pages = mutableListOf<Int>()
        var visible = emptyList<Work>()
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    val model = testDiscover(true, true, load = { query ->
                        if (query.facets) CatalogPage()
                        else {
                            pages.add(query.page)
                            if (query.page == 1) CatalogPage(listOf(first, second) + fillers, nextPage = 2)
                            else CatalogPage(listOf(later))
                        }
                    })
                    val frame by model.state.collectAsStateWithLifecycle()
                    SideEffect { visible = frame.works }
                    DiscoverScreen(frame, model::onEvent, PaddingValues(0.dp), emptySet(), manageActors = {},
                        open = {}, more = {}, showActor = {}, login = {})
                }, overlay = {})
            }
        }
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("JavBus").assertDoesNotExist()
        val toolbarHeight = discoveryToolbarHeight()
        fun select(option: String) {
            expandDiscoveryToolbar(toolbarHeight)
            compose.onNodeWithContentDescription("筛选与排序").assertIsDisplayed().performClick()
            compose.onNodeWithText(option).performClick()
        }
        select("评价人数")
        compose.runOnIdle { assertEquals(listOf(second, first), visible.take(2)) }
        val grid = compose.onNodeWithTag("discover-results")
        grid.performScrollToNode(hasText("加载下一页"))
        compose.runOnIdle { assertEquals(listOf(1), pages) }
        compose.onNodeWithText("加载下一页").performClick()
        compose.waitUntil(6_000) { compose.runOnIdle { visible.size == 28 } }
        compose.runOnIdle { assertEquals(listOf(second, later, first), visible.take(3)) }
        select("时间")
        compose.runOnIdle { assertEquals(listOf(later, first, second), visible.take(3)) }
        select("默认")
        compose.runOnIdle {
            assertEquals(listOf(first, second) + fillers + later, visible)
            assertEquals(listOf(1, 2), pages)
        }
    }

    @Test fun aVisibleCardShowsTranslationWithoutOpeningDetail() {
        val work = Work("title", Source.JAVDB, "ABC-128", "リストで読める原題")
        val enabled = mutableStateOf(true)
        var opens = 0
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                val titles = CardTitles(showOriginal = true) { _, show ->
                    show("列表可见译题")
                    AutoCloseable {}
                }
                CompositionLocalProvider(LocalCardTitles provides titles.takeIf { enabled.value }) {
                    WorkCard(work, compact = true, selected = false, open = { opens++ }, more = {})
                }
            }
        }
        compose.waitUntil(6_000) { compose.onAllNodes(hasText("列表可见译题", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText(work.title) and hasClickAction()).assertExists()
        compose.runOnIdle { assertEquals(0, opens); enabled.value = false }
        compose.onNode(hasText(work.title) and hasClickAction()).assertExists()
        compose.onNode(hasText("列表可见译题")).assertDoesNotExist()
    }

    @Test fun flatNavigationOnlySwitchesOnReleaseOfADragStartingInsideTheTwoTabDock() {
        val selected = mutableStateOf(DockTab.DISCOVER)
        val selections = mutableListOf<DockTab>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.fillMaxSize(), surface = {}, overlay = {
                    BottomBar(selected.value, { selections.add(it); selected.value = it },
                        Modifier.align(Alignment.BottomCenter).testTag("dock"))
                })
            }
        }
        val discover = compose.onNodeWithText("发现")
        val library = compose.onNodeWithText("片库")
        compose.onNodeWithTag("dock").performTouchInput {
            swipe(Offset(0f, 25.dp.toPx()), Offset(width - 1f, 25.dp.toPx()), 280)
            swipe(Offset(center.x - 40.dp.toPx(), height - 1f), Offset(center.x + 40.dp.toPx(), height - 1f), 280)
        }
        discover.assertIsSelected().performTouchInput {
            down(center)
            moveTo(center + Offset(width.toFloat(), 0f))
        }
        discover.assertIsSelected()
        library.assertIsNotSelected()
        compose.onNodeWithText("追新").assertDoesNotExist()
        compose.onNodeWithText("我的").assertDoesNotExist()
        compose.runOnIdle { assertTrue(selections.isEmpty()) }
        discover.performTouchInput { up() }
        library.assertIsSelected()
        compose.runOnIdle { assertEquals(listOf(DockTab.LIBRARY), selections) }
    }

    @Test fun draggingAcrossDiscoverySubmitsOnlyTheLastChannelAndLeavesFilterReachable() {
        val choices = mutableListOf<Channel>()
        val channel = mutableStateOf(Channel.LATEST)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.CLEAR) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    DiscoverScreen(DiscoverUiState(options = channel.value.defaults()), { event ->
                        if (event is DiscoverUiEvent.ChangeChannel) {
                            choices += event.value
                            channel.value = event.value
                        }
                    }, PaddingValues(0.dp), emptySet(), {}, {}, {}, {}, {})
                }, overlay = {})
            }
        }
        val latest = compose.onNodeWithText("最新")
        val originalHeight = discoveryToolbarHeight()
        latest.performTouchInput {
            down(center)
            repeat(3) { moveTo(center + Offset(width * (it + 1f), 0f), 90) }
        }
        latest.assertIsSelected()
        compose.runOnIdle { assertTrue(choices.isEmpty()) }
        latest.performTouchInput { up() }
        compose.onNodeWithText("FC2").assertIsSelected()
        compose.runOnIdle { assertEquals(listOf(Channel.FC2), choices) }
        assertEquals(originalHeight, discoveryToolbarHeight())
        compose.onNodeWithContentDescription("筛选与排序").performTouchInput { click() }
        compose.onNodeWithText("完成").assertIsDisplayed()
    }

    @Test fun taskBadgeTracksActiveAndExceptionalCountsAndDisappearsAfterCompletion() {
        val counts = mutableStateOf(TaskCounts(0, 0))
        var opened = false
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                MainHeader(counts.value, {}, { opened = true }, {})
            }
        }
        compose.onNodeWithTag("task-badge").assertDoesNotExist()
        compose.runOnIdle { counts.value = TaskCounts(2, 1, 1) }
        compose.onNodeWithTag("task-badge").assertTextEquals("3")
        compose.onNodeWithContentDescription("下载任务").assert(hasStateDescription("共 3 项，待核实 1 项，失败 1 项")).performClick()
        compose.runOnIdle { assertTrue(opened); counts.value = TaskCounts(1, 0) }
        compose.onNodeWithTag("task-badge").assertTextEquals("1")
        compose.runOnIdle { counts.value = TaskCounts(0, 0) }
        compose.onNodeWithTag("task-badge").assertDoesNotExist()
    }

    @Test fun followingOnlyDisplaysOneCopyOfCoStarredReleasesAndHidesDecisions() {
        val a = Actor("one", "演员甲", Source.JAVDB)
        val b = Actor("two", "演员乙", Source.JAVDB)
        val item = Work("shared", Source.JAVDB, "ABC-303", "合演样本")
        val rows = listOf(FollowWork(item, a), FollowWork(item.copy(id = "other"), b),
            FollowWork(item.copy(id = "later", number = "ABC-304", title = "暂缓样本"), b, FollowDisposition.SNOOZED))
        var managed = false
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                val model = testDiscover(false, false, load = { CatalogPage() }, following = rows)
                val state by model.state.collectAsStateWithLifecycle()
                DiscoverScreen(state, model::onEvent, PaddingValues(0.dp), emptySet(), manageActors = { managed = true },
                    open = {}, more = {}, showActor = {}, login = {})
            }
        }
        compose.onNodeWithText("关注").performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText(item.title).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText(item.title).assertCountEquals(1)
        compose.onNodeWithText("暂缓样本").assertDoesNotExist()
        compose.onNodeWithText("管理关注演员").performClick()
        compose.runOnIdle { assertTrue(managed) }
    }

    @Test fun quickActionsToggleAllThreeFlagsAndCreateAListWithoutOpeningTheDetail() {
        val item = Work("quick", Source.JAVDB, "ABC-305", "快捷标记样本")
        val showing = mutableStateOf(false)
        val joining = mutableStateOf(false)
        val edits = mutableListOf<WorkEdit>()
        var created: Pair<List<Work>, String>? = null
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    WorkCard(item, false, false, { error("不应进入详情") }, { showing.value = true })
                    if (showing.value) QuickSheet(item, { showing.value = false }, {},
                        edit = { edits += it; showing.value = false },
                        options = { showing.value = false; joining.value = true }, select = {}, resource = {})
                    if (joining.value) WorkEditSheet(
                        EditSheet.Membership(listOf(item)), emptyMap(), { joining.value = false },
                        create = { works, label -> created = works to label; joining.value = false }, submit = { _, _ -> })
                }, overlay = {})
            }
        }
        for (status in listOf(Status.FAVORITE, Status.WATCHED, Status.DOWNLOADED)) {
            compose.onNodeWithContentDescription("快捷标记").performClick()
            compose.onNodeWithText(status.label).performClick()
            compose.runOnIdle { assertEquals(WorkEdit.Flag(status, true), edits.last()) }
        }
        compose.onNodeWithContentDescription("快捷标记").performClick()
        compose.onNodeWithText("加入清单").performScrollTo().performClick()
        compose.onNodeWithText("新建并加入").assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("  周末  ")
        compose.onNodeWithText("新建并加入").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf(item) to "周末", created) }
    }

    @Test fun slowOrFailedDetailKeepsDependentActionsUnavailableUntilTheLoadedWorkArrives() {
        val seed = Work("detail", Source.JAVDB, "ABC-142", "慢详情样本")
        val ready = seed.copy(stills = listOf(Stills("https://c0.jdbstatic.com/fixtures/still.jpg")))
        val work = mutableStateOf(seed)
        val loading = mutableStateOf(true)
        val issue = mutableStateOf<String?>(null)
        var retries = 0
        var opened: Work? = null
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                DetailPage(work.value, loading.value, issue.value, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                    selected = emptySet(), more = {}, action = { opened = work.value }, open = {}, showActor = {},
                    retryDetail = { retries++; issue.value = null; loading.value = true })
            }
        }
        compose.onNodeWithTag("detail-preview").assertIsNotEnabled()
        compose.runOnIdle { loading.value = false; issue.value = "详情读取失败" }
        compose.onNodeWithTag("detail-preview").assertIsNotEnabled()
        compose.onNodeWithTag("work-detail").performScrollToNode(hasText("重试详情"))
        compose.onNodeWithText("重试详情").performClick()
        compose.onNodeWithTag("work-detail").performScrollToIndex(0)
        compose.onNodeWithTag("detail-preview").assertIsNotEnabled()
        compose.runOnIdle {
            assertEquals(1, retries)
            assertNull(opened)
            work.value = ready
            loading.value = false
        }
        compose.onNodeWithTag("detail-preview").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(ready, opened) }
    }

    @Test fun cardsKeepOnlyThreeCoverMarksAndSeparateSelectionFromQuickActions() {
        val person = Actor("actor", "海边", Source.JAVDB)
        val work = Work("sample", Source.JAVDB, "ABC-205", "卡片样本", subtitle = true,
            releaseDate = "2026-10-05", publicRating = 4.25, actorNames = listOf(person.name), personalRating = 4,
            flags = Status.entries.fold(0) { bits, status -> bits or status.bit })
        var quick = 0
        var selected: Work? = null
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                CompositionLocalProvider(LocalFollowedActors provides FollowedActors(listOf(person)),
                    LocalWorkSelection provides { selected = it }) {
                    WorkCard(work, compact = false, selected = true, open = {}, more = { quick++ }, modifier = Modifier.width(164.dp))
                }
            }
        }
        for (label in listOf("已选中", "字幕", "已看", "已下载")) {
            compose.onNodeWithContentDescription(label, useUnmergedTree = true).assertExists()
        }
        for (label in listOf("已关注演员", "个人评分", "收藏", "屏蔽")) {
            compose.onNodeWithContentDescription(label, useUnmergedTree = true).assertDoesNotExist()
        }
        compose.onNodeWithText("2026-10-05  ·  ★ 4.25", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("快捷标记").performClick()
        compose.onNodeWithText(work.title).performTouchInput { longClick() }
        compose.runOnIdle { assertEquals(work, selected); assertEquals(1, quick) }
    }

    @Test fun detailPreviewsDatedCommentsAndMagnetsAndOpensTheTappedGalleryPage() {
        val work = Work("inline-detail", Source.JAVDB, "ABC-846", "作品详情样本",
            stills = (1..2).map { Stills("https://c0.jdbstatic.com/fixtures/gallery-$it.jpg") },
            magnets = (1..5).map { Magnet("magnet:?xt=urn:btih:" + it.toString().repeat(40), "磁力样本 $it", "1.2 GB | 1080P", subtitle = it == 1) },
            comments = (1..4).map { Comment("评论者 $it", "第 $it 条评论", "2026-11-0$it") })
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                        selected = emptySet(), more = {}, action = {}, open = {}, showActor = {})
                }, overlay = {})
            }
        }
        val detail = compose.onNodeWithTag("work-detail")
        detail.performScrollToNode(hasContentDescription("查看剧照 2"))
        val beforeGallery = compose.onNodeWithTag("detail-still-1").getUnclippedBoundsInRoot()
        compose.onNodeWithContentDescription("查看剧照 2").performClick()
        compose.onNodeWithText("2 / 2").assertIsDisplayed()
        compose.onNodeWithTag("gallery-viewer").performTouchInput {
            swipe(Offset(center.x, height * .30f), Offset(center.x, height * .72f), durationMillis = 340)
        }
        compose.onNodeWithText("2 / 2").assertDoesNotExist()
        assertEquals(beforeGallery, compose.onNodeWithTag("detail-still-1").getUnclippedBoundsInRoot())

        detail.performScrollToNode(hasText("更多资源 ›"))
        compose.onNodeWithText("磁力样本 5").assertDoesNotExist()
        compose.onNodeWithText("更多资源 ›").performClick()
        compose.onNodeWithText("磁力样本 5").performScrollTo().assertIsDisplayed()
        // A full-height results sheet can cover the entire backdrop below the status bar.
        compose.onNodeWithTag("jhs-sheet").performSemanticsAction(SemanticsActions.Dismiss)
        compose.onNodeWithTag("jhs-sheet").assertDoesNotExist()

        detail.performScrollToNode(hasText("2026-11-03"))
        compose.onNodeWithText("2026-11-03").assertIsDisplayed()
        detail.performScrollToNode(hasText("第 4 条评论"))
        compose.onNodeWithText("第 4 条评论").assertIsDisplayed()
    }

    @Test fun stillRowsSwitchFromThreeToTwoToOneAndRemainReachableFromTheAnchors() {
        val work = Work("grid", Source.JAVDB, "ABC-201", "剧照排布样本",
            fields = listOf("系列" to "测试系列"),
            stills = (1..25).map { Stills("https://c0.jdbstatic.com/fixtures/gallery-$it.jpg") })
        val columns = mutableStateOf(3)
        var changed: Status? = null
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = { changed = it }, rate = {},
                        selected = emptySet(), more = {}, action = {}, open = {}, showActor = {},
                        columns = columns.value, changeColumns = { columns.value = it })
                }, overlay = {})
            }
        }
        val detail = compose.onNodeWithTag("work-detail")
        detail.performScrollToNode(hasTestTag("detail-info"))
        compose.onNodeWithText("测试系列").assertDoesNotExist()
        compose.onNodeWithTag("detail-info").performClick()
        compose.onNodeWithText("测试系列").assertExists()
        compose.onNodeWithTag("detail-info").performClick()
        detail.performScrollToNode(hasTestTag("detail-summary"))
        fun still(index: Int) = compose.onNodeWithTag("detail-still-$index").getUnclippedBoundsInRoot()
        for (count in 3 downTo 1) {
            if (count < 3) {
                compose.onNodeWithTag("detail-layout").performClick()
                compose.onNodeWithTag("detail-columns-$count").performClick()
            }
            compose.onNodeWithTag("detail-anchor-0").performClick()
            compose.waitForIdle()
            val first = still(0)
            for (column in 1 until count) assertEquals(first.top, still(column).top)
            assertTrue(first.top < still(count).top)
            assertTrue(first.left == still(count).left)
            compose.runOnIdle { assertEquals(count, columns.value) }
        }
        detail.performScrollToNode(hasContentDescription("查看剧照 25"))
        compose.onNodeWithTag("detail-anchors").assertIsDisplayed()
        compose.onNodeWithTag("detail-favorite").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(Status.FAVORITE, changed) }
        compose.onNodeWithTag("detail-download").assertIsDisplayed()
        compose.onNodeWithTag("detail-more").performClick()
        compose.onNodeWithText("个人评分与备注").assertExists()
        compose.onNodeWithText("加入清单").assertExists()
        compose.onNodeWithText("屏蔽").assertExists()
    }

    @Test fun longDetailTitleStartsAtTwoLinesAndExpandsOnTap() {
        val title = "这是用于验证换行和状态栏间距的长标题".repeat(7)
        val work = Work("long", Source.JAVDB, "ABC-209", title)
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                Box(Modifier.width(295.dp).fillMaxHeight()) {
                    DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                        selected = emptySet(), more = {}, action = {}, open = {}, showActor = {})
                }
            }
        }
        val titleNode = compose.onNodeWithText(title)
        val layout = mutableListOf<TextLayoutResult>()
        titleNode.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        assertEquals(2, layout.single().lineCount)
        assertTrue(layout.single().hasVisualOverflow)
        titleNode.performClick()
        layout.clear()
        titleNode.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        val text = layout.single()
        assertTrue(text.lineCount > 3)
        assertTrue(!text.hasVisualOverflow)
        assertTrue(titleNode.getUnclippedBoundsInRoot().top > 56.dp)
    }

    @Test fun followGridCombinesFiltersAndAdvancesQueueAfterOneWrite() {
        val a = Actor("one", "演员甲", Source.JAVDB, classification = "类别甲", heightCm = 153, cup = "A")
        val b = Actor("two", "演员乙", Source.JAVDB, classification = "类别乙", heightCm = 170, cup = "B")
        val first = Work("first", Source.JAVDB, "ABC-206", "追新样本一")
        val second = Work("second", Source.JAVDB, "ABC-207", "追新样本二")
        val ignored = Work("ignored", Source.JAVDB, "ABC-208", "已忽略样本")
        val updates = mutableStateOf(listOf(FollowWork(first, a), FollowWork(second, a), FollowWork(ignored, b, FollowDisposition.IGNORED)))
        val edits = mutableListOf<Pair<String, FollowAction>>()
        val filters = mutableStateOf(FollowFilters())
        val queue = mutableStateOf<FollowQueueState?>(null)
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                    GlassRoot(Modifier.width(350.dp).fillMaxHeight(), surface = {
                        val catalog = FollowCatalog(FollowRows(listOf(a, b), updates.value), filters.value)
                        val frame = FollowUiState(catalog, queue = queue.value)
                        FollowScreen(frame, { event ->
                            when (event) {
                                is FollowUiEvent.Filters -> filters.value = event.value
                                FollowUiEvent.OpenQueue -> queue.value = FollowQueueState(catalog.pending)
                                FollowUiEvent.CloseQueue -> queue.value = null
                                is FollowUiEvent.Process -> {
                                    val active = requireNotNull(queue.value)
                                    val work = active.works[active.index]
                                    edits += work.id to event.action
                                    updates.value = updates.value.filterNot { it.work == work }
                                    queue.value = active.copy(index = active.index + 1)
                                }
                                else -> Unit
                            }
                        }, PaddingValues(0.dp), emptySet(), open = {}, more = {}, showActor = {})
                    }, overlay = {})
                }
            }
        }
        val firstBounds = compose.onNodeWithText(first.title).getUnclippedBoundsInRoot()
        val secondBounds = compose.onNodeWithText(second.title).getUnclippedBoundsInRoot()
        val resultsBounds = compose.onNodeWithTag("follow-results").getUnclippedBoundsInRoot()
        if (resultsBounds.right - resultsBounds.left >= 323.dp) {
            assertEquals(firstBounds.top, secondBounds.top)
            assertTrue(firstBounds.left < secondBounds.left)
        } else assertTrue(firstBounds.top < secondBounds.top)
        compose.onNodeWithContentDescription("筛选").assertIsDisplayed().performClick()
        for (label in listOf("154 cm 以下", "A", "B", "类别甲", "完成")) {
            compose.onNode(hasText(label) and hasClickAction()).performScrollTo().performClick()
        }
        compose.onNodeWithText(ignored.title).assertDoesNotExist()
        compose.onNodeWithText("连续处理").assertIsDisplayed().performClick()
        compose.onNodeWithText("剩余 2 部").assertExists()
        compose.onNodeWithText("暂缓 1 天").performScrollTo().performClick()
        compose.onNodeWithText("剩余 1 部").assertExists()
        compose.onNodeWithText(second.title).assertExists()
        compose.runOnIdle { assertEquals(listOf(first.id to FollowAction.SNOOZE_ONE), edits) }
    }

    private fun discoveryToolbarHeight(): Dp {
        val bounds = compose.onNodeWithTag("discover-toolbar").getUnclippedBoundsInRoot()
        return bounds.bottom - bounds.top
    }

    private fun expandDiscoveryToolbar(expandedHeight: Dp) {
        if (discoveryToolbarHeight() < expandedHeight) {
            compose.onNodeWithTag("discover-results").performTouchInput {
                val start = Offset(center.x, height * .32f)
                swipe(start, start + Offset(0f, (expandedHeight + 14.dp).toPx()), durationMillis = 400)
            }
        }
        assertEquals(expandedHeight, discoveryToolbarHeight())
    }

    @Composable
    private fun testDiscover(
        compact: Boolean, autoPage: Boolean, versions: MutableStateFlow<Map<String, Int>> = MutableStateFlow(emptyMap()),
        load: suspend (CatalogQuery) -> CatalogPage,
        project: (List<Work>) -> Flow<List<Work>> = { flowOf(it) },
        following: List<FollowWork> = emptyList(),
    ): DiscoverViewModel {
        return viewModel(factory = viewModelFactory {
            initializer {
                val application = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as JhsApplication
                val graph = application.graph
                val fixture = object : CatalogRepository by graph.catalog {
                    override val sessionVersions = versions
                    override suspend fun list(query: CatalogQuery, advanced: Boolean) = load(query)
                    override fun observeCards(works: List<Work>, hideBlocked: Boolean) = project(works)
                }
                val preferences = object : PreferencesRepository by graph.preferences {
                    override val values = flowOf(Preferences(compact = compact, autoPage = autoPage))
                }
                val follow = object : FollowRepository by graph.follow {
                    override val updates = flowOf(following)
                }
                DiscoverViewModel(SavedStateHandle(), fixture, graph.library, follow, preferences, {})
            }
        })
    }
}
