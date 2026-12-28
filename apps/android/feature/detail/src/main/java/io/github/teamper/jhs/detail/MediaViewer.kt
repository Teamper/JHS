package io.github.teamper.jhs.detail

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.media.AudioManager
import android.net.Uri
import android.view.Window
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.crossfade
import coil3.size.Scale
import com.github.panpf.zoomimage.CoilZoomAsyncImage
import com.github.panpf.zoomimage.rememberCoilZoomState
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Stills
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import kotlin.math.abs
import kotlin.math.roundToInt

// A dark translucent backing keeps the viewer's white controls legible over both video and photos.
private fun Modifier.viewerChrome() = clip(CircleShape)
    .background(Brush.verticalGradient(listOf(Color(0xA3303135), Color(0xB81A1A1D))))
    .border(.75.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = .30f), Color.White.copy(alpha = .10f))), CircleShape)

@Composable
private fun ViewerButton(label: String, icon: Glyph? = null, iconOnly: Boolean = false, action: () -> Unit) {
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clip(CircleShape)
        .clickable(role = Role.Button, onClick = action), contentAlignment = Alignment.Center) {
        Row(Modifier.viewerChrome().heightIn(min = 38.dp).widthIn(min = 38.dp)
            .padding(horizontal = if (iconOnly) 0.dp else 13.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally)) {
            if (icon != null) JhsIcon(icon, Modifier.size(if (iconOnly) 19.dp else 16.dp), Color.White,
                description = label.takeIf { iconOnly })
            if (!iconOnly) Text(label, color = Color.White, fontSize = 13.sp, lineHeight = 18.sp,
                fontWeight = FontWeight.Medium, maxLines = 1)
        }
    }
}

@Composable
internal fun SheetViewer(image: SheetImage, fraction: Float, dismiss: () -> Unit) {
    key(image.file) {
        GalleryViewer(listOf(Stills(Uri.fromFile(image.file).toString())), dismiss, sheetFraction = fraction)
    }
}

