package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.design.WorkWall
import io.github.teamper.jhs.model.*
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WorkWallLoadingDeviceTest {
    @get:Rule val compose = createComposeRule(effectContext = object : MotionDurationScale {
        override val scaleFactor = 0f
    })

    @Test fun wallKeepsTheScrolledRowWhenResultsArrive() = verifyHandoff(compact = false)
    @Test fun compactListKeepsTheScrolledRowWhenResultsArrive() = verifyHandoff(compact = true)

    @Test fun missingMetadataKeepsGridHeightAndQuickActionsUseOriginalRows() {
        val empty = Work("one", Source.JAVDB, "ZOZO-193", "ZOZO-193")
        val original = Work("two", Source.JAVDB, "ZEX-363", "")
        val display = original.copy(id = "resolved", title = "有完整标题和发行日期的作品", releaseDate = "2026-01-01")
        lateinit var grid: LazyGridState
        var quick: Work? = null
        compose.setContent {
            grid = rememberLazyGridState()
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.AUTO) {
                WorkWall(listOf(empty, original), false, emptySet(), PaddingValues(0.dp),
                    Modifier.width(340.dp), state = grid, cardOverrides = mapOf(original to display),
                    open = {}, more = { quick = it })
            }
        }
        compose.onAllNodesWithText("ZOZO-193", useUnmergedTree = true).assertCountEquals(1)
        compose.onNodeWithText(display.title).assertIsDisplayed()
        compose.onNodeWithTag("quick-" + original.key).performClick()
        compose.runOnIdle {
            assertEquals(original, quick)
            val (first, second) = grid.layoutInfo.visibleItemsInfo
            assertTrue(abs(first.size.height - second.size.height) <= with(compose.density) { 1.dp.roundToPx() })
        }
    }

    private fun verifyHandoff(compact: Boolean) {
        val works = List(12) { Work("w-$it", Source.JAVDB, "ABC-$it", "Item $it", releaseDate = "2026-01-01") }
        var loading by mutableStateOf(true)
        lateinit var grid: LazyGridState
        var opened: Work? = null
        compose.setContent {
            grid = rememberLazyGridState(2, 9)
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1f)) {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    Box(Modifier.fillMaxSize()) {
                        WorkWall(if (loading) emptyList() else works, compact, emptySet(), PaddingValues(0.dp),
                            Modifier.width(340.dp).height(if (compact) 150.dp else 245.dp),
                            open = { opened = it }, more = {}, state = grid, loading = loading)
                    }
                }
            }
        }
        val progress = SemanticsMatcher.expectValue(SemanticsProperties.ProgressBarRangeInfo, ProgressBarRangeInfo.Indeterminate)
        compose.onAllNodes(progress).onFirst().assertHasNoClickAction()
        val before = compose.runOnIdle { grid.layoutInfo.visibleItemsInfo.first() }
        assertEquals("skeleton-2", before.key)
        compose.runOnIdle { loading = false }
        compose.onAllNodes(progress).assertCountEquals(0)
        val after = compose.runOnIdle { grid.layoutInfo.visibleItemsInfo.first() }
        assertEquals(works[2].key, after.key)
        assertEquals(before.offset, after.offset)
        assertEquals(before.size.width, after.size.width)
        assertTrue(abs(before.size.height - after.size.height) <= with(compose.density) { 2.dp.roundToPx() })
        compose.onNodeWithText(works[2].title).performClick()
        compose.runOnIdle { assertEquals(works[2], opened) }
    }
}
