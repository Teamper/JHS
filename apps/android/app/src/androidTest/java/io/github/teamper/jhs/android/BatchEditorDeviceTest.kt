package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.GlassRoot
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.detail.BatchPage
import io.github.teamper.jhs.detail.EditSheet
import io.github.teamper.jhs.detail.WorkEditSheet
import io.github.teamper.jhs.model.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BatchEditorDeviceTest {
    @get:Rule val compose = createComposeRule()

    @Test fun explicitFlagAndCollectionDirectionsConfirmTheSameFrozenTargets() {
        val batch = WorkBatch.Local(LibraryQuery(collection = "weekend"), (3..120).map { "ABC-$it" })
        val page = mutableStateOf(BatchPage.STATUS)
        val changes = mutableListOf<BatchChange>()
        compose.setContent {
            JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                GlassRoot(Modifier.fillMaxSize(), surface = {
                    WorkEditSheet(EditSheet.Batch(page.value, batch, 2), mapOf("weekend" to "周末"), {},
                        create = { _, _ -> error("single-work path") },
                        commit = { targets, change ->
                            assertSame(batch, targets)
                            changes += change
                            page.value = BatchPage.COLLECTION
                        },
                        submit = { _, _ -> error("single-work path") })
                }, overlay = {})
            }
        }
        compose.onNodeWithContentDescription("设为「已看」").performScrollTo().performClick()
        compose.onNodeWithText("已选 118 项，排除 2 项").assertExists()
        compose.onNodeWithText("取消").performScrollTo().performClick()
        compose.onNodeWithContentDescription("取消「已看」").performScrollTo().performClick()
        compose.runOnIdle { assertTrue(changes.isEmpty()) }
        compose.onNodeWithText("确认").performScrollTo().performClick()
        compose.onNodeWithContentDescription("加入「周末」").performScrollTo().performClick()
        compose.onNodeWithText("取消").performScrollTo().performClick()
        compose.onNodeWithContentDescription("移出「周末」").performScrollTo().performClick()
        compose.onNodeWithText("已选 118 项，排除 2 项").assertExists()
        compose.onNodeWithText("确认").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(listOf(BatchChange.Edit(WorkEdit.Flag(Status.WATCHED, false)),
                BatchChange.Edit(WorkEdit.Membership("weekend", false))), changes)
        }
    }
}
