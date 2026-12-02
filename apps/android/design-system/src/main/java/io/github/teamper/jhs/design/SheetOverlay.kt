package io.github.teamper.jhs.design

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

fun Modifier.suspendPageInput(blocked: Boolean): Modifier {
    val focus = Modifier.focusProperties {
        onEnter = { if (blocked) cancelFocusChange() }
    }.focusGroup()
    return if (!blocked) then(focus) else then(focus)
        .clearAndSetSemantics { hideFromAccessibility() }
        .pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
            }
        }
}

internal class SheetEntry(
    val dismiss: State<() -> Unit>,
    val content: State<@Composable ColumnScope.() -> Unit>,
) {
    val visibility = MutableTransitionState(false).apply { targetState = true }
}

internal class SheetHostState {
    val entries = mutableStateListOf<SheetEntry>()
}

internal val LocalSheetHost = staticCompositionLocalOf<SheetHostState> { error("GlassSheet requires GlassRoot") }

@Composable
fun GlassSheet(onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val host = LocalSheetHost.current
    val dismissState = rememberUpdatedState(onDismiss)
    val bodyState = rememberUpdatedState(content)
    DisposableEffect(host) {
        val entry = SheetEntry(dismissState, bodyState)
        host.entries.add(entry)
        onDispose { entry.visibility.targetState = false }
    }
}

@Composable
internal fun SheetOverlayHost(host: SheetHostState) {
    val current = host.entries.lastOrNull { it.visibility.targetState }
    val intercepting = host.entries.isNotEmpty()
    val focus = LocalFocusManager.current
    BackHandler(intercepting) { current?.dismiss?.value?.invoke() }
    LaunchedEffect(current) { if (current != null) focus.clearFocus(force = true) }

    for (entry in host.entries) key(entry) {
        val transition = entry.visibility
        val interactive = current === entry
        if (!transition.currentState && !transition.targetState && transition.isIdle) {
            SideEffect { host.entries.remove(entry) }
        }
        AnimatedVisibility(transition, Modifier.fillMaxSize(), enter = EnterTransition.None, exit = ExitTransition.None) {
            val dismiss = { entry.dismiss.value() }
            Box(Modifier.fillMaxSize().suspendPageInput(!interactive)) {
                Box(Modifier.matchParentSize().animateEnterExit(fadeIn(), fadeOut()).background(Color.Black.copy(alpha = .32f))
                    .focusProperties { canFocus = false }
                    .semantics { contentDescription = "关闭底部面板" }
                    .clickable(interactionSource = null, indication = null, enabled = interactive, onClick = dismiss))
                Box(Modifier.fillMaxSize().statusBarsPadding(), contentAlignment = Alignment.BottomCenter) {
                    SheetBody(entry, interactive, dismiss, Modifier.animateEnterExit(
                        enter = slideInVertically(spring(stiffness = 390f)) { it },
                        exit = slideOutVertically(spring(stiffness = 510f)) { it },
                    ))
                }
            }
        }
    }
}

@Composable
private fun SheetBody(entry: SheetEntry, interactive: Boolean, close: () -> Unit, modifier: Modifier) {
    val limit = with(LocalDensity.current) { 72.dp.toPx() }
    var drag by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    val offset by animateFloatAsState(drag, if (dragging || !interactive) snap() else spring(), label = "sheet-drag")
    val dragState = rememberDraggableState { drag = (drag + it).coerceAtLeast(0f) }
    LiquidGlassSurface(
        modifier.widthIn(max = 640.dp).fillMaxWidth().offset { IntOffset(0, offset.roundToInt()) }
            .testTag("jhs-sheet")
            .semantics { paneTitle = "底部面板"; dismiss { if (interactive) close(); interactive } }
            .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } },
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        kind = GlassKind.SHEET,
    ) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding()) {
            Box(
                Modifier.fillMaxWidth().height(36.dp).testTag("jhs-sheet-handle")
                    .draggable(dragState, Orientation.Vertical, enabled = interactive,
                    onDragStarted = { dragging = true },
                    onDragStopped = { velocity ->
                        if (drag >= limit || (drag > limit / 4 && velocity >= limit * 12)) close() else drag = 0f
                        dragging = false
                    }),
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.size(34.dp, 4.dp).background(jhsPalette.secondary, RoundedCornerShape(50)))
            }
            Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 16.dp), content = entry.content.value)
        }
    }
}
