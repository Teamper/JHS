package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.cloud.target
import io.github.teamper.jhs.data.ActorLinkHint
import io.github.teamper.jhs.data.LinkProblem
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.launch

enum class DetailAction(val label: String) {
    PREVIEW("预告"), ORIGINAL("原站预告"), DMM("DMM 高清预告"), STILLS("剧照"), LONG("长缩略图"), MAGNETS("磁力来源"),
    CLOUD("115 / 123"), FILES("115 文件"), SUBTITLES("字幕"), WANTED("JavDB 想看"), WATCHED("JavDB 看过"),
    COLLECTIONS("JavDB 清单"), COMMENTS("评论"), MEDIA("Emby / Jellyfin"), SITE("打开原站");

    val needsCatalogDetail: Boolean get() = this == PREVIEW || this == ORIGINAL || this == STILLS || this == MAGNETS || this == CLOUD
}

data class TitleTranslation(
    val text: String? = null, val loading: Boolean = false, val error: String? = null, val configure: Boolean = false,
)

private enum class DetailGallery { COVER, STILLS }

// The cover, metadata and column controls precede the first still. Empty sections keep a placeholder.
internal class DetailSectionIndex(stillRows: Int, sheetRows: Int, reviews: Int) {
    private val firstStill = 3
    val longImage = firstStill + stillRows.coerceAtLeast(1)
    val comments = longImage + 1 + sheetRows
    val resources = comments + reviews + 2
    val starts = listOf(firstStill, longImage, comments, resources)

    fun sectionAt(item: Int) = starts.indexOfLast { it <= item }.coerceAtLeast(0)
    fun destination(section: Int) = if (section == 0) firstStill - 1 else starts[section]
    fun stillRow(page: Int, columns: Int) = firstStill + page / columns

    fun nearSheet(layout: LazyListLayoutInfo, top: Int): Boolean {
        val items = layout.visibleItemsInfo
        val last = items.lastOrNull() ?: return false
        val bottom = layout.viewportEndOffset - layout.afterContentPadding
        val threshold = bottom + (bottom - top).coerceAtLeast(0) / 2
        // The last row can be a tall single-column still. Check its trailing edge, not just its index.
        if (last.index == longImage - 1) return last.offset + last.size <= threshold
        val header = items.firstOrNull { it.index == longImage && it.key == "long-image" } ?: return false
        return header.offset <= threshold && header.offset + header.size > top
    }
}

internal fun stillReturnTop(rowTop: Int?, rowHeight: Int, top: Int, bottom: Int): Int? {
    if (rowTop == null) return top
    val lastTop = bottom - rowHeight
    return rowTop.coerceIn(minOf(top, lastTop), maxOf(top, lastTop)).takeUnless { it == rowTop }
}

