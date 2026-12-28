package io.github.teamper.jhs.design

import androidx.compose.animation.animateColorAsState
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
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutBoundsHolder
import androidx.compose.ui.layout.layoutBounds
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.LineHeightStyle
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
import io.github.teamper.jhs.model.realTitle
import io.github.teamper.jhs.session.SessionBoundary
import androidx.compose.material3.Text
import kotlinx.coroutines.delay
import java.text.Normalizer
import java.util.Locale

@Composable
fun Pill(label: String, action: () -> Unit, active: Boolean = false, compact: Boolean = false, modifier: Modifier = Modifier,
         icon: Glyph? = null, enabled: Boolean = true) {
    val colors = jhsPalette
    val shape = RoundedCornerShape(50)
    val transparent = LocalTransparentGlassChrome.current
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
        transparent -> colors.glassToggleInk(true)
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
        Text(label, color = ink, style = if (compact) MaterialTheme.typography.titleSmall else MaterialTheme.typography.labelLarge,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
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
    val requester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    val shape = if (search) RoundedCornerShape(12.dp) else MaterialTheme.shapes.medium
    val fill by animateColorAsState(if (search && focused) colors.surface else colors.recessed, label = "search-fill")
    val stroke by animateColorAsState(when {
        focused -> colors.tint.copy(alpha = .55f)
        search -> Color.Transparent
        else -> colors.hairline
    }, label = "search-border")
    BasicTextField(value, change, modifier.focusRequester(requester).onFocusChanged { focused = it.isFocused }
        .semantics { contentDescription = hint }, singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.text), cursorBrush = SolidColor(colors.tint),
        keyboardOptions = KeyboardOptions(imeAction = if (search) ImeAction.Search else ImeAction.Done),
        keyboardActions = KeyboardActions(onSearch = {
            keyboard?.hide()
            focus.clearFocus()
            if (value.isNotBlank()) onSearch?.invoke()
        }, onDone = { keyboard?.hide(); focus.clearFocus() }),
        decorationBox = { inner ->
            Box(Modifier.fillMaxWidth().heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
                val inset = if (search) 5.dp else 0.dp
                Box(Modifier.matchParentSize().padding(vertical = inset).background(fill, shape).border(1.dp, stroke, shape))
                Row(Modifier.fillMaxWidth().padding(start = 11.dp, end = if (search && value.isNotEmpty()) 0.dp else 11.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (search) JhsIcon(Glyph.SEARCH, Modifier.size(17.dp), if (focused) colors.tint else colors.secondary)
                    Box(Modifier.weight(1f).padding(vertical = 8.dp), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(hint, color = colors.secondary, style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        inner()
                    }
                    if (search && value.isNotEmpty()) {
                        Box(Modifier.size(40.dp, 48.dp).clickable(role = Role.Button) {
                            change("")
                            requester.requestFocus()
                            keyboard?.show()
                        },
                            contentAlignment = Alignment.Center) {
                            JhsIcon(Glyph.CLOSE, Modifier.size(16.dp).background(colors.secondary, CircleShape).padding(2.dp),
                                colors.surface, "清除搜索内容")
                        }
                    }
                }
            }
        })
}

private val artworkRim = Brush.verticalGradient(listOf(Color.White.copy(alpha = .20f), Color.Black.copy(alpha = .13f)))

@Composable
fun Artwork(url: String?, modifier: Modifier = Modifier, description: String? = null,
            alternates: List<String> = emptyList(), showStatus: Boolean = true, cacheOnly: Boolean = false,
            transparentPlaceholder: Boolean = false, contentScale: ContentScale = ContentScale.Crop,
            alignment: Alignment = Alignment.Center, showRim: Boolean = !transparentPlaceholder,
            shape: Shape = RectangleShape) {
    val colors = jhsPalette
    val context = LocalContext.current
    val candidates = remember(url, alternates) {
        (listOfNotNull(url) + alternates).filter { SessionBoundary.https(it) != null }.distinct()
    }
    var retry by remember(candidates, cacheOnly) { mutableIntStateOf(0) }
    var index by remember(candidates, cacheOnly, retry) { mutableIntStateOf(0) }
    var loaded by remember(candidates, cacheOnly, retry) { mutableStateOf(false) }
    val candidate = candidates.getOrNull(index)
    val frame = if (shape == RectangleShape) modifier else modifier.clip(shape)
    val background = if (transparentPlaceholder) frame else frame.background(colors.recessed)
    Box(if (showRim) background.border(.5.dp, artworkRim, shape) else background) {
        if (candidate != null) {
            val model = remember(context, candidate, retry, cacheOnly) {
                ImageRequest.Builder(context).data(candidate).crossfade(190).apply {
                    if (cacheOnly) networkCachePolicy(CachePolicy.DISABLED)
                    if (retry > 0) {
                        memoryCachePolicy(CachePolicy.WRITE_ONLY)
                        diskCachePolicy(CachePolicy.WRITE_ONLY)
                    }
                }.build()
            }
            key(candidate, cacheOnly, retry) {
                AsyncImage(model, description, Modifier.matchParentSize(), contentScale = contentScale, alignment = alignment,
                    onError = { index++ }, onSuccess = { loaded = true })
            }
            if (loaded) Box(Modifier.matchParentSize().testTag("jhs-artwork-loaded"))
        } else if (showStatus) {
            Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (cacheOnly || candidates.isEmpty()) "暂无封面" else "封面加载失败",
                    color = colors.secondary, style = MaterialTheme.typography.bodySmall)
                if (!cacheOnly && candidates.isNotEmpty()) Pill("重试", { retry++ }, compact = true)
            }
        }
    }
}

