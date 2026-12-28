package io.github.teamper.jhs.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.*
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.teamper.jhs.data.SheetPolicy
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(ExperimentalTestApi::class)
class DetailReadingDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val sample = Work("reading", Source.JAVBUS, "ABC-123", "阅读位置样本",
        stills = List(60) { Stills("https://c0.jdbstatic.com/fixtures/reading-$it.jpg") })

    @Composable
    private fun Page(work: Work, feed: DetailFeed, columns: Int = 3, event: (DetailUiEvent) -> Unit = {}) {
        DetailPage(work, false, null, PaddingValues(0.dp), copy = {}, flag = {}, rate = {}, selected = emptySet(),
            more = {}, action = {}, open = {}, showActor = {}, feed = feed, columns = columns, event = event)
    }

    @Test fun compactNavigationKeepsControlsAndAccurateCountsAtDoubleFontSize() {
        val proximity = mutableListOf<Boolean>()
        val work = sample.copy(comments = List(10) { Comment("甲", "已显示评论$it", "", "shown-$it") })
        val feed = DetailFeed(hidden = listOf(Comment("乙", "过滤词", "", "hidden")))
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f)) {
                JhsTheme(ThemeMode.LIGHT, AccentMode.INDIGO, GlassMode.SOLID) {
                    Box(Modifier.width(320.dp).height(600.dp)) {
                        Page(work, feed) { if (it is DetailUiEvent.SheetViewport) proximity += it.nearby }
                    }
                }
            }
        }
        compose.onNodeWithTag("detail-hero").assertIsDisplayed()
        compose.onNodeWithTag("detail-compact-bar").assertDoesNotExist()
        compose.onNodeWithTag("work-detail").performScrollToIndex(5)
        compose.runOnIdle { assertFalse(true in proximity) }
        val bar = compose.onNodeWithTag("detail-compact-bar").assertIsDisplayed().getUnclippedBoundsInRoot()
        fun anchor(index: Int) = compose.onNodeWithTag("detail-anchor-$index").performScrollTo().assertIsDisplayed()
        for ((index, label) in listOf("剧照", "长图", "评论", "资源").withIndex()) {
            val bounds = anchor(index).assertTextEquals(label).getUnclippedBoundsInRoot()
            assertTrue(bounds.top >= bar.top && bounds.bottom <= bar.bottom)
            compose.onNodeWithTag("detail-back").assertIsDisplayed()
            compose.onNodeWithTag("detail-more").assertIsDisplayed()
        }
        anchor(0).performClick()
        compose.onNodeWithTag("detail-layout").assertIsDisplayed()
        assertTrue(compose.onNodeWithTag("detail-summary").getUnclippedBoundsInRoot().top >= bar.bottom)
        anchor(1).performClick()
        compose.runOnIdle { assertTrue(proximity.last()) }
        assertTrue(compose.onNodeWithTag("detail-long-image").getUnclippedBoundsInRoot().top >= bar.bottom)
        anchor(2).performClick()
        compose.onNodeWithText("评论 · 已显示 10 条").assertIsDisplayed()
        compose.onNodeWithText("查看已过滤评论（1）").performClick()
        compose.onNodeWithText("评论 · 已显示 11 条").assertIsDisplayed()
        compose.onNodeWithText("隐藏已过滤评论（1）").performClick()
        compose.onNodeWithText("评论 · 已显示 10 条").assertIsDisplayed()
        anchor(3).performClick()
        compose.onNodeWithTag("detail-resources").assertIsDisplayed()
    }

    @Test fun changingGalleryPagesKeepsVisibleRowsStillAndRevealsAnOffscreenRow() {
        compose.setContent {
            JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                Box(Modifier.width(320.dp).height(560.dp)) { Page(sample, DetailFeed()) }
            }
        }
        compose.onNodeWithTag("work-detail").performScrollToIndex(4)
        compose.onNodeWithTag("detail-anchor-0").performClick()
        val first = compose.onNodeWithTag("detail-still-0")
        val before = first.getUnclippedBoundsInRoot()
        first.performClick()
        compose.onNodeWithTag("gallery-viewer").performTouchInput { swipeLeft() }
        compose.onNodeWithText("2 / 60").assertIsDisplayed()
        compose.onNodeWithContentDescription("关闭").performClick()
        assertEquals(before, first.getUnclippedBoundsInRoot())
        first.performClick()
        repeat(24) { compose.onNodeWithContentDescription("下一张").performClick() }
        compose.onNodeWithText("25 / 60").assertIsDisplayed()
        compose.onNodeWithContentDescription("关闭").performClick()
        val row = compose.onNodeWithTag("detail-still-24").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(row.top >= compose.onNodeWithTag("detail-compact-bar").getUnclippedBoundsInRoot().bottom)
        assertTrue(row.bottom <= compose.onNodeWithTag("detail-actions").getUnclippedBoundsInRoot().top)
    }

    @Test fun bothSheetReadersFitTheTappedBandToWidthAndReturnToTheOriginalTile() {
        val bitmap = Bitmap.createBitmap(256, 3072, Bitmap.Config.RGB_565)
        bitmap.eraseColor(Color.BLUE)
        Canvas(bitmap).drawRect(0f, 8.6f * 256, 256f, 8.85f * 256, Paint().apply { color = Color.GREEN })
        val bytes = ByteArrayOutputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it); it.toByteArray() }
        bitmap.recycle()
        val http = JhsHttp(OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(bytes.toResponseBody("image/png".toMediaType())).build()
        }.build())
        val media = object : MediaRepository by MediaService(http) {
            override suspend fun sheets(source: SheetSource, number: String, refresh: Boolean) =
                listOf(SheetMatch("https://c0.jdbstatic.com/fixtures/reading.png".toHttpUrl(), MatchConfidence.CONFIRMED))
        }
        val loader = SheetLoader(compose.activity.cacheDir, media, http)
        val work = sample.copy(source = Source.JAVDB, stills = emptyList())
        val image = runBlocking { requireNotNull(loader.load("ABC-123", SheetSource.JAVSTORE, false)) }
        val feed = DetailFeed(sheet = SheetState(listOf(SheetSource.JAVSTORE), SheetSource.JAVSTORE, image = image))
        val quick = mutableStateOf(false)
        val policies = flowOf(SheetPolicy())
        try {
            compose.setContent {
                JhsTheme(ThemeMode.DARK, AccentMode.INDIGO, GlassMode.SOLID) {
                    Box(Modifier.width(320.dp).fillMaxHeight()) {
                        if (quick.value) QuickLongPreview(work, Preferences(), policies, loader, true, emptyList(), false,
                            remember { SnackbarHostState() }, {}, {}, {}, {})
                        else Page(work, feed)
                    }
                }
            }
            for (preview in listOf(false, true)) {
                compose.runOnIdle { quick.value = preview }
                val tag = if (preview) "quick-long-list" else "work-detail"
                compose.waitUntilAtLeastOneExists(hasTestTag(tag), 5_000)
                compose.onNodeWithTag(tag).performScrollToIndex(if (preview) 8 else 13)
                val tile = compose.onNodeWithTag("sheet-tile-2048")
                val before = tile.getUnclippedBoundsInRoot()
                tile.performTouchInput { click(Offset(center.x, height * .72f)) }
                val gallery = compose.onNodeWithTag("gallery-viewer")
                compose.waitUntil(8_000) {
                    val pixels = gallery.captureToImage().toPixelMap()
                    listOf(1, 5, 9).all { x -> pixels[pixels.width * x / 10, pixels.height / 2].green > .8f }
                }
                gallery.performTouchInput { swipe(Offset(center.x, height * .65f), Offset(center.x, height * .35f), 400) }
                gallery.assertIsDisplayed()
                compose.onNodeWithContentDescription("关闭").performClick()
                assertEquals(before, tile.getUnclippedBoundsInRoot())
            }
        } finally { image.release() }
    }
}
