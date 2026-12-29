package io.github.teamper.jhs.detail

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.SheetPolicy
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.SheetSource
import kotlinx.coroutines.flow.Flow

internal fun previewTarget(work: Work, preferences: Preferences, policy: SheetPolicy): DetailSheet.Target {
    val number = work.searchNumber()
    val sources = if (number == null) emptyList() else SheetSource.entries.filter {
        it.name !in policy.disabled && it.name !in preferences.disabledSheets
    }
    return DetailSheet.Target(number, sources, preferences.dataSaver || policy.manual || !work.source.online)
}

@Composable
fun QuickLongPreview(
    work: Work, preferences: Preferences, policies: Flow<SheetPolicy>, loader: SheetLoader,
    foreground: Boolean, downloads: List<DownloadReceipt>, panelOpen: Boolean, snackbar: SnackbarHostState,
    favorite: suspend (Boolean) -> Unit, resource: (DetailAction) -> Unit, openTask: (DownloadReceipt) -> Unit,
    dismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val sheet = remember(work.key, loader) { DetailSheet(scope, initiallyNearby = true, load = loader::load) }
    val policy by policies.collectAsStateWithLifecycle(initialValue = null)
    val state by sheet.state.collectAsStateWithLifecycle()
    DisposableEffect(sheet) { onDispose { sheet.close() } }
    val target = policy?.let { previewTarget(work, preferences, it) }
    LaunchedEffect(sheet, target, foreground) {
        if (target == null) sheet.pause() else sheet.configure(target, foreground)
    }
    val image = state.image
    var zoom by remember(image) { mutableStateOf<Float?>(null) }
    val list = key(image) { rememberLazyListState() }
    var choosing by remember(work.key, foreground) { mutableStateOf(false) }
    val tasks = remember(downloads, work.number, work.eligible, work.magnets) { work.previewTasks(downloads) }
    val covered = panelOpen || choosing || zoom != null
    val available = inMediaLibrary(work, foreground, paused = covered)
    BackHandler(foreground && !covered, dismiss)
    // Stay in the page's GlassRoot so its resource sheet can cover the preview without replacing the image.
    Box(Modifier.fillMaxSize().suspendPageInput(!foreground)) {
        Surface(Modifier.fillMaxSize(), color = jhsPalette.canvas) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).testTag("quick-long-preview"),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(start = JhsSpace.md, end = JhsSpace.xs),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                    SectionTitle("长缩略图")
                    Text(work.displayNumber ?: work.number.orEmpty(), Modifier.weight(1f), maxLines = 1,
                        color = jhsPalette.secondary, overflow = TextOverflow.Ellipsis)
                    IconAction(Glyph.CLOSE, "关闭长缩略图", dismiss)
                }
                val frame = Modifier.widthIn(max = 720.dp).fillMaxWidth()
                SheetHeader(state, frame.padding(horizontal = JhsSpace.md), policy == null) { event ->
                    if (foreground && event is DetailUiEvent.LoadSheet) sheet.request(event.source, event.refresh)
                }
                Box(frame.weight(1f)) {
                    if (image != null && foreground) key(image) {
                        LazyColumn(Modifier.fillMaxSize().testTag("quick-long-list"), state = list,
                            contentPadding = PaddingValues(bottom = JhsSpace.md)) {
                            items(image.rows, key = { it.first }) { row ->
                                SheetTile(image, row, { zoom = it }, { sheet.failed(image) })
                            }
                        }
                    }
                    if (foreground && !covered) SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter)
                        .padding(horizontal = JhsSpace.md, vertical = JhsSpace.xs), snackbar = { GlassSnackbar(it) })
                }
                PreviewActions(work, tasks, available, foreground && !covered, favorite, resource) {
                    val single = tasks.singleOrNull()
                    if (single != null) openTask(single) else choosing = true
                }
            }
        }
    }
    if (choosing) {
        PreviewTaskSheet(tasks, { choosing = false }) { receipt ->
            if (choosing && foreground) {
                choosing = false
                openTask(receipt)
            }
        }
    }
    if (foreground && image != null) {
        zoom?.let { SheetViewer(image, it) { zoom = null } }
    }
}
