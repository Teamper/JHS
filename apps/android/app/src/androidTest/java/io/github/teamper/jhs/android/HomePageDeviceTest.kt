package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.cloud.TaskCounts
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.library.LibraryScreen
import io.github.teamper.jhs.library.LibraryUiEvent
import io.github.teamper.jhs.library.LibraryUiState
import io.github.teamper.jhs.model.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HomePageDeviceTest {
    @get:Rule val compose = createComposeRule()

    private val works = (1..36).map { Work("wall-$it", Source.JAVDB, "ABC-" + (100 + it), "样本作品 $it") }
    private val frame = DiscoverUiState(feed = CatalogFeed(works = works))
    private val padding = PaddingValues(top = 24.dp, bottom = MainDockClearance)

    @Test fun firstPairStartsClearThenScrollsBehindBothRowsWithoutStealingTheSearchTap() {
        var opened = 0
        var searched = 0
        var refreshed = 0
        compose.setContent {
            val headers = remember { HomeHeaderHost() }
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.AUTO) {
                GlassRoot(Modifier.width(360.dp).fillMaxHeight(), surface = {
                    DiscoverScreen(frame, { if (it == DiscoverUiEvent.Refresh) refreshed++ }, padding, emptySet(),
                        {}, { opened++ }, {}, {}, {}, header = headers.slot("discover"))
                }, overlay = {
                    Box(Modifier.testTag("home-overlay")) {
                        headers.Overlay("discover") { MainHeader(TaskCounts(0, 0), { searched++ }, {}, {}) }
                    }
                })
            }
        }
        val grid = compose.onNodeWithTag("discover-results")
        val first = compose.onNode(hasText(works[0].title) and hasClickAction())
        val firstBounds = first.getUnclippedBoundsInRoot()
        val secondBounds = compose.onNodeWithText(works[1].title).getUnclippedBoundsInRoot()
        val top = compose.onNodeWithTag("main-header").getUnclippedBoundsInRoot()
        val track = compose.onNodeWithTag("discover-toolbar").getUnclippedBoundsInRoot()
        val search = compose.onNodeWithContentDescription("搜索")
        search.assertHasClickAction().assert(hasAnyAncestor(hasTestTag("home-overlay")))
        compose.onNodeWithText("最新").assertIsSelected().assert(hasAnyAncestor(hasTestTag("home-overlay")))
        compose.onNodeWithText("隐藏已看").assertDoesNotExist()
        compose.onNodeWithTag("filter-badge").assertDoesNotExist()
        val pill = search.getUnclippedBoundsInRoot()
        assertTrue(pill.right - pill.left > (top.right - top.left) / 2)
        assertTrue(top.top >= 24.dp && track.top > top.bottom && track.bottom - top.top in 100.dp..104.dp)
        assertTrue(grid.getUnclippedBoundsInRoot().top < top.top)
        assertTrue(firstBounds.top - track.bottom in 8.dp..12.dp)
        assertEquals(firstBounds.top, secondBounds.top)
        assertTrue(firstBounds.right < secondBounds.left)

        val scroll = with(compose.density) { (firstBounds.top - top.top + 2.dp).toPx() }
        grid.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, scroll) }
        val moved = first.getUnclippedBoundsInRoot()
        assertTrue(moved.top < top.top && moved.bottom > track.bottom)
        assertEquals(top, compose.onNodeWithTag("main-header").getUnclippedBoundsInRoot())
        assertEquals(track, compose.onNodeWithTag("discover-toolbar").getUnclippedBoundsInRoot())
        search.performTouchInput { click(Offset(24.dp.toPx(), center.y)) }
        compose.runOnIdle { assertEquals(1, searched); assertEquals(0, opened) }

        grid.performScrollToIndex(0)
        // A drag starting beside the search pill still reaches pull-to-refresh.
        grid.performTouchInput { swipe(Offset(4.dp.toPx(), 50.dp.toPx()), Offset(4.dp.toPx(), height - 1f), 500) }
        compose.runOnIdle { assertEquals(1, refreshed) }
    }

    @Test fun aNewFilterSummaryKeepsTheScrolledWorkAndCanBeClearedFromTheWall() {
        var state by mutableStateOf(frame)
        compose.setContent {
            val headers = remember { HomeHeaderHost() }
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.CLEAR) {
                GlassRoot(Modifier.width(360.dp).fillMaxHeight(), surface = {
                    DiscoverScreen(state, { event ->
                        when (event) {
                            is DiscoverUiEvent.FilterChanged -> state = state.copy(options = state.options.toggle(event.value))
                            DiscoverUiEvent.ResetFilters -> state = frame
                            else -> Unit
                        }
                    }, padding, emptySet(), {}, {}, {}, {}, {}, header = headers.slot("discover"))
                }, overlay = {
                    headers.Overlay("discover") { MainHeader(TaskCounts(0, 0), {}, {}, {}) }
                })
            }
        }
        val grid = compose.onNodeWithTag("discover-results")
        val first = compose.onNodeWithText(works.first().title)
        val top = first.getUnclippedBoundsInRoot()
        grid.performScrollToIndex(12)
        val anchor = compose.onNodeWithText(works[12].title)
        val position = anchor.getUnclippedBoundsInRoot()
        compose.onNodeWithContentDescription("筛选与排序").performClick()
        compose.onNodeWithText("隐藏已看").performScrollTo().performClick()
        compose.onNodeWithText("完成").performScrollTo().performClick()
        compose.onNodeWithTag("filter-badge").assertTextEquals("1")
        assertEquals(position, anchor.getUnclippedBoundsInRoot())
        grid.performScrollToIndex(0)
        compose.onNodeWithText("筛选 隐藏已看").assertIsDisplayed()
        compose.onNodeWithContentDescription("清空条件").performClick()
        compose.onNodeWithTag("filter-badge").assertDoesNotExist()
        assertEquals(top, first.getUnclippedBoundsInRoot())
    }

    @Test fun narrowRtlLibraryHasOneEditableSearchAndOnlyTheCurrentPagesControls() {
        var page by mutableStateOf("discover")
        var mode by mutableStateOf(GlassMode.BLUR)
        var libraryInstance by mutableIntStateOf(0)
        var text by mutableStateOf("")
        compose.setContent {
            val headers = remember { HomeHeaderHost() }
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl,
                LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.6f)) {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, mode) {
                    GlassRoot(Modifier.width(320.dp).fillMaxHeight(), surface = {
                        // Both destinations remain composed throughout a tab transition.
                        DiscoverScreen(frame, {}, padding, emptySet(), {}, {}, {}, {}, {}, header = headers.slot("discover"))
                        key(libraryInstance) {
                            LibraryScreen(LibraryUiState(query = LibraryQuery(text = text)), {
                                if (it is LibraryUiEvent.Search) text = it.value
                            }, padding, emptySet(), {}, {}, {}, {}, {}, {}, header = headers.slot("library"))
                        }
                    }, overlay = {
                        headers.Overlay(page) { field -> MainHeader(TaskCounts(2, 0), {}, {}, {}, field) }
                    })
                }
            }
        }
        compose.onNodeWithContentDescription("搜索").assertIsDisplayed().assertTextEquals("搜索作品")
        compose.onNodeWithTag("library-search").assertDoesNotExist()
        val settings = compose.onNodeWithContentDescription("设置").getUnclippedBoundsInRoot()
        val tasks = compose.onNodeWithContentDescription("下载任务").getUnclippedBoundsInRoot()
        assertTrue(settings.right < tasks.left)
        for (label in listOf("最新", "热门", "关注", "FC2")) compose.onNodeWithText(label).assertIsDisplayed()
        compose.runOnIdle { page = "library" }
        compose.onNodeWithContentDescription("搜索").assertDoesNotExist()
        compose.onNodeWithTag("discover-toolbar").assertDoesNotExist()
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(1)
        val field = compose.onNodeWithTag("library-search")
        compose.onNodeWithText("搜索片库", useUnmergedTree = true).assertIsDisplayed()
        field.performTextInput("北岸")
        for (next in listOf(GlassMode.SOLID, GlassMode.AUTO, GlassMode.CLEAR, GlassMode.BLUR)) {
            compose.runOnIdle { mode = next }
            field.assertIsFocused().assert(hasText("北岸"))
        }
        field.performTextInput("光")
        field.assertIsFocused().performImeAction()
        field.assertIsNotFocused()
        compose.runOnIdle { assertEquals("北岸光", text) }
        compose.onNodeWithContentDescription("清除搜索内容").performClick()
        field.assertIsFocused()
        compose.runOnIdle { assertEquals("", text); libraryInstance++ }
        field.assertIsDisplayed().assertIsNotFocused()
        field.performTouchInput { click() }
        field.assertIsFocused()
        compose.onNodeWithContentDescription("筛选").performClick()
        compose.onNodeWithText("片库筛选").assertExists()
        field.assertDoesNotExist()
        compose.onNodeWithText("完成").performScrollTo().performClick()
        field.assertIsDisplayed().assertIsNotFocused()
        compose.runOnIdle { page = "discover" }
        compose.onNodeWithTag("discover-toolbar").assertIsDisplayed()
        field.assertDoesNotExist()
    }
}
