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
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
import androidx.compose.ui.unit.dp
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
import com.github.panpf.zoomimage.CoilZoomAsyncImage
import com.github.panpf.zoomimage.rememberCoilZoomState
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Stills
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import okhttp3.OkHttpClient
import kotlin.math.abs
import kotlin.math.roundToInt

@Composable
fun GalleryViewer(stills: List<Stills>, dismiss: () -> Unit, initialPage: Int = 0, cacheOnly: Boolean = false) {
    val close by rememberUpdatedState(dismiss)
    Dialog(dismiss, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        ImmersiveWindow()
        val pager = rememberPagerState(initialPage = initialPage.coerceIn(stills.indices)) { stills.size }
        val context = LocalContext.current
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(pager, modifier = Modifier.fillMaxSize().testTag("gallery-viewer"), key = { stills[it].url }) { page ->
                val zoom = rememberCoilZoomState()
                var offset by remember { mutableFloatStateOf(0f) }
                val url = stills[page].url
                val image = remember(context, url, cacheOnly) {
                    ImageRequest.Builder(context).data(url).apply {
                        if (cacheOnly) networkCachePolicy(CachePolicy.DISABLED)
                    }.build()
                }
                Box(Modifier.fillMaxSize().pointerInput(zoom) {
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
                    CoilZoomAsyncImage(image, "剧照 " + (page + 1), Modifier.fillMaxSize()
                        .graphicsLayer { translationY = offset; alpha = (1f - abs(offset) / size.height.coerceAtLeast(1f)).coerceIn(.35f, 1f) },
                        zoomState = zoom, contentScale = ContentScale.Fit)
                }
            }
            Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().fillMaxWidth().padding(JhsSpace.sm),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Pill("关闭", dismiss, compact = true)
                Surface(color = Color(0xB0232734), shape = CircleShape) {
                    Text("${pager.currentPage + 1} / ${stills.size}", Modifier.padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs),
                        color = Color.White)
                }
            }
        }
    }
}

private enum class GestureMode { SEEK, BRIGHTNESS, VOLUME }
private data class PlayerHud(val icon: Glyph, val label: String)

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
fun VideoViewer(url: String, client: OkHttpClient, referer: String?, dismiss: () -> Unit, openOriginal: (() -> Unit)? = null) {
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
                setMediaItem(MediaItem.fromUri(Uri.parse(url)), position)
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
            override fun onPlayerError(error: PlaybackException) { issue = true; showControls = true }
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
        val window = ImmersiveWindow()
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
                Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color(0xC5000000), Color.Transparent)))
                    .statusBarsPadding().padding(JhsSpace.sm), horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                    Pill("返回", dismiss, compact = true, icon = Glyph.BACK)
                    Spacer(Modifier.weight(1f))
                    if (activity != null) Pill(if (landscape) "竖屏" else "横屏", {
                        activity.requestedOrientation = if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                            else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    }, compact = true, icon = Glyph.FULLSCREEN)
                    Pill("$speed 倍", {
                        speed = when (speed) { 1f -> 1.25f; 1.25f -> 1.5f; 1.5f -> 2f; else -> 1f }
                        player.setPlaybackSpeed(speed)
                    }, compact = true)
                }
            }
            AnimatedVisibility(controls && !issue, Modifier.align(Alignment.Center), enter = fadeIn(), exit = fadeOut()) {
                Pill(if (playing) "暂停" else "播放", { if (playing) player.pause() else player.play() },
                    active = true, icon = if (playing) Glyph.PAUSE else Glyph.PLAY)
            }
            AnimatedVisibility(controls && !issue, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
                Column(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xD8000000))))
                    .navigationBarsPadding().padding(JhsSpace.sm)) {
                    val progress = if (scrub >= 0) scrub else
                        (position.toDouble() / duration.coerceAtLeast(1)).coerceIn(0.0, 1.0).toFloat()
                    Slider(value = progress, onValueChange = { scrub = it }, onValueChangeFinished = {
                        if (scrub >= 0) {
                            position = (duration * scrub).toLong()
                            player.seekTo(position)
                            scrub = -1f
                        }
                    }, enabled = duration > 0)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(playerTime(if (scrub >= 0) (duration * scrub).toLong() else position), color = Color.White)
                        Text(playerTime(duration), color = Color.White)
                    }
                }
            }
            AnimatedVisibility(hudVisible, Modifier.align(Alignment.Center), enter = fadeIn(), exit = fadeOut()) {
                hud?.let { current ->
                    Surface(color = Color(0xC8202533), shape = MaterialTheme.shapes.extraLarge) {
                        Row(Modifier.testTag("video-gesture-hud").padding(JhsSpace.md),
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
private fun ImmersiveWindow(): Window? {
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
