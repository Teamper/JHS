package io.github.teamper.jhs.detail

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlinx.coroutines.*
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class SheetState(
    val sources: List<SheetSource> = emptyList(),
    val selected: SheetSource? = null,
    val loading: Boolean = false,
    val manual: Boolean = false,
    val image: SheetImage? = null,
    val error: String? = null,
)

data class SheetImage(val file: File, val width: Int, val height: Int) {
    init {
        require(width in 128..16384 && height in 128..131072 && height <= width * 256)
    }
    // Keep the source rectangles disjoint. Only visible rows own decoded pixels.
    val rows: List<IntRange> = (0 until height step minOf(width, 1536)).map { y ->
        y until minOf(height, y + minOf(width, 1536))
    }

    fun release() = SheetFiles.release(file)

    internal fun fraction(row: IntRange, y: Float, tileHeight: Int): Float {
        val withinRow = if (tileHeight > 0) (y / tileHeight).coerceIn(0f, 1f) else .5f
        return (row.first + (row.last + 1 - row.first) * withinRow) / height
    }

    fun sample(target: Int): Int {
        var sample = 1
        while (width / sample > target.coerceIn(512, 2048)) sample *= 2
        return sample
    }

    @Suppress("DEPRECATION")
    suspend fun decode(row: IntRange, target: Int) = withContext(decoding) {
        val decoder = if (Build.VERSION.SDK_INT >= 31) BitmapRegionDecoder.newInstance(file.path)
            else BitmapRegionDecoder.newInstance(file.path, false)
        requireNotNull(decoder)
        try {
            require(decoder.width == width && decoder.height == height)
            val options = BitmapFactory.Options().apply {
                inSampleSize = sample(target)
                inPreferredConfig = Bitmap.Config.RGB_565
            }
            requireNotNull(decoder.decodeRegion(Rect(0, row.first, width, row.last + 1), options))
        } finally { decoder.recycle() }
    }

    private companion object { val decoding = Dispatchers.IO.limitedParallelism(2) }
}

// Registration and creation are atomic with respect to sweeps, including while OkHttp is still writing.
internal object SheetFiles {
    private val owned = mutableSetOf<File>()
    private const val DIRECTORY = "jhs-sheets"
    private const val PREFIX = "jhs-sheet-"
    private const val EXTENSION = ".img"

    fun create(cache: File): File = synchronized(owned) {
        val directory = cache.resolve(DIRECTORY)
        if (!directory.mkdirs() && !directory.isDirectory) throw IOException("无法创建长图缓存")
        File.createTempFile(PREFIX, EXTENSION, directory).also { owned.add(it.absoluteFile) }
    }

    fun release(file: File) {
        synchronized(owned) {
            owned.remove(file.absoluteFile)
            file.delete()
        }
    }

    fun clearOrphans(cache: File) {
        // Older builds wrote temporary sheets directly under cacheDir. Never recurse into other caches.
        for (directory in listOf(cache.resolve(DIRECTORY), cache)) {
            if (Files.isSymbolicLink(directory.toPath())) continue
            for (file in directory.listFiles().orEmpty()) {
                if (!file.name.startsWith(PREFIX) || !file.name.endsWith(EXTENSION) || !file.isFile) continue
                synchronized(owned) { if (file.absoluteFile !in owned) file.delete() }
            }
        }
    }
}

class SheetLoader(private val cache: File, private val media: MediaRepository, http: JhsHttp) {
    companion object {
        fun clearOrphans(cache: File) = SheetFiles.clearOrphans(cache)
    }

    private val client = http.imageClient(ProviderParser::mediaAllowed) { null }
    private val failures = linkedMapOf<String, Long>()

    suspend fun load(number: String, source: SheetSource, refresh: Boolean): SheetImage? {
        val match = media.sheets(source, number, refresh).firstOrNull { it.confidence == MatchConfidence.CONFIRMED } ?: return null
        val key = match.url.toString()
        if (!refresh && (synchronized(failures) { failures[key] } ?: Long.MIN_VALUE) > System.nanoTime()) {
            throw IOException("长图暂时不可用。")
        }
        try {
            return download(match).also { synchronized(failures) { failures.remove(key) } }
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            synchronized(failures) {
                failures[key] = System.nanoTime() + 120_000_000_000L
                if (failures.size > 96) failures.remove(failures.keys.first())
            }
            throw error
        }
    }