@Stable
class FollowedActors(actors: List<Actor>) {
    private val keys = actors.map(Actor::key).toSet()
    private val names = actors.map { actorName(it.name) }.filter(String::isNotEmpty).toSet()
    val size: Int get() = keys.size

    fun matches(work: Work): Boolean = work.cast.any { it.key in keys || actorName(it.name) in names } ||
        work.actorNames.any { actorName(it) in names }

    private fun actorName(text: String) = Normalizer.normalize(text.trim(), Normalizer.Form.NFKC).lowercase(Locale.ROOT)
}

val LocalFollowedActors = staticCompositionLocalOf { FollowedActors(emptyList()) }

class CardTitles(val showOriginal: Boolean, val bind: (String, (String) -> Unit) -> AutoCloseable)

val LocalWorkSelection = staticCompositionLocalOf<((Work) -> Unit)?> { null }
val LocalWallScrolling = staticCompositionLocalOf<((Boolean) -> Unit)?> { null }
val LocalCardTitles = compositionLocalOf<CardTitles?> { null }
internal val LocalTitleViewport = staticCompositionLocalOf<LayoutBoundsHolder?> { null }

internal val workActionHeight = 28.dp
internal val workMetadataGap = 3.dp
// Preserve the full line boxes reserved by WorkCardSkeleton, including the first and last baselines.
private val workLineHeight = LineHeightStyle(LineHeightStyle.Alignment.Proportional, LineHeightStyle.Trim.None)

@Composable
internal fun WorkCardLayout(
    compact: Boolean, modifier: Modifier, index: Int,
    cover: @Composable (Modifier) -> Unit, caption: @Composable (Modifier) -> Unit,
) {
    // The same fill stays under the cover until Coil finishes its crossfade.
    val colors = jhsPalette
    val fill = remember(colors, index) { Brush.linearGradient(workPlaceholder(index).coverColors(colors)) }
    val width = if (compact) Modifier.width(106.dp) else Modifier.fillMaxWidth()
    val frame = width.aspectRatio(1.48f).clip(MaterialTheme.shapes.medium).background(fill)
    if (compact) Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        cover(frame)
        caption(Modifier.weight(1f).padding(start = JhsSpace.sm + 2.dp))
    } else Column(modifier) {
        cover(frame)
        caption(Modifier.fillMaxWidth().padding(start = 2.dp))
    }
}

