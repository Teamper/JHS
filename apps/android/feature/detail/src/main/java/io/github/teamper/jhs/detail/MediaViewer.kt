package io.github.teamper.jhs.detail

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.net.Uri
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import com.github.panpf.zoomimage.CoilZoomAsyncImage
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Stills
import okhttp3.OkHttpClient
import top.yukonga.miuix.kmp.basic.Text
import kotlin.math.abs

@Composable
fun GalleryViewer(stills: List<Stills>, dismiss: () -> Unit) {
    Dialog(dismiss, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        ImmersiveWindow()
        val pager = rememberPagerState { stills.size }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(pager, modifier = Modifier.fillMaxSize()) { page ->
                CoilZoomAsyncImage(model = stills[page].url, contentDescription = "剧照 ${page + 1}",
                    modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
            }
            Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().fillMaxWidth().padding(12.dp),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Pill("关闭", dismiss, compact = true)
                Text("${pager.currentPage + 1} / ${stills.size}", color = Color.White)
            }
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
fun VideoViewer(url: String, client: OkHttpClient, referer: String?, dismiss: () -> Unit) {
    val context = LocalContext.current
    val activity = context as? Activity
    var issue by remember(url) { mutableStateOf<String?>(null) }
    val player = remember(url, client) {
        val source = OkHttpDataSource.Factory(client).apply {
            if (referer != null) setDefaultRequestProperties(mapOf("Referer" to referer))
        }
        ExoPlayer.Builder(context).setMediaSourceFactory(DefaultMediaSourceFactory(context).setDataSourceFactory(source))
            .build().apply {
                addListener(object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) { issue = "视频读取失败，可重试或打开原站。" }
                })
                setMediaItem(MediaItem.fromUri(Uri.parse(url)))
                prepare()
                playWhenReady = true
            }
    }
    var landscape by remember { mutableStateOf(false) }
    var speed by remember { mutableFloatStateOf(1f) }
    DisposableEffect(player) { onDispose { player.release() } }
    DisposableEffect(activity, landscape) {
        val old = activity?.requestedOrientation
        if (landscape) activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        onDispose { if (old != null && landscape) activity.requestedOrientation = old }
    }
    Dialog(dismiss, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = ImmersiveWindow()
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView(factory = { PlayerView(it).apply { this.player = player } },
                update = { it.player = player }, modifier = Modifier.fillMaxSize())
            if (issue == null) Box(Modifier.fillMaxWidth().fillMaxHeight(.62f).align(Alignment.Center)
                .pointerInput(player, window) {
                    var horizontal: Boolean? = null
                    var useBrightness = false
                    var brightness = .5f
                    var volume = 0f
                    detectDragGestures(onDragStart = { start ->
                        horizontal = null
                        useBrightness = start.x < size.width / 2
                        brightness = window?.attributes?.screenBrightness?.takeIf { it >= 0f } ?: .5f
                        volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat()
                    }) { change, movement ->
                        change.consume()
                        if (horizontal == null) horizontal = abs(movement.x) > abs(movement.y)
                        if (horizontal == true) {
                            val duration = player.duration
                            if (duration > 0) player.seekTo((player.currentPosition + (120_000L * movement.x / size.width).toLong()).coerceIn(0, duration))
                        } else if (useBrightness && window != null) {
                            brightness = (brightness - movement.y / size.height).coerceIn(.03f, 1f)
                            window.attributes = window.attributes.apply { screenBrightness = brightness }
                        } else {
                            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                            volume = (volume - movement.y * max / size.height).coerceIn(0f, max.toFloat())
                            audio.setStreamVolume(AudioManager.STREAM_MUSIC, volume.toInt(), 0)
                        }
                    }
                })
            Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().fillMaxWidth().padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("关闭", dismiss, compact = true)
                Pill(if (landscape) "竖屏" else "横屏", { landscape = !landscape }, compact = true)
                Pill("$speed 倍", {
                    speed = when (speed) { 1f -> 1.25f; 1.25f -> 1.5f; 1.5f -> 2f; else -> 1f }
                    player.setPlaybackSpeed(speed)
                }, compact = true)
            }
            issue?.let {
                Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(it, color = Color.White)
                    Pill("重试", { issue = null; player.prepare(); player.play() }, compact = true)
                }
            }
        }
    }
}

@Composable
private fun ImmersiveWindow(): android.view.Window? {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    SideEffect {
        window?.let {
            WindowCompat.getInsetsController(it, it.decorView).apply {
                systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            }
        }
    }
    return window
}
