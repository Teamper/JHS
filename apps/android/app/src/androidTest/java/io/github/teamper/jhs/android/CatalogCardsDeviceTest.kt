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
import io.github.teamper.jhs.detail.DetailPage
import io.github.teamper.jhs.discover.DiscoverScreen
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

    @Test fun relatedCardLongPressTargetsTheCardWithoutOpeningAnotherDetail() {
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
        compose.onNodeWithText(related.title).performTouchInput { longClick() }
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
                        DiscoverScreen(frame, model::onEvent, PaddingValues(0.dp), emptySet(), search = {},
                            open = { route.value = it }, more = {}, showActor = {}, login = {})
                    }
                    route.value?.let { opened ->
                        PageOverlay(foreground = true) {
                            DetailPage(opened, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {},
                                selected = emptySet(), more = {}, action = {}, open = {}, showActor = {})
                        }
                    }
                }, overlay = {
                    if (route.value != null) FloatingPill("返回", { route.value = null }, icon = Glyph.BACK)
                })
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
        compose.waitUntil(6_000) { compose.onAllNodesWithText(second.title).fetchSemanticsNodes().isNotEmpty() }
        val card = compose.onNode(hasText(second.title) and hasClickAction())
        val expected = card.getUnclippedBoundsInRoot()
        card.performClick()
        grid.assertDoesNotExist()
        compose.onNodeWithText("返回").performClick()
        assertEquals(expected, card.getUnclippedBoundsInRoot())
        compose.runOnIdle {
            assertEquals(listOf(1, 2, 2), pages)
            assertEquals(firstPage + second, visible)
        }
        expandDiscoveryToolbar(toolbarHeight)
        val beforeFilters = card.getUnclippedBoundsInRoot()
        compose.onNodeWithContentDescription("来源筛选").assertIsDisplayed().performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText("标签样本").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("标签样本").assertExists()
        compose.onNodeWithText("完成").performScrollTo().performClick()
        assertEquals(beforeFilters, card.getUnclippedBoundsInRoot())
        compose.runOnIdle { favorite.value = true }
        compose.onNodeWithContentDescription("来源筛选").performClick()
        compose.onNode(hasText("仅收藏") and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(second.title).assertDoesNotExist()
        compose.runOnIdle {
            sessions.value = mapOf("javbus" to 1, "javdb" to 2)
        }
        compose.waitForIdle()
        compose.runOnIdle { assertEquals(listOf(1, 2, 2), pages) }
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
                        pages.add(query.page)
                        if (query.page == 1) CatalogPage(listOf(first, second) + fillers, nextPage = 2)
                        else CatalogPage(listOf(later))
                    })
                    val frame by model.state.collectAsStateWithLifecycle()
                    SideEffect { visible = frame.works }
                    DiscoverScreen(frame, model::onEvent, PaddingValues(0.dp), emptySet(), search = {},
                        open = {}, more = {}, showActor = {}, login = {})
                }, overlay = {})
            }
        }
        compose.waitUntil(6_000) { compose.onAllNodesWithText(first.title).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("JavBus").assertDoesNotExist()
        val toolbarHeight = discoveryToolbarHeight()
        fun select(label: String, option: String) {
            expandDiscoveryToolbar(toolbarHeight)
            compose.onNodeWithContentDescription("排序 · $label").assertIsDisplayed().performClick()
            compose.onNodeWithText(option).performClick()
        }
        select("默认", "评价人数")
        compose.runOnIdle { assertEquals(listOf(second, first), visible.take(2)) }
        val grid = compose.onNodeWithTag("discover-results")
        grid.performScrollToNode(hasText("加载下一页"))
        compose.runOnIdle { assertEquals(listOf(1), pages) }
        compose.onNodeWithText("加载下一页").performClick()
        compose.waitUntil(6_000) { visible.size == 28 }
        compose.runOnIdle { assertEquals(listOf(second, later, first), visible.take(3)) }
        select("评价人数", "时间")
        compose.runOnIdle { assertEquals(listOf(later, first, second), visible.take(3)) }
        select("时间", "默认")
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

    @Test fun capsuleCancelsWithoutSelectingAndCommitsEachGestureOnce() {
        val selected = mutableStateOf(DockTab.DISCOVER)
        val selections = mutableListOf<DockTab>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                Box(Modifier.fillMaxSize().navigationBarsPadding(), contentAlignment = Alignment.BottomCenter) {
                    LiquidCapsuleBar(selected.value, {
                        selections.add(it)
                        selected.value = it
                    }, Modifier.testTag("gesture-dock"))
                }
            }
        }
        val dock = compose.onNodeWithTag("gesture-dock")
        dock.performTouchInput {
            down(Offset(width * .125f, center.y))
            moveTo(Offset(width * .39f, center.y))
            cancel()
        }
        compose.onNodeWithText("发现").assertIsSelected()
        compose.runOnIdle { assertTrue(selections.isEmpty()) }
        dock.performTouchInput {
            swipe(Offset(width * .125f, center.y), Offset(width * .41f, center.y), durationMillis = 720)
        }
        compose.runOnIdle { assertEquals(listOf(DockTab.FOLLOW), selections) }
        compose.onNodeWithText("追新").assertIsSelected()
        compose.onNodeWithText("片库").performClick()
        compose.onNodeWithText("片库").assertIsSelected()
        compose.runOnIdle { assertEquals(listOf(DockTab.FOLLOW, DockTab.LIBRARY), selections) }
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
        compose.onNodeWithText("剧照").assertIsNotEnabled()
        compose.runOnIdle { loading.value = false; issue.value = "详情读取失败" }
        compose.onNodeWithText("剧照").assertIsNotEnabled()
        compose.onNodeWithText("重试详情").performClick()
        compose.onNodeWithText("剧照").assertIsNotEnabled()
        compose.runOnIdle {
            assertEquals(1, retries)
            assertNull(opened)
            work.value = ready
            loading.value = false
        }
        compose.onNodeWithText("剧照").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(ready, opened) }
    }

    @Test fun cardsExposeAllStatusBadgesAndFollowedActorTogether() {
        val person = Actor("actor", "海边", Source.JAVDB)
        val work = Work("sample", Source.JAVDB, "ABC-205", "卡片样本", subtitle = true,
            releaseDate = "2026-10-05", actorNames = listOf(person.name), personalRating = 4,
            flags = Status.entries.fold(0) { bits, status -> bits or status.bit })
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                CompositionLocalProvider(LocalFollowedActors provides FollowedActors(listOf(person))) {
                    WorkCard(work, compact = false, selected = true, open = {}, more = {}, modifier = Modifier.width(164.dp))
                }
            }
        }
        for (label in Status.entries.map(Status::label) + listOf("已选中", "字幕", "个人评分", "已关注演员")) {
            compose.onNodeWithContentDescription(label, useUnmergedTree = true).assertExists()
        }
        compose.onNodeWithText("2026-10-05", useUnmergedTree = true).assertExists()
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
        compose.onNodeWithContentDescription("查看剧照 2").performClick()
        compose.onNodeWithText("2 / 2").assertIsDisplayed()
        compose.onNodeWithTag("gallery-viewer").performTouchInput {
            swipe(Offset(center.x, height * .30f), Offset(center.x, height * .72f), durationMillis = 340)
        }
        compose.onNodeWithText("2 / 2").assertDoesNotExist()

        detail.performScrollToNode(hasText("查看全部 5 条"))
        compose.onNodeWithText("磁力样本 5").assertDoesNotExist()
        compose.onNodeWithText("查看全部 5 条").performClick()
        compose.onNodeWithText("磁力样本 5").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("关闭底部面板").performTouchInput {
            click(Offset(center.x, height * .10f))
        }
        compose.onNodeWithTag("jhs-sheet").assertDoesNotExist()

        detail.performScrollToNode(hasText("2026-11-03"))
        compose.onNodeWithText("2026-11-03").assertIsDisplayed()
        compose.onNodeWithText("第 4 条评论").assertDoesNotExist()
        detail.performScrollToNode(hasText("查看全部评论"))
        compose.onNodeWithText("查看全部评论").performClick()
        compose.onNodeWithText("第 4 条评论").performScrollTo().assertIsDisplayed()
    }

    @Test fun longDetailTitleKeepsAllLinesInTheHeader() {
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
                DiscoverViewModel(SavedStateHandle(), fixture, graph.library, preferences, {})
            }
        })
    }
}
