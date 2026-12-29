package io.github.teamper.jhs.design

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SnackbarData
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.kyant.backdrop.Backdrop
import com.kyant.backdrop.backdrops.layerBackdrop
import com.kyant.backdrop.backdrops.rememberLayerBackdrop
import com.kyant.backdrop.drawPlainBackdrop
import com.kyant.backdrop.isRenderEffectSupported
import com.kyant.backdrop.isRuntimeShaderSupported
import io.github.teamper.jhs.model.GlassMode

internal val LocalJhsBackdrop = compositionLocalOf<Backdrop?> { null }
private val LocalRecordingHost = compositionLocalOf<SheetHostState?> { null }
internal val LocalGlassInputBlocked = compositionLocalOf { false }
internal val LocalTransparentGlassChrome = staticCompositionLocalOf { false }

enum class GlassKind { BAR, PILL, SHEET }

@Composable
fun GlassRoot(modifier: Modifier = Modifier, surface: @Composable BoxScope.() -> Unit, overlay: @Composable BoxScope.() -> Unit) {
    val colors = jhsPalette
    val mode = LocalGlassMode.current
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    // Clear glass uses the actual scene beneath its tint, without a second recording.
    val capture = (mode == GlassMode.AUTO || mode == GlassMode.BLUR) &&
        isRenderEffectSupported() && lifecycle == Lifecycle.State.RESUMED && LocalView.current.isHardwareAccelerated
    val page = if (capture) rememberGraphicsLayer() else null
    val backdrop = if (page != null) rememberLayerBackdrop(onDraw = remember(page) { { drawLayer(page) } }) else null
    val recording = if (page != null && backdrop != null) Modifier.layerBackdrop(backdrop).recordOnce(page) else Modifier
    // A detail page can itself be part of the outer recording. Its controls have their
    // own backdrop, but its sheets must be drawn *outside* that recording by the owner.
    val owner = LocalRecordingHost.current
    val sheets = owner ?: remember { SheetHostState() }
    val parentBlocked = LocalGlassInputBlocked.current
    val blocked = parentBlocked || sheets.entries.isNotEmpty()
    // Keep backdrop consumers outside the recorded RenderNode.
    CompositionLocalProvider(
        LocalJhsBackdrop provides null,
        LocalSheetHost provides sheets,
        LocalRecordingHost provides sheets,
        LocalGlassInputBlocked provides blocked,
    ) {
        Box(modifier) {
            Box(Modifier.fillMaxSize().suspendPageInput(blocked)
                .then(recording).background(colors.canvas), content = surface)
            CompositionLocalProvider(LocalJhsBackdrop provides backdrop) {
                Box(Modifier.matchParentSize().suspendPageInput(blocked), content = overlay)
                if (owner == null) SheetOverlayHost(sheets, parentBlocked)
            }
        }
    }
}

// layerBackdrop draws its content for the screen and again for the sample. Record the page tree
// once and let both passes, including those of nested roots, replay the same display list.
private fun Modifier.recordOnce(page: GraphicsLayer) = drawWithContent {
    page.record { this@drawWithContent.drawContent() }
    drawLayer(page)
}

@Composable
fun LiquidGlassSurface(
    modifier: Modifier = Modifier,
    shape: RoundedCornerShape = RoundedCornerShape(50),
    active: Boolean = false,
    kind: GlassKind = GlassKind.PILL,
    content: @Composable BoxScope.() -> Unit,
) {
    val colors = jhsPalette
    val mode = LocalGlassMode.current
    val backdrop = LocalJhsBackdrop.current.takeIf { mode == GlassMode.AUTO || mode == GlassMode.BLUR }
    val adaptive = mode == GlassMode.AUTO && backdrop != null && isRuntimeShaderSupported()
    val tint = kind.surfaceColor(colors, mode, active, backdrop != null, adaptive)
    val elevation = when (kind) {
        GlassKind.PILL -> 1.dp
        GlassKind.BAR -> 1.5.dp
        GlassKind.SHEET -> 3.dp
    }
    val shadow = Shadow(
        radius = elevation * 3.5f,
        offset = DpOffset(0.dp, elevation),
        color = if (colors.dark) Color.Black.copy(alpha = .20f) else Color(0xFF14141E).copy(alpha = .075f),
    )
    val effect = if (backdrop == null) {
        Modifier.background(tint)
    } else {
        Modifier.drawPlainBackdrop(
            backdrop = backdrop,
            shape = { shape },
            effects = { glassMaterial(kind, shape, colors.dark, adaptive) },
            // The recorded page can end inside a moving sheet or be unplaced on its first frame.
            onDrawBackdrop = { drawRect(if (kind == GlassKind.SHEET) colors.elevated else colors.canvas); it() },
            onDrawSurface = { drawRect(tint) },
        )
    }
    Box(modifier.dropShadow(shape, shadow).clip(shape)) {
        // Switching capture on or replacing its source needs a fresh sampling layer.
        // Keep focus, scroll state and running gestures in the unkeyed content.
        key(backdrop) {
            Spacer(Modifier.matchParentSize().then(effect).glassRim(shape, colors.dark))
        }
        CompositionLocalProvider(LocalTransparentGlassChrome provides (mode != GlassMode.SOLID && kind != GlassKind.SHEET)) {
            content()
        }
    }
}

enum class DockTab(val label: String) { DISCOVER("发现"), LIBRARY("片库") }

private val dockMargin = 10.dp
internal val dockHeight = 60.dp
val MainDockClearance = dockMargin + dockHeight + JhsSpace.sm

internal fun JhsTokens.dockInk(active: Boolean): Color {
    if (!active) return lerp(secondary, text, .62f)
    if (!dark) return lerp(accent, Color.Black, .28f)
    // Muted system accents need a little more lift over the brightest pressed BAR.
    return lerp(accent, Color.White, if (contrast(accent, canvas) < 7.5) .68f else .58f)
}

@Composable
fun BottomBar(selected: DockTab, onSelect: (DockTab) -> Unit, modifier: Modifier = Modifier, scrolling: Boolean = false) {
    val solid = LocalGlassMode.current == GlassMode.SOLID
    val scale by animateFloatAsState(if (scrolling && !solid) .985f else 1f,
        tween(180), label = "dock-scroll")
    Box(modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = dockMargin),
        contentAlignment = Alignment.BottomCenter) {
        LiquidTabs(DockTab.entries, selected, DockTab::label, onSelect,
            Modifier.width(200.dp).graphicsLayer {
                scaleX = scale
                scaleY = scale
            }, TabStyle.Dock, DockTab::glyph)
    }
}

@Composable
fun GlassSnackbar(data: SnackbarData) {
    LiquidGlassSurface(Modifier.fillMaxWidth(), RoundedCornerShape(22.dp)) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(data.visuals.message, Modifier.weight(1f).padding(end = 8.dp, top = 8.dp, bottom = 8.dp), color = jhsPalette.text)
            data.visuals.actionLabel?.let { Pill(it, data::performAction, compact = true, active = true) }
        }
    }
}
