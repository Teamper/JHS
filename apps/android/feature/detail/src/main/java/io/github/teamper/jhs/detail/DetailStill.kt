package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.crossfade
import coil3.size.Scale
import io.github.teamper.jhs.design.jhsPalette
import io.github.teamper.jhs.design.JhsIcon
import io.github.teamper.jhs.design.Glyph
import io.github.teamper.jhs.model.Stills

@Composable
internal fun Modifier.imagePlaceholder(): Modifier {
    val colors = jhsPalette
    val base = lerp(colors.recessed, colors.text, if (colors.dark) .034f else .025f)
    val wash = lerp(base, colors.surfaceHighest, .58f)
    return background(Brush.linearGradient(listOf(base, wash, base)))
}

@Composable
internal fun DetailStill(
    image: Stills, index: Int, single: Boolean, ready: Boolean, cacheOnly: Boolean, modifier: Modifier, open: () -> Unit,
) {
    // The site's thumbnails can contain baked-in white gutters. Decode the original at the cell size first.
    var source by remember(image, cacheOnly) { mutableStateOf(image.url) }
    var failed by remember(image, cacheOnly) { mutableStateOf(false) }
    var loaded by remember(image, cacheOnly) { mutableStateOf(false) }
    var loadedRatio by rememberSaveable(image.url) { mutableFloatStateOf(0f) }
    val context = LocalContext.current
    val request = remember(context, source, cacheOnly) {
        ImageRequest.Builder(context).data(source).crossfade(160).scale(Scale.FILL).apply {
            if (cacheOnly) networkCachePolicy(CachePolicy.DISABLED)
        }.build()
    }
    val colors = jhsPalette
    val shape = RoundedCornerShape(10.dp)
    val ratio = if (single && loadedRatio > 0f) loadedRatio else 16f / 10
    Box(modifier.aspectRatio(ratio).clip(shape).imagePlaceholder()
        .border(.5.dp, colors.hairline, shape).testTag("detail-still-$index")
        .semantics { contentDescription = "查看剧照 " + (index + 1) }
        .clickable(ready, role = Role.Button, onClick = open)) {
        AsyncImage(request, contentDescription = null, modifier = Modifier.matchParentSize(),
            alignment = Alignment.TopCenter, contentScale = if (single) ContentScale.Fit else ContentScale.Crop,
            onSuccess = { result ->
                loaded = true
                failed = false
                val photo = result.result.image
                if (photo.width > 0 && photo.height > 0) loadedRatio = photo.width.toFloat() / photo.height
            },
            onError = {
                val fallback = image.thumbnail
                if (fallback != null && fallback != source) source = fallback else failed = true
            })
        if (loaded) Box(Modifier.matchParentSize().testTag("jhs-artwork-loaded"))
        if (failed) Row(Modifier.align(Alignment.Center), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            JhsIcon(Glyph.EXPAND, Modifier.size(14.dp), colors.secondary)
            Text(if (cacheOnly) "暂无缓存" else "点按重试", color = colors.secondary,
                style = MaterialTheme.typography.labelSmall, fontSize = 11.sp, maxLines = 1)
        }
    }
}