internal fun cardInViewport(top: Int, height: Int, start: Int, end: Int): Boolean {
    val visible = minOf(top + height, end) - maxOf(top, start)
    return visible > 0 && visible * 5 >= minOf(height, end - start)
}

// One scan per scroll frame for the whole wall. Cards only recompose when their own membership changes.
// A resumed destination can already have a laid-out grid, so this reads the current layout
// immediately and leaves out prefetched rows.
@Composable
private fun rememberVisibleCards(grid: LazyGridState): State<Set<Any>> = remember(grid) {
    derivedStateOf {
        val layout = grid.layoutInfo
        val start = layout.viewportStartOffset + layout.beforeContentPadding
        val end = layout.viewportEndOffset - layout.afterContentPadding
        layout.visibleItemsInfo.mapNotNullTo(mutableSetOf()) { item ->
            item.key.takeIf { cardInViewport(item.offset.y, item.size.height, start, end) }
        }
    }
}

@Composable
private fun cardSettled(cards: State<Set<Any>>, key: String): Boolean {
    val placed by remember(cards, key) { derivedStateOf { key in cards.value } }
    if (!placed) return false
    var settled by remember(cards, key) { mutableStateOf(false) }
    LaunchedEffect(cards, key) {
        delay(100)
        settled = true
    }
    return settled
}

@Composable
fun WorkCard(
    work: Work, compact: Boolean, selected: Boolean, open: () -> Unit, more: () -> Unit,
    modifier: Modifier = Modifier, wallIndex: Int = 0, wall: State<Set<Any>>? = null,
    display: Work = work,
) {
    val haptics = LocalHapticFeedback.current
    val followedActors = LocalFollowedActors.current
    val followed = remember(work.cast, work.actorNames, followedActors) { followedActors.matches(work) }
    val select = LocalWorkSelection.current
    val titles = LocalCardTitles.current.takeUnless { LocalGlassInputBlocked.current }
    val viewport = LocalTitleViewport.current
    val observing = titles != null || LocalMediaBadgeLookup.current != null
    var inWindow by remember { mutableStateOf(false) }
    val visible = observing && (if (wall == null) inWindow else cardSettled(wall, work.key))
    val available = inMediaLibrary(work, visible)
    val source = remember(display) { display.realTitle().orEmpty() }
    var translated by remember(source, titles?.bind) { mutableStateOf<String?>(null) }
    if (titles != null && visible && !work.ratingOnly && source.isNotEmpty() && translated == null) {
        DisposableEffect(titles.bind, source) {
            var active = true
            val subscription = titles.bind(source) { value ->
                if (active) translated = value.takeIf { it.isNotBlank() && it != source }
            }
            onDispose {
                active = false
                subscription.close()
            }
        }
    }
    val visibility = if (wall != null) Modifier else Modifier.onVisibilityChanged(
        minDurationMs = 100, minFractionVisible = .2f, viewportBounds = viewport,
    ) { inWindow = it }
    val outer = modifier.fillMaxWidth().then(visibility)
        .semantics {
            this.selected = selected
            stateDescription = buildList {
                if (followed) add("已关注演员")
                if (work.flags and Status.FAVORITE.bit != 0) add("收藏")
                if (work.flags and Status.BLOCKED.bit != 0) add("已屏蔽")
                work.personalRating?.let { add("个人评分 $it") }
            }.joinToString("，")
        }
        .combinedClickable(onClick = open, onLongClickLabel = "多选", onLongClick = if (work.eligible && select != null) ({
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            select(work)
        }) else null)
    WorkCardLayout(compact, outer, wallIndex, cover = { WorkCover(display, selected, available, it, shared = wall != null) }) { area ->
        WorkCaption(display, work.key, area, translated, titles?.showOriginal == true, compact, more)
    }
}

