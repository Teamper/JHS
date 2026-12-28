package io.github.teamper.jhs.android

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.cloud.TaskCounts
import io.github.teamper.jhs.data.ConnectionSettings
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.mine.MineScreen
import io.github.teamper.jhs.mine.MineUiState
import io.github.teamper.jhs.mine.PanelStatus
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import io.github.teamper.jhs.parsers.TranslationProfile
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DiscoveryTitleDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val sun = Work("sun", Source.JAVDB, "ABC-120", "晴れの日")
    private val rain = Work("rain", Source.JAVDB, "ABC-121", "雨の日")
    private val feed = CatalogFeed(works = listOf(sun, rain) + (1..40).map {
        Work("extra-$it", Source.JAVDB, "ABC-" + (200 + it), "星空 $it")
    })
    private val calls = mutableListOf<Pair<String, Boolean>>()
    private val connections = object : ConnectionSettings {
        override val translationVersion = MutableStateFlow(0)
        override suspend fun translate(title: String, version: Int, retry: Boolean): String {
            calls += title to retry
            if (title == rain.title && !retry) throw TranslationFailure(TranslationProblem.UNAVAILABLE)
            return when (title) {
                sun.title -> "晴天"
                rain.title -> "雨天"
                else -> title
            }
        }
        override suspend fun translationProfiles() = emptyList<TranslationProfile>()
        override suspend fun saveTranslation(profiles: List<TranslationProfile>) = error("unused")
        override suspend fun serverConfig(kind: String) = null
        override suspend fun saveServer(kind: String, url: String, key: String) = error("unused")
    }

    @Test fun compactWallChangesOriginalVisibilityWithoutRetranslatingOrRefreshing() {
        var saved by mutableStateOf(Preferences(compact = true, translate = false, showOriginalTitle = false))
        compose.setContent {
            val snackbar = remember { SnackbarHostState() }
            val titles = viewModel { CardTitlesViewModel(connections) }
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    val binder = cardTitles(titles, saved, true, snackbar) {}
                    CompositionLocalProvider(LocalCardTitles provides binder) {
                        DiscoverScreen(DiscoverUiState(feed = CatalogFeed(works = listOf(sun)), preferences = saved),
                            { error("unexpected catalog action") }, PaddingValues(0.dp), emptySet(), {}, {}, {}, {}, {})
                    }
                }, overlay = {})
            }
        }
        compose.onNodeWithText(sun.title).assertIsDisplayed()
        compose.runOnIdle { saved = saved.copy(translate = true) }
        compose.waitUntil(6_000) { compose.onAllNodesWithText("晴天").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(sun.title).assertDoesNotExist()
        compose.runOnIdle { saved = saved.copy(showOriginalTitle = true) }
        compose.onNodeWithText("晴天").assertIsDisplayed()
        compose.onNodeWithText(sun.title).assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf(sun.title to false), calls) }
    }

    @Test fun savingOverALaidOutWallTranslatesOnlyVisibleCardsAndRetriesOnlyFailures() {
        var refreshes = 0
        compose.setContent {
            val headers = remember { HomeHeaderHost() }
            val snackbar = remember { SnackbarHostState() }
            val titles = viewModel { CardTitlesViewModel(connections) }
            var saved by remember { mutableStateOf(Preferences()) }
            var draft by remember { mutableStateOf<Preferences?>(null) }
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.width(360.dp).height(560.dp), surface = {
                    val binder = cardTitles(titles, saved, draft == null, snackbar) { error("expected retry") }
                    CompositionLocalProvider(LocalCardTitles provides binder) {
                        Box(Modifier.suspendPageInput(draft != null)) {
                            DiscoverScreen(DiscoverUiState(feed = feed, preferences = saved),
                                { if (it == DiscoverUiEvent.Refresh) refreshes++ },
                                PaddingValues(top = 24.dp, bottom = MainDockClearance), emptySet(),
                                {}, {}, {}, {}, {}, header = headers.slot("discover"))
                        }
                    }
                }, overlay = {
                    val current = draft
                    if (current == null) {
                        headers.Overlay("discover") { MainHeader(TaskCounts(0, 0), {}, {}, { draft = saved }) }
                        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter)) { GlassSnackbar(it) }
                    } else Box(Modifier.fillMaxSize().background(jhsPalette.canvas)) {
                        MineScreen(MineUiState(preferences = current, dirty = current != saved), PanelStatus(),
                            { draft = it(current) }, {}, {}, PaddingValues(12.dp), {}, { saved = current; draft = null })
                    }
                })
            }
        }
        fun toggle() {
            compose.onNodeWithContentDescription("设置").performClick()
            compose.onNodeWithText("标题翻译").performScrollTo().performClick()
            compose.onNodeWithText("保存设置").performClick()
        }
        compose.onNodeWithText(sun.title).assertIsDisplayed()
        compose.runOnIdle { assertTrue(calls.isEmpty()) }
        toggle()
        compose.waitUntil(6_000) { compose.onAllNodesWithText("重试翻译").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("晴天").assertIsDisplayed()
        compose.onNodeWithText(sun.title).assertIsDisplayed()
        compose.onNodeWithText(rain.title).assertIsDisplayed()
        compose.onNodeWithText("重试翻译").performClick()
        compose.onNodeWithText("雨天").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(listOf(rain.title to true), calls.filter { it.second })
            assertEquals(1, calls.count { it.first == sun.title })
            assertFalse(calls.any { it.first == feed.works.last().title })
            assertEquals(0, refreshes)
        }
        toggle()
        compose.onNodeWithText("晴天").assertDoesNotExist()
        compose.onNodeWithText("雨天").assertDoesNotExist()
        compose.onNodeWithText(sun.title).assertIsDisplayed()
    }
}