@Composable
fun GalleryViewer(
    stills: List<Stills>, dismiss: () -> Unit, initialPage: Int = 0, cacheOnly: Boolean = false,
    onClosedAt: (Int) -> Unit = {}, sheetFraction: Float? = null,
) {
    if (stills.isEmpty()) return
    val pager = rememberPagerState(initialPage = initialPage.coerceIn(stills.indices)) { stills.size }
    val close by rememberUpdatedState {
        onClosedAt(pager.currentPage)
        dismiss()
    }
    Dialog(close, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        immersiveWindow()
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        var controls by rememberSaveable { mutableStateOf(true) }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(pager, modifier = Modifier.fillMaxSize().testTag("gallery-viewer"), key = { stills[it].url }) { page ->
                val zoom = rememberCoilZoomState()
                var offset by remember { mutableFloatStateOf(0f) }
                val url = stills[page].url
                var attempt by remember(url) { mutableIntStateOf(0) }
                var failed by remember(url, attempt) { mutableStateOf(false) }
                var loading by remember(url, attempt) { mutableStateOf(true) }
                val image = remember(context, url, cacheOnly, sheetFraction) {
                    ImageRequest.Builder(context).data(url).apply {
                        if (cacheOnly) networkCachePolicy(CachePolicy.DISABLED)
                        // ZoomImage reads detail from the file. Bound Coil's initial bitmap even for very tall sheets.
                        if (sheetFraction != null) size(1536, 4096).scale(Scale.FIT).crossfade(false)
                    }.build()
                }
                Box(Modifier.fillMaxSize().pointerInput(zoom, sheetFraction) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        if (zoom.zoomable.transform.scaleX > zoom.zoomable.minScale * 1.02f) return@awaitEachGesture
                        var travel = Offset.Zero
                        var vertical = false
                        var pressed = true
                        do {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            if (event.changes.count { it.pressed } > 1) {
                                offset = 0f
                                return@awaitEachGesture
                            }
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            pressed = change.pressed
                            travel += change.positionChange()
                            if (!vertical && travel.getDistance() >= viewConfiguration.touchSlop) {
                                if (abs(travel.x) >= abs(travel.y)) return@awaitEachGesture
                                // Let a width-fitted sheet pan normally. Pulling past either end still dismisses it.
                                if (sheetFraction != null && zoom.zoomable.canScroll(false, if (travel.y > 0) -1 else 1))
                                    return@awaitEachGesture
                                vertical = true
                            }
                            if (vertical) {
                                change.consume()
                                offset = travel.y
                            }
                        } while (pressed)
                        if (vertical && abs(offset) > 72.dp.toPx()) close()
                        offset = 0f
                    }
                }) {
                    key(attempt) {
                        var positioned by remember { mutableStateOf(sheetFraction == null) }
                        if (sheetFraction != null && !loading && !failed) {
                            val state = zoom.zoomable
                            val content = state.contentSize
                            val viewport = state.containerSize
                            // Subsampling can report the original size later and reset the initial transform.
                            LaunchedEffect(content, viewport, state.contentOriginSize, sheetFraction) {
                                if (content.width > 0 && content.height > 0 && viewport.width > 0 && viewport.height > 0) {
                                    state.locate(Offset(content.width / 2f, content.height * sheetFraction),
                                        targetScale = viewport.width.toFloat() / content.width, animated = false)
                                    positioned = true
                                }
                            }
                        }
                        CoilZoomAsyncImage(image, if (sheetFraction == null) "剧照 " + (page + 1) else "长图", Modifier.fillMaxSize()
                            .graphicsLayer {
                                translationY = offset
                                alpha = if (positioned) (1f - abs(offset) / size.height.coerceAtLeast(1f)).coerceIn(.35f, 1f) else 0f
                            },
                            zoomState = zoom, contentScale = if (sheetFraction == null) ContentScale.Fit else ContentScale.FillWidth,
                            onTap = { controls = !controls },
                            onSuccess = { loading = false; failed = false }, onError = { loading = false; failed = true })
                        if (loading) {
                            var delayed by remember { mutableStateOf(false) }
                            LaunchedEffect(Unit) { delay(180); delayed = true }
                            if (delayed) CircularProgressIndicator(Modifier.align(Alignment.Center).size(22.dp),
                                color = Color.White.copy(alpha = .74f), strokeWidth = 2.dp)
                        }
                    }
                    if (failed) Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(if (cacheOnly) "本地暂无这张图片" else "图片暂时无法显示", color = Color.White.copy(alpha = .76f),
                            fontSize = 13.sp)
                        ViewerButton("重试", Glyph.REFRESH) { attempt++ }
                    }
                }
            }
            AnimatedVisibility(controls, Modifier.align(Alignment.TopCenter), enter = fadeIn(), exit = fadeOut()) {
                Box(Modifier.fillMaxWidth().safeDrawingPadding().padding(horizontal = 10.dp, vertical = 8.dp),
                    contentAlignment = Alignment.CenterStart) {
                    ViewerButton("关闭", Glyph.CLOSE, iconOnly = true, action = close)
                    Text("${pager.currentPage + 1} / ${stills.size}", Modifier.align(Alignment.Center).viewerChrome()
                        .padding(horizontal = 14.dp, vertical = 7.dp), color = Color.White,
                        fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)
                }
            }
            AnimatedVisibility(controls && stills.size > 1, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.safeDrawingPadding().padding(bottom = 16.dp).viewerChrome().padding(horizontal = 2.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    for (step in listOf(-1, 1)) {
                        val target = pager.currentPage + step
                        val enabled = target in stills.indices
                        Box(Modifier.size(48.dp).clip(CircleShape).clickable(enabled, role = Role.Button) {
                            scope.launch { pager.animateScrollToPage(target) }
                        }, contentAlignment = Alignment.Center) {
                            JhsIcon(if (step < 0) Glyph.BACK else Glyph.CHEVRON, Modifier.size(18.dp),
                                Color.White.copy(alpha = if (enabled) 1f else .35f), if (step < 0) "上一张" else "下一张")
                        }
                    }
                }
            }
        }
    }
}

