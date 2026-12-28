package io.github.teamper.jhs.android

import android.net.Uri
import android.graphics.Bitmap
import io.github.teamper.jhs.detail.SheetImage
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.detail.VideoViewer
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.ThemeMode
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import okhttp3.OkHttpClient
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class MediaViewerDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun sheetRegionsDecodeIndependentlyIncludingTheLastPartialRow() = runBlocking {
        val file = File.createTempFile("jhs-test-sheet-", ".png", compose.activity.cacheDir)
        try {
            val bitmap = Bitmap.createBitmap(1024, 8200, Bitmap.Config.RGB_565)
            file.outputStream().use { assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            bitmap.recycle()
            val sheet = SheetImage(file, 1024, 8200)
            val first = sheet.decode(sheet.rows.first(), 512)
            val last = sheet.decode(sheet.rows.last(), 512)
            assertEquals(512, first.width)
            assertEquals(512, first.height)
            assertEquals(4, last.height)
            first.recycle()
            last.recycle()
        } finally { file.delete() }
    }

    @Test fun playbackPausesWhenTheActivityStopsAndTapControlsRemainIndependent() {
        val fixture = File.createTempFile("jhs-player-", ".wav", compose.activity.cacheDir)
        val sampleRate = 8_000
        val bytes = sampleRate * 2 * 15
        fixture.writeBytes(ByteBuffer.allocate(44 + bytes).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray())
            putInt(36 + bytes)
            put("WAVEfmt ".toByteArray())
            putInt(16)
            putShort(1)
            putShort(1)
            putInt(sampleRate)
            putInt(sampleRate * 2)
            putShort(2)
            putShort(16)
            put("data".toByteArray())
            putInt(bytes)
        }.array())
        try {
            val client = OkHttpClient()
            compose.setContent {
                JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                    VideoViewer(Uri.fromFile(fixture).toString(), client, null, dismiss = {})
                }
            }
            compose.waitUntilAtLeastOneExists(hasText("暂停"), 10_000)
            val viewer = compose.onNodeWithTag("video-gesture-area")
            viewer.performTouchInput { click(Offset(width * .24f, height * .30f)) }
            compose.onNodeWithText("横屏").assertDoesNotExist()
            viewer.performTouchInput { click(Offset(width * .24f, height * .30f)) }
            compose.onNodeWithText("横屏").assertExists()

            compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
            compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            compose.waitUntilAtLeastOneExists(hasText("播放"), 8_000)
            compose.onNodeWithText("暂停").assertDoesNotExist()
        } finally {
            fixture.delete()
        }
    }
}
