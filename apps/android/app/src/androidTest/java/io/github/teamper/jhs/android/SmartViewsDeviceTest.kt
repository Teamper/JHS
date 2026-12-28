package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.DataStorePreferencesRepository
import io.github.teamper.jhs.data.LibraryShelfStore
import io.github.teamper.jhs.data.RoomLibraryRepository
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.design.GlassRoot
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.library.LibraryScreen
import io.github.teamper.jhs.library.LibraryViewModel
import io.github.teamper.jhs.model.*
import java.util.UUID
import kotlinx.coroutines.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class SmartViewsDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun savedFilterUsesLiveRoomMembershipAndNeverEntersPortableData() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = LibraryDatabase.inMemory(context)
        val store = LibraryStore(db)
        val library = RoomLibraryRepository(store, StateService(store))
        val job = SupervisorJob()
        val file = context.cacheDir.resolve("views-" + UUID.randomUUID() + ".preferences_pb")
        val prefs = PreferenceDataStoreFactory.create(scope = CoroutineScope(job + Dispatchers.IO)) { file }
        val model = compose.runOnUiThread {
            LibraryViewModel(SavedStateHandle(), library, DataStorePreferencesRepository(prefs), {}, LibraryShelfStore(prefs))
        }
        try {
            val sample = Work("fixture", Source.JAVDB, "ABC-301", "北岸样本")
            val before = runBlocking {
                library.edit(listOf(sample), WorkEdit.Flag(Status.DOWNLOADED, true))
                library.edit(listOf(sample), WorkEdit.Flag(Status.FAVORITE, true))
                library.edit(listOf(sample), WorkEdit.Rating(4))
                store.data()
            }
            compose.setContent {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    GlassRoot(surface = {
                        val state by model.state.collectAsStateWithLifecycle()
                        LibraryScreen(state, model::onEvent, PaddingValues(), emptySet(), {}, {}, {}, {}, {}, {})
                    }, overlay = {})
                }
            }
            compose.waitUntilAtLeastOneExists(hasText(sample.title), timeoutMillis = 8_000)
            compose.onNodeWithTag("library-shelves").performScrollToNode(hasText("下载未看"))
            compose.onNodeWithText("下载未看").performClick()
            compose.onNodeWithContentDescription("筛选").performClick()
            compose.onNode(hasText("收藏") and hasAnyAncestor(hasTestTag("library-include"))).performScrollTo().performClick()
            compose.onNode(hasText("已看") and hasAnyAncestor(hasTestTag("library-exclude"))).assertIsSelected()
            compose.onNodeWithText("有评分").performScrollTo().performClick()
            compose.onNodeWithText("存为常用视图").performScrollTo().performClick()
            compose.onNodeWithTag("library-view-name").performTextInput("周末")
            compose.onNodeWithTag("library-view-name").performImeAction()
            compose.onNodeWithText("保存视图").performScrollTo().performClick()
            compose.waitUntilAtLeastOneExists(hasText("周末") and isSelected(), timeoutMillis = 8_000)
            compose.onNodeWithTag("library-shelves").performScrollToNode(hasText("全部"))
            compose.onNodeWithText("全部").performClick()
            compose.onNodeWithText("周末").performClick()
            compose.waitUntil(8_000) { model.state.value.activeView != null && model.state.value.result.works.size == 1 }
            assertEquals(LibraryQuery(flags = 3, excludedFlags = 4, rated = true), model.state.value.query)
            assertEquals(before, runBlocking { store.data() })
            val undo = runBlocking { requireNotNull(library.edit(listOf(sample), WorkEdit.Flag(Status.WATCHED, true))) }
            compose.waitUntilAtLeastOneExists(hasText("没有匹配的作品"), timeoutMillis = 8_000)
            runBlocking { library.undo(undo) }
            compose.waitUntilAtLeastOneExists(hasText(sample.title), timeoutMillis = 8_000)
            compose.onNodeWithText("周末").assertIsSelected()
        } finally {
            compose.runOnUiThread { model.viewModelScope.cancel() }
            runBlocking { job.cancelAndJoin() }
            db.close()
            file.delete()
        }
    }
}
