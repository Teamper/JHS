package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

typealias HomeHeaderSlot = @Composable (
    inset: Dp, search: (@Composable () -> Unit)?, toolbar: @Composable () -> Unit,
) -> Unit

// Outgoing and incoming destinations may coexist during navigation. Only the current
// entry's controls are composed, as siblings of the one GlassRoot recording.
class HomeHeaderHost {
    private data class Rows(
        val inset: Dp, val search: (@Composable () -> Unit)?, val toolbar: @Composable () -> Unit,
    )

    private val entries = mutableStateMapOf<String, State<Rows>>()

    @Composable
    fun slot(id: String): HomeHeaderSlot = remember(this, id) {
        { inset, search, toolbar ->
            val rows = rememberUpdatedState(Rows(inset, search, toolbar))
            DisposableEffect(this, id) {
                entries[id] = rows
                onDispose { if (entries[id] === rows) entries.remove(id) }
            }
        }
    }

    @Composable
    fun Overlay(id: String, firstRow: @Composable ((@Composable () -> Unit)?) -> Unit) {
        // A replacement page can reuse the destination ID. Its controls must not
        // inherit the previous page's sampled layers, focus or active gestures.
        val registration = entries[id] ?: return
        val rows = registration.value
        key(registration) { HomeHeaderRows(rows.inset, { firstRow(rows.search) }, rows.toolbar) }
    }
}

private val rowHeight = 48.dp
private val rowGap = 6.dp
private val topGap = 4.dp
private val contentGap = 10.dp

@Composable
fun HomeHeaderRows(inset: Dp, firstRow: (@Composable () -> Unit)?, secondRow: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
        .padding(top = inset + topGap), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(horizontal = JhsSpace.sm),
            verticalArrangement = Arrangement.spacedBy(rowGap)) {
            firstRow?.let { Box(Modifier.fillMaxWidth().height(rowHeight)) { it() } }
            Box(Modifier.fillMaxWidth().height(rowHeight)) { secondRow() }
        }
    }
}

@Composable
fun HomePage(
    padding: PaddingValues, header: HomeHeaderSlot?, toolbar: @Composable () -> Unit,
    modifier: Modifier = Modifier, search: (@Composable () -> Unit)? = null, content: @Composable (PaddingValues) -> Unit,
) {
    val inset = padding.calculateTopPadding()
    val firstRow = if (header != null || search != null) rowHeight + rowGap else 0.dp
    val clearance = inset + topGap + firstRow + rowHeight + contentGap
    Box(modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))) {
            content(PaddingValues(JhsSpace.sm, clearance, JhsSpace.sm, padding.calculateBottomPadding()))
        }
        // Fade the artwork in the source itself. This has no pointer target and leaves
        // the gap below the controls fully clear, including in solid mode.
        val canvas = jhsPalette.canvas
        val status = (inset + topGap) / clearance
        Spacer(Modifier.fillMaxWidth().height(clearance).background(Brush.verticalGradient(
            0f to canvas.copy(alpha = .95f),
            status to canvas.copy(alpha = .82f),
            (status + (1f - status) * .42f) to canvas.copy(alpha = .25f),
            1f to canvas.copy(alpha = 0f),
        )))
        if (header != null) header(inset, search, toolbar)
        else HomeHeaderRows(inset, search, toolbar)
    }
}