@Composable
fun DetailPage(
    work: Work, loading: Boolean, issue: String?,
    padding: PaddingValues, copy: (String) -> Unit,
    flag: (Status) -> Unit, rate: () -> Unit, selected: Set<String>, more: (Work) -> Unit,
    action: (DetailAction) -> Unit, open: (Work) -> Unit, showActor: (Actor) -> Unit,
    translation: TitleTranslation? = null, showOriginal: Boolean = true, retryTranslation: () -> Unit = {},
    retryDetail: () -> Unit = {}, openSession: (() -> Unit)? = null,
    magnetPreview: MagnetPreview = MagnetPreview(),
    findMagnets: (String) -> Unit = {},
    submitMagnet: (String, Magnet) -> Unit = { _, _ -> },
    columns: Int = 3, changeColumns: (Int) -> Unit = {},
    back: () -> Unit = {}, membership: () -> Unit = {}, share: () -> Unit = {},
    select: () -> Unit = {}, defaultCloud: String? = null,
    feed: DetailFeed = DetailFeed(), event: (DetailUiEvent) -> Unit = {}, login: (String) -> Unit = {},
    openList: (RemoteList) -> Unit = {}, tasks: () -> Unit = {}, focusSheet: Boolean = false,
    viewTask: (DownloadReceipt) -> Unit = { tasks() },
    translationSettings: () -> Unit = {},
    cached: Boolean = false, fileSelection115: Boolean = false,
    followed: Set<String>? = null, actorLookup: ActorLookup? = null,
    actorHints: List<ActorLinkHint> = emptyList(),
) {
    var gallery by rememberSaveable(work.key) { mutableStateOf<DetailGallery?>(null) }
    var initialPage by rememberSaveable(work.key) { mutableIntStateOf(0) }
    var menu by rememberSaveable(work.key) { mutableStateOf(false) }
    val covers = remember(work.cover, work.coverAlternates) {
        (listOfNotNull(work.cover) + work.coverAlternates).filter(::safeImage).distinct().map { Stills(it) }
    }
    val stills = remember(work.stills) { detailStills(work.stills) }
    val count = columns.takeIf { it in 1..3 } ?: 3
    val rows = remember(stills, count) { stills.chunked(count) }
    val results = remember(work.magnets, magnetPreview.search.results) { MagnetResults(work.magnets, magnetPreview.search) }
    val magnets = results.items
    val commands = MagnetCommands(findMagnets, { event(DetailUiEvent.RetryMagnets) }, { event(DetailUiEvent.CancelMagnets) })
    var showMagnets by rememberSaveable(work.key) { mutableStateOf(false) }
    var choosingTask by remember(work.key) { mutableStateOf(false) }
    var chosen by remember(work.key) { mutableStateOf<Magnet?>(null) }
    var pending by remember(work.key, work.number) { mutableStateOf<ResourceEvent.Submit?>(null) }
    LifecycleResumeEffect(work.key) { onPauseOrDispose { pending = null; choosingTask = false } }
    fun view(receipt: DownloadReceipt) {
        choosingTask = false
        pending = null
        showMagnets = false
        viewTask(receipt)
    }
    val recommendation = remember(work, magnets, defaultCloud, feed.downloads, feed.sessions, fileSelection115, issue) {
        DownloadRecommendation(work, magnets, defaultCloud, feed.downloads, feed.sessions, fileSelection115, nativeVerified = issue == null)
    }
    fun pick(item: Magnet?) {
        chosen = item
        showMagnets = true
    }
    fun decide(decision: DownloadDecision) {
        when (decision) {
            DownloadDecision.Pick -> pick(null)
            is DownloadDecision.Confirm -> pending = decision.choice
            is DownloadDecision.Send -> {
                showMagnets = false
                submitMagnet(decision.choice.site, decision.choice.magnet)
            }
        }
    }
    var reveal by rememberSaveable(work.key) { mutableStateOf(false) }
    val sheet = feed.sheet.image
    var zoom by remember(sheet) { mutableStateOf<Float?>(null) }
    val comments = if (reveal) work.comments + feed.hidden else work.comments
    val reviewCount = comments.size.takeUnless {
        it == 0 && feed.hidden.isEmpty() &&
            (loading || issue != null || feed.reviews.loading || feed.reviews.issue != null || feed.reviews.next != null)
    }
    val receipts = remember(magnets, feed.downloads, magnetPreview.result) {
        feed.downloads.dockReceipts(magnets, magnetPreview.result).ifEmpty { feed.downloads }
    }
    fun viewTasks() {
        when (receipts.size) {
            0 -> tasks()
            1 -> view(receipts.single())
            else -> choosingTask = true
        }
    }
    val replaced = magnetPreview.result?.let { result ->
        feed.downloads.any { it.key == result.key && it.target != result.target }
    } == true
    val searchable = work.searchNumber() != null
    val ready = !loading && issue == null && !cached
    // A stored copy can be read, but nothing may be submitted from it.
    val readable = ready || cached
    val submittable = !loading && !cached && work.eligible
    val sides = Modifier.padding(horizontal = JhsSpace.md)
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val toolbar = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + detailToolbarHeight
    val defaultTop = with(LocalDensity.current) { toolbar.roundToPx() }
    var topPx by remember(defaultTop) { mutableIntStateOf(defaultTop) }
    val collapsed by remember(list, defaultTop) {
        derivedStateOf {
            val first = list.layoutInfo.visibleItemsInfo.firstOrNull()
            first != null && (first.index > 0 || first.offset + first.size <= defaultTop)
        }
    }
    val anchors = remember(rows.size, sheet?.rows?.size, comments.size) {
        DetailSectionIndex(rows.size, sheet?.rows?.size ?: 0, comments.size)
    }
    // Several short sections may share the same final scroll position. Keep the tapped one until the list moves.
    var endSelection by remember(work.key) { mutableStateOf<Int?>(null) }
    LaunchedEffect(list.canScrollForward) { if (list.canScrollForward) endSelection = null }
    val current by remember(list, anchors, topPx) {
        derivedStateOf {
            val visible = list.layoutInfo.visibleItemsInfo
            if (!list.canScrollForward && (list.canScrollBackward || endSelection != null))
                endSelection ?: anchors.starts.lastIndex
            else anchors.sectionAt(visible.lastOrNull { it.offset <= topPx }?.index ?: 0)
        }
    }
    val latestAnchors by rememberUpdatedState(anchors)
    val send by rememberUpdatedState(event)
    var jumpingTo by remember(work.key) { mutableStateOf<Int?>(null) }
    DisposableEffect(work.key) { onDispose { event(DetailUiEvent.SheetViewport(false)) } }
    LaunchedEffect(list, ready, work.key, defaultTop) {
        snapshotFlow {
            ready && (jumpingTo?.let { it == 1 } ?: latestAnchors.nearSheet(list.layoutInfo, topPx))
        }.collect { send(DetailUiEvent.SheetViewport(it)) }
    }
    fun jump(target: Int) {
        val section = anchors.sectionAt(target)
        scope.launch {
            jumpingTo = section
            try {
                val item = anchors.destination(section)
                val clearance = topPx
                list.animateScrollToItem(item, -clearance)
                // A sheet or a page of reviews may have arrived during the animation.
                val destination = latestAnchors.destination(section)
                if (item != destination || clearance != topPx) list.scrollToItem(destination, -topPx)
                if (!list.canScrollForward) endSelection = section
            } finally {
                if (jumpingTo == section) jumpingTo = null
            }
        }
    }
    fun detailAction(entry: DetailAction) {
        when (entry) {
            DetailAction.MAGNETS, DetailAction.CLOUD -> pick(null)
            DetailAction.LONG -> jump(anchors.longImage)
            DetailAction.COMMENTS -> jump(anchors.comments)
            else -> action(entry)
        }
    }
    var focused by rememberSaveable(work.key) { mutableStateOf(false) }
    LaunchedEffect(ready, focusSheet) {
        if (ready && focusSheet && !focused) { focused = true; jump(anchors.longImage) }
    }
    val space = if (count == 1) JhsSpace.xs else 4.dp
    var bottomPx by remember { mutableIntStateOf(0) }
    val dockPadding = if (selected.isEmpty()) WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() +
        detailDockHeight + detailDockMargin + JhsSpace.md
        else padding.calculateBottomPadding()
    val bottom = maxOf(dockPadding, with(LocalDensity.current) { bottomPx.toDp() } + JhsSpace.md)
    GlassRoot(
        Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)),
        surface = {
            LazyColumn(Modifier.fillMaxSize().testTag("work-detail"), state = list,
                contentPadding = PaddingValues(bottom = bottom)) {
                item("hero") {
                    DetailHero(work, covers) {
                        initialPage = 0
                        gallery = DetailGallery.COVER
                    }
                }
                item("metadata") {
                    Column(sides) {
                        DetailMetadata(work, translation, showOriginal, retryTranslation, translationSettings, copy, showActor, action, followed, event)
                        for (hint in actorHints) {
                            val actor = work.cast.find { it.key == hint.id } ?: continue
                            ActorLinkRetry(actor.name, hint, login) { event(DetailUiEvent.RetryActorLink(hint)) }
                        }
                        if (loading) LoadingProgress()
                        if (issue != null) {
                            val retry = PlaceholderAction("重试详情", retryDetail)
                            if (openSession != null) StatePlaceholder(Glyph.LOCK, "详情需要验证", description = issue,
                                primary = PlaceholderAction("打开官方登录或验证", openSession), secondary = retry)
                            else StatePlaceholder(Glyph.ERROR, "读取详情失败", description = issue, primary = retry)
                        }
                    }
                }
                item("anchors") {
                    DetailSectionSummary(stills.size, reviewCount, magnets.size, readable, count, changeColumns, collapsed) {
                        jump(anchors.starts[it])
                    }
                }
                if (rows.isEmpty()) item("no-stills") {
                    Text(if (loading) "正在读取剧照…" else "暂无剧照", sides.padding(vertical = JhsSpace.xs), color = jhsPalette.secondary)
                }
                itemsIndexed(rows, key = { _, row -> "still:" + row.first().url }, contentType = { _, _ -> "still-row" }) { rowIndex, row ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp).padding(bottom = space),
                        horizontalArrangement = Arrangement.spacedBy(space)) {
                        for ((column, image) in row.withIndex()) {
                            val index = rowIndex * count + column
                            DetailStill(image, index, count == 1, readable, !work.source.online, Modifier.weight(1f)) {
                                initialPage = index
                                gallery = DetailGallery.STILLS
                            }
                        }
                        repeat(count - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                item("long-image") {
                    SheetHeader(feed.sheet, sides.padding(top = JhsSpace.xs).testTag("detail-long-image"), loading, event)
                }
                if (sheet != null) items(sheet.rows, key = { "sheet:" + sheet.file.name + ":" + it.first }, contentType = { "tile" }) { row ->
                    SheetTile(sheet, row, { zoom = it }) { event(DetailUiEvent.SheetFailed(sheet)) }
                }
                item("comments") {
                    Column(sides.testTag("detail-comments").padding(top = JhsSpace.sm)) {
                        DetailHeading(reviewCount?.let { "评论 · 已显示 $it 条" } ?: "评论")
                        if (feed.hidden.isNotEmpty()) {
                            val label = if (reveal) "隐藏已过滤评论" else "查看已过滤评论"
                            TextAction("$label（${feed.hidden.size}）", { reveal = !reveal })
                        } else if (reviewCount == 0) EmptyReviews()
                    }
                }
                items(comments, key = { "review:" + it.key }, contentType = { "review" }) { CommentRow(it, sides) }
                item("more-reviews") {
                    PageFooter(feed.reviews, "加载更多评论", sides, login) { event(DetailUiEvent.NextReviews) }
                }
                item("magnets") {
                    DownloadAndMarkSection(work, recommendation, magnetPreview, submittable, feed.downloads, receipts,
                        ::decide, ::pick, ::viewTasks, ::view, login, flag, rate, membership, ::detailAction,
                        sides.padding(top = JhsSpace.md).testTag("detail-resources"))
                }
                if (feed.lists.items.isNotEmpty() || feed.lists.next != null || feed.lists.sourceEmpty) {
                    item("related-lists") {
                        DetailHeading("相关清单", sides.padding(top = JhsSpace.sm))
                    }
                    items(feed.lists.items, key = { "list:" + it.id }, contentType = { "related-list" }) { entry ->
                        RelatedListRow(entry, sides.padding(top = JhsSpace.xs)) { openList(entry) }
                    }
                    item("more-lists") {
                        if (feed.lists.sourceEmpty) {
                            Text("暂无相关清单", sides.padding(vertical = JhsSpace.xs), color = jhsPalette.secondary)
                        } else PageFooter(feed.lists, "加载更多清单", sides, login) { event(DetailUiEvent.NextLists) }
                    }
                }
                if (work.related.isNotEmpty()) {
                    item("related") { DetailHeading("相关作品", sides.padding(top = JhsSpace.md, bottom = JhsSpace.sm)) }
                    items(work.related, key = { "related:" + it.key }, contentType = { "related-work" }) { item ->
                        WorkCard(item, compact = true, selected = item.key in selected, open = { open(item) },
                            more = { more(item) }, modifier = sides.padding(bottom = JhsSpace.sm))
                    }
                }
            }
        },
        overlay = {
            DetailPreview(list, topPx, ready) { action(DetailAction.PREVIEW) }
            DetailTopBar(collapsed, back, { menu = true }, Modifier.onSizeChanged { topPx = it.height }) {
                DetailAnchors(readable, current, Modifier.weight(1f)) { jump(anchors.starts[it]) }
            }
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().onSizeChanged { bottomPx = it.height }
                .padding(bottom = if (selected.isEmpty()) 0.dp else dockPadding), horizontalAlignment = Alignment.CenterHorizontally) {
                for (hint in feed.hints) {
                    val needsRating = hint.problem == LinkProblem.RATING && work.personalRating == null
                    val label = when (hint.problem) {
                        LinkProblem.LOGIN -> "登录已过期，重新连接"
                        LinkProblem.RATING -> if (needsRating) "补个人评分后同步看过" else "使用个人评分同步看过"
                        LinkProblem.FAILED -> "同步失败，点击重试"
                        LinkProblem.UNKNOWN -> "结果待核实，点击核对"
                    }
                    TextAction("JavDB · " + hint.status.label + " · " + label, {
                        when {
                            needsRating -> rate()
                            hint.problem == LinkProblem.LOGIN -> login("javdb")
                            else -> event(DetailUiEvent.RetryLink(hint.status))
                        }
                    }, sides.fillMaxWidth().detailCard())
                }
                if (selected.isEmpty()) DetailActions(work, flag, submittable, magnetPreview, receipts, replaced,
                    recommendation.label, ::viewTasks) {
                    if (magnetPreview.loginSite != null) login(magnetPreview.loginSite)
                    else decide(recommendation.primary)
                }
            }
            if (actorLookup != null) ActorLookupSheet(actorLookup, event, showActor, login)
            if (choosingTask) PreviewTaskSheet(receipts, { choosingTask = false }) { if (choosingTask) view(it) }
            if (menu) DetailMenu(work, ready, { menu = false }, copy, rate, membership, share, select, flag, ::detailAction,
                findMagnets = { source ->
                    findMagnets(source)
                    pick(null)
                }, searching = magnetPreview.busy)
            if (showMagnets || pending != null) GlassSheet({
                if (pending != null) pending = null else { commands.cancel(); showMagnets = false }
            }) {
                val choice = pending
                if (choice == null) {
                    SectionTitle(if (chosen == null) "更多资源" else "选择云盘")
                    MagnetFeedback(magnetPreview, login, feed.downloads, ::view)
                    if (chosen != null) TextAction("换资源", { chosen = null })
                    MagnetOptions(results, magnetPreview.search, searchable, magnetPreview.submitting != null,
                        submittable, copy, commands, feed.downloads, ::view, chosen) { site, magnet ->
                        decide(recommendation.choose(site, magnet))
                    }
                } else {
                    val valid = submittable && !magnetPreview.busy && choice.magnet in magnets &&
                        choice.session == feed.sessions[choice.site] &&
                        feed.downloads.downloadPlan(work.number, choice.site, choice.magnet.uri)?.accepts(choice.confirmation) == true
                    ConfirmMagnet(work.displayNumber ?: work.number.orEmpty(), choice, valid, ::view, {
                        pending = null
                        pick(null)
                    }, fileSelection115) {
                        if (valid && pending === choice) {
                            pending = null
                            showMagnets = false
                            event(DetailUiEvent.SubmitMagnet(choice.site, choice.magnet, choice.confirmation, choice.session))
                        }
                    }
                }
            }
        },
    )
    val photos = when (gallery) {
        DetailGallery.COVER -> covers
        DetailGallery.STILLS -> stills
        null -> emptyList()
    }
    if (photos.isNotEmpty()) GalleryViewer(photos, { gallery = null }, initialPage = initialPage,
        cacheOnly = !work.source.online, onClosedAt = { page ->
            if (gallery == DetailGallery.STILLS && page in stills.indices && page / count != initialPage / count) {
                val index = anchors.stillRow(page, count)
                val layout = list.layoutInfo
                val row = layout.visibleItemsInfo.firstOrNull { it.index == index }
                val top = stillReturnTop(row?.offset, row?.size ?: 0, topPx, layout.viewportEndOffset - layout.afterContentPadding)
                if (top != null) scope.launch { list.scrollToItem(index, -top) }
            }
        })
    if (sheet != null) zoom?.let { SheetViewer(sheet, it) { zoom = null } }
}

private fun safeImage(raw: String) = SessionBoundary.https(raw)?.let(ProviderParser::mediaAllowed) == true

internal fun detailStills(images: List<Stills>) = images.filter { safeImage(it.url) }.distinctBy(Stills::url)
    .map { it.copy(thumbnail = it.thumbnail?.takeIf(::safeImage)) }