private enum class GestureMode { SEEK, BRIGHTNESS, VOLUME }
private data class PlayerHud(val icon: Glyph, val label: String)

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VideoViewer(url: String, client: OkHttpClient, referer: String?, dismiss: () -> Unit,
    openOriginal: (() -> Unit)? = null, onPlaybackFailure: (() -> Unit)? = null) {
    val fallback by rememberUpdatedState(onPlaybackFailure)
    val context = LocalContext.current
    val activity = context.findActivity()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val originalOrientation = rememberSaveable { activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    var issue by remember(url) { mutableStateOf(false) }
    var showControls by rememberSaveable(url) { mutableStateOf(true) }
    var position by rememberSaveable(url) { mutableLongStateOf(0L) }
    var wantsPlayback by rememberSaveable(url) { mutableStateOf(true) }
    var speed by rememberSaveable(url) { mutableFloatStateOf(1f) }
    var duration by remember(url) { mutableLongStateOf(0L) }
    var playing by remember(url) { mutableStateOf(false) }
    var scrub by remember(url) { mutableFloatStateOf(-1f) }

    val player = remember(url, client) {
        val source = OkHttpDataSource.Factory(client).apply {
            if (referer != null) setDefaultRequestProperties(mapOf("Referer" to referer))
        }
        ExoPlayer.Builder(context).setMediaSourceFactory(
            DefaultMediaSourceFactory(context).setDataSourceFactory(DefaultDataSource.Factory(context, source)),
        )
            .build().apply {
                setMediaItem(MediaItem.fromUri(url), position)
                setPlaybackSpeed(speed)
                prepare()
                playWhenReady = wantsPlayback
            }
    }
    DisposableEffect(player, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                position = player.currentPosition
                player.pause()
            }
        }
        val feedback = object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                val next = fallback
                if (next != null) next() else { issue = true; showControls = true }
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) { playing = isPlaying }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { wantsPlayback = playWhenReady }
        }
        player.addListener(feedback)
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            player.removeListener(feedback)
            player.release()
        }
    }
    DisposableEffect(activity) {
        onDispose {
            if (activity != null && !activity.isChangingConfigurations && activity.requestedOrientation != originalOrientation) {
                activity.requestedOrientation = originalOrientation
            }
        }
    }
    LaunchedEffect(player, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (isActive) {
                position = player.currentPosition
                duration = player.duration.coerceAtLeast(0L)
                delay(250)
            }
        }
    }

    Dialog(dismiss, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = immersiveWindow()
        val audio = requireNotNull(context.getSystemService(AudioManager::class.java))
        var hud by remember { mutableStateOf<PlayerHud?>(null) }
        var hudVisible by remember { mutableStateOf(false) }
        var dragging by remember { mutableStateOf(false) }
        LaunchedEffect(dragging, hudVisible) {
            if (!dragging && hudVisible) {
                delay(480)
                hudVisible = false
            }
        }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(factory = { PlayerView(it).apply { useController = false; this.player = player } },
                update = { it.player = player }, modifier = Modifier.fillMaxSize())
            if (!issue) Box(Modifier.fillMaxSize().testTag("video-gesture-area")
                .pointerInput(player) { detectTapGestures { showControls = !showControls } }
                .pointerInput(player, window, audio) {
                    var mode: GestureMode? = null
                    var left = true
                    var brightness = .5f
                    var volume = 0f
                    var seek = 0L
                    var total = 0L
                    val maxVolume = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                    detectDragGestures(
                        onDragStart = { start ->
                            dragging = true
                            mode = null
                            left = start.x < size.width / 2
                            brightness = window?.attributes?.screenBrightness?.takeIf { it >= 0f } ?: .5f
                            volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat()
                            seek = player.currentPosition
                            total = player.duration.coerceAtLeast(0L)
                        },
                        onDragCancel = { dragging = false },
                        onDragEnd = {
                            if (mode == GestureMode.SEEK && total > 0) player.seekTo(seek)
                            dragging = false
                        },
                    ) { change, movement ->
                        change.consume()
                        val kind = mode ?: when {
                            abs(movement.x) >= abs(movement.y) -> GestureMode.SEEK
                            left -> GestureMode.BRIGHTNESS
                            else -> GestureMode.VOLUME
                        }.also { mode = it }
                        hud = when (kind) {
                            GestureMode.SEEK -> {
                                seek = (seek + (total.coerceAtMost(180_000) * movement.x / size.width).toLong()).coerceIn(0, total)
                                PlayerHud(Glyph.SCHEDULE, playerTime(seek))
                            }
                            GestureMode.BRIGHTNESS -> {
                                brightness = (brightness - movement.y / size.height).coerceIn(.03f, 1f)
                                window?.let { it.attributes = it.attributes.apply { screenBrightness = brightness } }
                                PlayerHud(Glyph.BRIGHTNESS, percent(brightness))
                            }
                            GestureMode.VOLUME -> {
                                volume = (volume - movement.y * maxVolume / size.height).coerceIn(0f, maxVolume.toFloat())
                                audio.setStreamVolume(AudioManager.STREAM_MUSIC, volume.roundToInt(), 0)
                                PlayerHud(Glyph.VOLUME, percent(volume / maxVolume))
                            }
                        }
                        hudVisible = true
                    }
                })
            val controls = showControls && !dragging
            AnimatedVisibility(controls, Modifier.align(Alignment.TopCenter), enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.fillMaxWidth().safeDrawingPadding().padding(horizontal = 10.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    ViewerButton("返回", Glyph.BACK, iconOnly = true, action = dismiss)
                    Spacer(Modifier.weight(1f))
                    if (activity != null) ViewerButton(if (landscape) "竖屏" else "横屏", Glyph.FULLSCREEN) {
                        activity.requestedOrientation = if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                            else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    }
                    ViewerButton("${speed.toString().removeSuffix(".0")}×") {
                        speed = when (speed) { 1f -> 1.25f; 1.25f -> 1.5f; 1.5f -> 2f; else -> 1f }
                        player.setPlaybackSpeed(speed)
                    }
                }
            }
            AnimatedVisibility(controls && !issue, Modifier.align(Alignment.Center), enter = fadeIn(), exit = fadeOut()) {
                ViewerButton(if (playing) "暂停" else "播放", if (playing) Glyph.PAUSE else Glyph.PLAY) {
                    if (playing) player.pause() else {
                        if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
                        player.play()
                    }
                }
            }
            AnimatedVisibility(controls && !issue, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.safeDrawingPadding().widthIn(max = 640.dp).fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 16.dp).viewerChrome().padding(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    val progress = if (scrub >= 0) scrub else
                        (position.toDouble() / duration.coerceAtLeast(1)).coerceIn(0.0, 1.0).toFloat()
                    val clock = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp, fontFeatureSettings = "tnum")
                    Text(playerTime(if (scrub >= 0) (duration * scrub).toLong() else position), color = Color.White, style = clock)
                    Slider(value = progress, modifier = Modifier.weight(1f), onValueChange = { scrub = it }, onValueChangeFinished = {
                        if (scrub >= 0) {
                            position = (duration * scrub).toLong()
                            player.seekTo(position)
                            scrub = -1f
                        }
                    }, enabled = duration > 0, thumb = { Box(Modifier.size(12.dp).background(Color.White, CircleShape)) },
                        track = {
                            Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(Color.White.copy(alpha = .28f))) {
                                Box(Modifier.fillMaxHeight().fillMaxWidth(progress).background(Color.White))
                            }
                        })
                    Text(playerTime(duration), color = Color.White.copy(alpha = .80f), style = clock)
                }
            }
            AnimatedVisibility(hudVisible, Modifier.align(Alignment.Center), enter = fadeIn(), exit = fadeOut()) {
                hud?.let { current ->
                    Box(Modifier.viewerChrome()) {
                        Row(Modifier.testTag("video-gesture-hud").padding(horizontal = 16.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                            JhsIcon(current.icon, color = Color.White)
                            Text(current.label, color = Color.White, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }
            }
            if (issue) Surface(Modifier.align(Alignment.Center).widthIn(max = 350.dp).padding(JhsSpace.md),
                color = jhsPalette.surface, shape = MaterialTheme.shapes.extraLarge) {
                StatePlaceholder(Glyph.ERROR, "视频读取失败", primary = PlaceholderAction("重试") {
                    issue = false
                    player.prepare()
                    player.play()
                }, secondary = openOriginal?.let { PlaceholderAction("打开原站", it) })
            }
        }
    }
}

private fun playerTime(millis: Long): String {
    val seconds = millis.coerceAtLeast(0) / 1_000
    val minutes = seconds / 60
    val rest = (seconds % 60).toString().padStart(2, '0')
    return if (minutes < 60) "$minutes:$rest" else "${minutes / 60}:${(minutes % 60).toString().padStart(2, '0')}:$rest"
}

private fun percent(value: Float) = (value * 100).roundToInt().toString() + "%"

internal fun Context.findActivity(): Activity? =
    generateSequence(this) { (it as? ContextWrapper)?.baseContext }.filterIsInstance<Activity>().firstOrNull()

@Composable
private fun immersiveWindow(): Window? {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    SideEffect {
        window?.let {
            WindowCompat.getInsetsController(it, it.decorView).apply {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            }
        }
    }
    return window
}