    private suspend fun download(match: SheetMatch): SheetImage = suspendCancellableCoroutine { result ->
        val call = client.newCall(Request.Builder().url(match.url).build())
        result.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { result.resumeWithException(e) }
            override fun onResponse(call: Call, response: Response) {
                var temp: File? = null
                try {
                    val image = response.use {
                        val body = requireNotNull(it.body)
                        val limit = 24L * 1024 * 1024
                        require(it.isSuccessful && body.contentLength() <= limit)
                        val file = SheetFiles.create(cache)
                        temp = file
                        file.outputStream().buffered().use { output ->
                            val input = body.byteStream()
                            val buffer = ByteArray(16384)
                            var total = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                total += count
                                require(total <= limit && result.isActive)
                                output.write(buffer, 0, count)
                            }
                        }
                        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        BitmapFactory.decodeFile(file.path, bounds)
                        require(bounds.outMimeType in setOf("image/jpeg", "image/webp", "image/png"))
                        SheetImage(file, bounds.outWidth, bounds.outHeight)
                    }
                    result.resume(image) { _, unused, _ -> unused.release() }
                } catch (error: Exception) {
                    temp?.let(SheetFiles::release)
                    if (result.isActive) result.resumeWithException(error)
                }
            }
        })
    }
}

@Composable
internal fun SheetHeader(state: SheetState, modifier: Modifier, detailLoading: Boolean, event: (DetailUiEvent) -> Unit) {
    val selected = state.selected
    val colors = jhsPalette
    val type = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, lineHeight = 16.sp)
    Column(modifier.fillMaxWidth().detailCard(bottom = state.image == null).padding(horizontal = 12.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.loading || detailLoading) CircularProgressIndicator(Modifier.size(14.dp), color = colors.accent, strokeWidth = 1.5.dp)
            val label = when {
                detailLoading -> "正在读取长图…"
                selected == null -> "暂无可用长图来源"
                state.loading -> "正在加载长图…"
                state.image != null -> "长图 · " + selected.label
                state.error != null -> state.error
                state.manual -> "长图 · 手动加载"
                else -> "长图"
            }
            Text(label, Modifier.weight(1f), color = colors.secondary, style = type, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (state.loading) Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                repeat(3) { Box(Modifier.size(31.dp, 22.dp).clip(MaterialTheme.shapes.small).imagePlaceholder()) }
            }
            if (selected != null && state.image == null && !state.loading) {
                TextAction(if (state.error != null) "重试" else "加载",
                    { event(DetailUiEvent.LoadSheet(selected, refresh = state.error != null)) }, style = type)
            }
        }
        if (state.sources.size > 1) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            for (source in state.sources) {
                val active = selected == source
                Box(Modifier.height(48.dp).clip(CircleShape).testTag("sheet-source-" + source.name)
                    .selectable(active, enabled = !active || state.manual && !state.loading && state.image == null && state.error == null,
                        role = Role.Tab) { event(DetailUiEvent.LoadSheet(source, false)) }, contentAlignment = Alignment.Center) {
                    Text(source.label, Modifier.background(if (active) colors.accent.copy(alpha = .10f) else colors.recessed, CircleShape)
                        .padding(horizontal = 11.dp, vertical = 6.dp), style = type, maxLines = 1,
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                        color = if (active) colors.accent else colors.secondary)
                }
            }
        }
    }
}

@Composable
internal fun SheetTile(image: SheetImage, row: IntRange, open: (Float) -> Unit, failed: () -> Unit) {
    val failure by rememberUpdatedState(failed)
    val tapped = remember(image, row) { mutableStateOf<Float?>(null) }
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.md)
        .detailCard(top = false, bottom = row.last == image.height - 1)
        .aspectRatio(image.width.toFloat() / (row.last - row.first + 1)).imagePlaceholder()
        .testTag("sheet-tile-${row.first}")
        .pointerInput(image, row) {
            // Observe without consuming. Clickable handles cancellation, keyboard input and accessibility.
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                tapped.value = image.fraction(row, down.position.y, size.height)
                try {
                    while (awaitPointerEvent(PointerEventPass.Final).changes.any { it.pressed }) Unit
                } finally { tapped.value = null }
            }
        }
        .clickable(role = Role.Button, onClickLabel = "放大长图") {
            open(tapped.value ?: image.fraction(row, 0f, 0))
        }) {
        val target = constraints.maxWidth
        val tile by produceState<Bitmap?>(null, image, row, target) {
            try { value = image.decode(row, target) }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { ensureActive(); failure() }
        }
        tile?.let { Image(it.asImageBitmap(), "放大长图", Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
    }
}