internal fun Work.coverCacheOnly() = !source.online &&
    (listOfNotNull(cover) + coverAlternates).none { SessionBoundary.https(it)?.let(SessionBoundary::mediaAllowed) == true }

@Composable
private fun WorkCover(work: Work, selected: Boolean, available: Boolean, modifier: Modifier, shared: Boolean = false) {
    val shape = MaterialTheme.shapes.medium
    val watched = work.flags and Status.WATCHED.bit != 0
    val downloaded = work.flags and Status.DOWNLOADED.bit != 0
    val marked = work.subtitle || watched || downloaded
    val shade = remember(marked) {
        Brush.verticalGradient(.65f to Color.Transparent, 1f to Color.Black.copy(alpha = if (marked) .29f else .08f))
    }
    val sharedModifier = if (shared) Modifier.sharedWorkCover(work.key, shape) else Modifier
    Box(modifier.then(sharedModifier).border(.5.dp, artworkRim, shape)) {
        if (work.cover.isNullOrBlank() && work.coverAlternates.isEmpty()) {
            JhsIcon(Glyph.PHOTO, Modifier.align(Alignment.Center).size(26.dp), jhsPalette.secondary.copy(alpha = .45f),
                description = "暂无封面")
        } else {
            Artwork(work.cover, Modifier.matchParentSize(), alternates = work.coverAlternates,
                cacheOnly = work.coverCacheOnly(), transparentPlaceholder = true, showRim = false)
        }
        Box(Modifier.matchParentSize().background(shade))
        if (available) Box(Modifier.align(Alignment.TopStart).padding(6.dp)) {
            CoverMark("库内已有") {
                Text("库内已有", Modifier.padding(horizontal = 6.dp, vertical = 2.dp), color = Color.White,
                    fontSize = 10.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
        if (selected) Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = .42f)), contentAlignment = Alignment.Center) {
            JhsIcon(Glyph.CHECK, Modifier.size(32.dp), Color.White, "已选中")
        }
        if (marked) Row(Modifier.align(Alignment.BottomEnd).padding(6.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
            if (work.subtitle) CoverMark("字幕") {
                Text("中字", Modifier.padding(horizontal = 5.dp, vertical = 2.dp), color = Color.White,
                    fontSize = 10.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
            if (watched) CoverMark("已看") { JhsIcon(Glyph.CHECK, Modifier.size(13.dp), Color.White) }
            if (downloaded) CoverMark("已下载") { JhsIcon(Glyph.DOWN, Modifier.size(13.dp), Color.White) }
        }
    }
}

@Composable
private fun CoverMark(label: String, content: @Composable () -> Unit) {
    Box(Modifier.defaultMinSize(minWidth = 18.dp, minHeight = 18.dp)
        .background(Color(0xC01C1C1E), CircleShape).border(.5.dp, Color.White.copy(alpha = .21f), CircleShape)
        .semantics { contentDescription = label },
        contentAlignment = Alignment.Center) {
        content()
    }
}

internal fun workMetadata(date: String?, rating: Double?): String = listOfNotNull(
    date?.trim()?.takeIf(String::isNotEmpty),
    rating?.takeIf { it > 0.0 && it <= 5.0 }?.let { String.format(Locale.ROOT, "★ %.2f", it).removeSuffix("0") },
).joinToString("  ·  ")

internal fun cardTitle(work: Work): String = when {
    work.ratingOnly -> "仅有个人评分"
    else -> work.realTitle() ?: Status.entries.filter { work.flags and it.bit != 0 }.joinToString(" · ") { it.label }
}

@Composable
private fun WorkCaption(
    work: Work, key: String, modifier: Modifier, translated: String?, showOriginal: Boolean, compact: Boolean, more: () -> Unit,
) {
    val colors = jhsPalette
    val bilingual = showOriginal && translated != null && !work.ratingOnly
    val metadata = remember(work.releaseDate, work.publicRating) { workMetadata(work.releaseDate, work.publicRating) }
    Column(modifier) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(work.displayNumber ?: work.number ?: "—", Modifier.weight(1f), color = colors.accent,
                style = workNumberStyle, maxLines = if (compact) 2 else 1, overflow = TextOverflow.Ellipsis)
            Box(Modifier.size(34.dp, workActionHeight).testTag("quick-" + key).clip(CircleShape)
                .clickable(role = Role.Button, onClick = more), contentAlignment = Alignment.CenterEnd) {
                JhsIcon(Glyph.MORE, Modifier.padding(end = 3.dp).size(19.dp), colors.secondary, "快捷标记")
            }
        }
        Text(translated ?: remember(work) { cardTitle(work) }, color = colors.text,
            style = MaterialTheme.typography.titleSmall.copy(lineHeightStyle = workLineHeight),
            minLines = if (bilingual || compact) 1 else 2,
            maxLines = if (bilingual) 1 else 2,
            overflow = TextOverflow.Ellipsis)
        if (bilingual) Text(work.title, color = colors.secondary, style = MaterialTheme.typography.bodySmall.copy(
            lineHeight = MaterialTheme.typography.titleSmall.lineHeight, lineHeightStyle = workLineHeight),
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!compact || metadata.isNotEmpty()) {
            Text(metadata, Modifier.padding(top = workMetadataGap), color = colors.secondary,
                style = MaterialTheme.typography.labelSmall.copy(lineHeightStyle = workLineHeight),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun WorkWall(
    works: List<Work>, compact: Boolean, selected: Set<String>, padding: PaddingValues, modifier: Modifier = Modifier,
    top: (@Composable () -> Unit)? = null, end: (@Composable () -> Unit)? = null,
    open: (Work) -> Unit, more: (Work) -> Unit, state: LazyGridState = rememberLazyGridState(), loading: Boolean = false,
    cardOverrides: Map<Work, Work> = emptyMap(),
    extraItems: LazyGridScope.() -> Unit = {},
) {
    val scrolling = LocalWallScrolling.current
    if (scrolling != null) {
        LaunchedEffect(state, scrolling) {
            try { snapshotFlow { state.isScrollInProgress }.collect { scrolling(it) } }
            finally { scrolling(false) }
        }
    }
    val viewport = remember { LayoutBoundsHolder() }
    val cards = rememberVisibleCards(state)
    val placeholders = loading && works.isEmpty()
    val sheen = if (placeholders) rememberWorkCardSheen() else null
    CompositionLocalProvider(LocalTitleViewport provides viewport) {
        LazyVerticalGrid(
            columns = GridCells.Fixed(if (compact) 1 else 2), state = state,
            modifier = modifier.fillMaxSize().layoutBounds(viewport),
            contentPadding = padding, horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            top?.let { item(key = "header", span = { GridItemSpan(maxLineSpan) }) { it() } }
            extraItems()
            if (placeholders) items(if (compact) 5 else 8, key = { "skeleton-$it" }) { index ->
                WorkCardSkeleton(compact, index = index, sheen = sheen)
            }
            itemsIndexed(works, key = { _, work -> work.key }, contentType = { _, _ -> "work" }) { index, work ->
                WorkCard(work, compact, work.key in selected, { open(work) }, { more(work) }, wallIndex = index, wall = cards,
                    display = cardOverrides[work] ?: work)
            }
            end?.let { item(key = "footer", span = { GridItemSpan(maxLineSpan) }) { it() } }
        }
    }
}

@Composable
fun SectionTitle(title: String, modifier: Modifier = Modifier) =
    Text(title, modifier.semantics { heading() }, color = jhsPalette.text, style = MaterialTheme.typography.titleMedium)
