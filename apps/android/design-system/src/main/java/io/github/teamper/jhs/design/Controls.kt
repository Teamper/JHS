package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutBoundsHolder
import androidx.compose.ui.layout.onVisibilityChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.model.Actor
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.crossfade
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.session.SessionBoundary
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import java.text.Normalizer
import java.util.Locale

@Composable
fun Pill(label: String, action: () -> Unit, active: Boolean = false, compact: Boolean = false, modifier: Modifier = Modifier,
         icon: Glyph? = null, enabled: Boolean = true) {
    val colors = jhsPalette
    val shape = RoundedCornerShape(50)
    val transparent = LocalTransparentGlassChrome.current
    val catalogChrome = LocalCatalogChrome.current
    val marked = active && enabled
    val background = when {
        transparent && marked -> colors.accent.copy(alpha = .08f)
        transparent -> Color.Transparent
        marked -> colors.accent
        else -> colors.recessed
    }
    val ink = when {
        !enabled -> colors.secondary
        !marked -> colors.text
        transparent -> colors.accent
        else -> colors.onAccent
    }
    Row(
        modifier.widthIn(min = 48.dp).heightIn(min = if (compact) 36.dp else 48.dp)
            .clip(shape).background(background)
            .clickable(enabled = enabled, role = Role.Button, onClick = action)
            .padding(horizontal = if (compact) 12.dp else 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
    ) {
        icon?.let { JhsIcon(it, Modifier.size(16.dp), ink) }
        Text(label, color = ink, fontSize = if (catalogChrome) 16.sp else 14.sp, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun FloatingPill(label: String, action: () -> Unit, modifier: Modifier = Modifier, icon: Glyph? = null) {
    Surface(onClick = action, modifier = modifier.heightIn(min = 48.dp), shape = RoundedCornerShape(50),
        color = jhsPalette.elevated.copy(alpha = .95f)) {
        Row(Modifier.padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            icon?.let { JhsIcon(it, Modifier.size(17.dp), jhsPalette.text) }
            Text(label, color = jhsPalette.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

@Composable
fun ChipRail(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(7.dp), content = content)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FilterFlow(content: @Composable FlowRowScope.() -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp), content = content)
}

@Composable
fun SearchField(
    value: String,
    change: (String) -> Unit,
    hint: String,
    modifier: Modifier = Modifier,
    search: Boolean = false,
    onSearch: (() -> Unit)? = null,
) {
    val colors = jhsPalette
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val shape = MaterialTheme.shapes.large
    BasicTextField(value, change, modifier.clip(shape).background(colors.recessed)
        .border(1.dp, colors.hairline, shape).semantics { contentDescription = hint }, singleLine = true,
        textStyle = TextStyle(color = colors.text, fontSize = 16.sp), cursorBrush = SolidColor(colors.accent),
        keyboardOptions = KeyboardOptions(imeAction = if (search) ImeAction.Search else ImeAction.Done),
        keyboardActions = KeyboardActions(onSearch = {
            if (value.isNotBlank()) {
                keyboard?.hide()
                focus.clearFocus()
                onSearch?.invoke()
            }
        }, onDone = { keyboard?.hide(); focus.clearFocus() }),
        decorationBox = { inner ->
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .padding(start = 12.dp, end = if (search) 0.dp else 12.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                if (search) JhsIcon(Glyph.SEARCH, Modifier.size(17.dp))
                Box(Modifier.weight(1f).padding(vertical = if (search) 7.dp else 10.dp), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(hint, color = colors.secondary, fontSize = 15.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    inner()
                }
                if (search && value.isNotEmpty()) GlyphButton(Glyph.CLOSE, "清除搜索内容", { change("") }, Modifier.size(48.dp))
            }
        })
}

@Composable
fun Artwork(url: String?, modifier: Modifier = Modifier, description: String? = null,
            alternates: List<String> = emptyList(), showStatus: Boolean = true, cacheOnly: Boolean = false,
            transparentPlaceholder: Boolean = false, fade: Boolean = false) {
    val colors = jhsPalette
    val context = LocalContext.current
    val candidates = remember(url, alternates) {
        (listOfNotNull(url) + alternates).filter { SessionBoundary.https(it) != null }.distinct()
    }
    var retry by remember(candidates) { mutableIntStateOf(0) }
    var index by remember(candidates, retry) { mutableIntStateOf(0) }
    var loaded by remember(candidates, retry) { mutableStateOf(false) }
    val candidate = candidates.getOrNull(index)
    val background = if (transparentPlaceholder) modifier else
        modifier.background(Brush.linearGradient(listOf(colors.elevated, colors.recessed)))
    Box(background) {
        if (candidate != null) {
            val model = remember(context, candidate, retry, cacheOnly, fade) {
                ImageRequest.Builder(context).data(candidate).apply {
                    if (fade) crossfade(160)
                    if (cacheOnly) networkCachePolicy(CachePolicy.DISABLED)
                    if (retry > 0) {
                        memoryCachePolicy(CachePolicy.WRITE_ONLY)
                        diskCachePolicy(CachePolicy.WRITE_ONLY)
                    }
                }.build()
            }
            key(candidate, retry) {
                AsyncImage(model, description, Modifier.matchParentSize(), contentScale = ContentScale.Crop,
                    onError = { index++ }, onSuccess = { loaded = true })
            }
            if (loaded) Box(Modifier.matchParentSize().testTag("jhs-artwork-loaded"))
        } else if (showStatus) {
            Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (cacheOnly || candidates.isEmpty()) "暂无封面" else "封面加载失败", color = colors.secondary, fontSize = 11.sp)
                if (!cacheOnly && candidates.isNotEmpty()) Pill("重试", { retry++ }, compact = true)
            }
        }
    }
}

class FollowedActors(actors: List<Actor>) {
    private val keys = actors.map(Actor::key).toSet()
    private val names = actors.map { actorName(it.name) }.filter(String::isNotEmpty).toSet()

    fun matches(work: Work): Boolean = work.cast.any { it.key in keys || actorName(it.name) in names } ||
        work.actorNames.any { actorName(it) in names }

    private fun actorName(text: String) = Normalizer.normalize(text.trim(), Normalizer.Form.NFKC).lowercase(Locale.ROOT)
}

val LocalFollowedActors = staticCompositionLocalOf { FollowedActors(emptyList()) }

class CardTitles(val showOriginal: Boolean, val bind: (String, (String) -> Unit) -> AutoCloseable)

val LocalCardTitles = staticCompositionLocalOf<CardTitles?> { null }
internal val LocalTitleViewport = staticCompositionLocalOf<LayoutBoundsHolder?> { null }

@Composable
fun WorkCard(
    work: Work, compact: Boolean, selected: Boolean, open: () -> Unit, more: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = jhsPalette
    val haptics = LocalHapticFeedback.current
    val followed = LocalFollowedActors.current.matches(work)
    val shape = RoundedCornerShape(13.dp)
    val titles = LocalCardTitles.current
    val viewport = LocalTitleViewport.current
    var visible by remember(work.key, titles) { mutableStateOf(false) }
    var translated by remember(work.title, titles) { mutableStateOf<String?>(null) }
    if (titles != null && visible && work.title.isNotBlank() && translated == null) {
        DisposableEffect(titles, work.title) {
            val subscription = titles.bind(work.title) { value -> translated = value.takeIf { it.isNotBlank() && it != work.title } }
            onDispose { subscription.close() }
        }
    }
    val visibility = if (titles == null) Modifier else Modifier.onVisibilityChanged(
        minDurationMs = 100, minFractionVisible = .2f, viewportBounds = viewport,
    ) { visible = it }
    val outer = modifier.fillMaxWidth().then(visibility).clip(shape).background(colors.surface)
        .then(when {
            selected -> Modifier.border(2.dp, colors.accent, shape)
            followed -> Modifier.border(1.dp, colors.accent.copy(alpha = .65f), shape)
            else -> Modifier
        })
        .semantics { if (selected) this.selected = true }
        .combinedClickable(onClick = open, onLongClick = {
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            more()
        })
    if (compact) Row(outer.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Artwork(work.cover, Modifier.width(100.dp).aspectRatio(1.48f).clip(RoundedCornerShape(10.dp)),
            alternates = work.coverAlternates, cacheOnly = !work.source.online, fade = true)
        WorkCaption(work, Modifier.weight(1f).padding(start = 10.dp), selected, followed, translated, titles?.showOriginal == true)
    } else Column(outer) {
        Artwork(work.cover, Modifier.fillMaxWidth().aspectRatio(1.48f), alternates = work.coverAlternates,
            cacheOnly = !work.source.online, fade = true)
        WorkCaption(work, Modifier.padding(horizontal = 9.dp, vertical = 7.dp), selected, followed, translated, titles?.showOriginal == true)
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun WorkCaption(
    work: Work, modifier: Modifier, selected: Boolean, followed: Boolean, translated: String?, showOriginal: Boolean,
) {
    val colors = jhsPalette
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            work.number?.let { Text(it, Modifier.weight(1f, fill = false), color = colors.accent, fontWeight = FontWeight.SemiBold,
                fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            if (selected) JhsIcon(Glyph.CHECK, Modifier.size(15.dp), colors.accent, "已选中")
            if (work.subtitle) JhsIcon(Glyph.SUBTITLES, Modifier.size(15.dp), colors.success, "字幕")
        }
        Text(translated ?: work.title, color = colors.text, fontSize = 14.sp,
            maxLines = 2, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
        if (showOriginal && translated != null) {
            Text(work.title, color = colors.secondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            for (status in Status.entries) if (work.flags and status.bit != 0) {
                JhsIcon(status.glyph(), Modifier.size(14.dp), if (status == Status.FAVORITE) colors.accent else colors.secondary, status.label)
            }
            if (followed) JhsIcon(Glyph.PERSON, Modifier.size(14.dp), colors.accent, "已关注演员")
            work.personalRating?.let { rating ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    JhsIcon(Glyph.STAR, Modifier.size(13.dp), colors.accent, "个人评分")
                    Text(rating.toString(), color = colors.secondary, fontSize = 11.sp)
                }
            }
            work.releaseDate?.let { Text(it, color = colors.secondary, fontSize = 11.sp, maxLines = 1) }
        }
    }
}

@Composable
fun WorkWall(
    works: List<Work>, compact: Boolean, selected: Set<String>, padding: PaddingValues, modifier: Modifier = Modifier,
    top: (@Composable () -> Unit)? = null, end: (@Composable () -> Unit)? = null,
    open: (Work) -> Unit, more: (Work) -> Unit, state: LazyGridState = rememberLazyGridState(), loading: Boolean = false,
    extraItems: LazyGridScope.() -> Unit = {},
) {
    LazyVerticalGrid(
        columns = if (compact) GridCells.Fixed(1) else GridCells.Adaptive(158.dp), state = state,
        modifier = modifier.fillMaxSize(),
        contentPadding = padding, horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        top?.let { item(key = "header", span = { GridItemSpan(maxLineSpan) }) { it() } }
        extraItems()
        if (loading && works.isEmpty()) items(if (compact) 5 else 8, key = { "skeleton-$it" }) {
            WorkCardSkeleton(compact)
        }
        items(works, key = Work::key) { work ->
            WorkCard(work, compact, work.key in selected, { open(work) }, { more(work) })
        }
        end?.let { item(key = "footer", span = { GridItemSpan(maxLineSpan) }) { it() } }
    }
}

@Composable
fun SectionTitle(title: String, modifier: Modifier = Modifier) =
    Text(title, modifier.semantics { heading() }, color = jhsPalette.text, style = MaterialTheme.typography.titleLarge)

@Composable
fun SettingRow(title: String, value: String? = null, onClick: (() -> Unit)? = null, icon: Glyph? = null,
               checked: Boolean = false, detail: String? = null, trailing: @Composable RowScope.() -> Unit = {}) {
    val modifier = if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier
    val line = jhsPalette.hairline
    Row(modifier.fillMaxWidth().heightIn(min = 50.dp).drawBehind {
        drawLine(line, Offset(15.dp.toPx(), size.height - .5f), Offset(size.width - 15.dp.toPx(), size.height - .5f), 1f)
    }.padding(horizontal = 15.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        icon?.let { JhsIcon(it) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, color = jhsPalette.text, fontSize = 16.sp)
            detail?.let { Text(it, color = jhsPalette.secondary, fontSize = 13.sp) }
        }
        value?.let { Text(it, Modifier.widthIn(max = 140.dp), color = jhsPalette.secondary, fontSize = 14.sp) }
        trailing()
        if (checked) JhsIcon(Glyph.CHECK, color = jhsPalette.accent, description = "已选中")
        else if (onClick != null) JhsIcon(Glyph.CHEVRON, Modifier.size(16.dp))
    }
}

@Composable
fun ToggleRow(title: String, active: Boolean, icon: Glyph? = null, change: (Boolean) -> Unit) =
    SettingRow(title, icon = icon) { Switch(checked = active, onCheckedChange = change) }

@Composable
fun Group(title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        title?.let { Text(it, Modifier.padding(horizontal = 10.dp), color = jhsPalette.secondary, fontSize = 13.sp) }
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(jhsPalette.surface), content = content)
    }
}
