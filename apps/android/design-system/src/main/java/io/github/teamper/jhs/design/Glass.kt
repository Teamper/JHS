package io.github.teamper.jhs.design

import io.github.teamper.jhs.model.GlassMode
import android.os.Build
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SnackbarData
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kyant.backdrop.Backdrop
import com.kyant.backdrop.backdrops.layerBackdrop
import com.kyant.backdrop.backdrops.rememberLayerBackdrop
import com.kyant.backdrop.drawBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.effects.vibrancy
import com.kyant.backdrop.highlight.Highlight
import top.yukonga.miuix.kmp.basic.Text
import kotlin.math.roundToInt

val LocalJhsBackdrop = staticCompositionLocalOf<Backdrop?> { null }
internal val LocalTransparentGlassChrome = staticCompositionLocalOf { false }

enum class GlassKind { BAR, PILL, SHEET }

internal data class GlassOptics(val blur: Float, val height: Float, val refraction: Float)

internal fun GlassKind.optics(shortSideDp: Float): GlassOptics = when (this) {
    GlassKind.PILL -> GlassOptics(minOf(8f, shortSideDp * .23f), minOf(9f, shortSideDp * .24f), minOf(8f, shortSideDp * .2f))
    GlassKind.BAR -> GlassOptics(minOf(21f, shortSideDp * .36f), minOf(19f, shortSideDp * .33f), minOf(16f, shortSideDp * .29f))
    GlassKind.SHEET -> GlassOptics(minOf(34f, shortSideDp * .4f), minOf(22f, shortSideDp * .25f), minOf(14f, shortSideDp * .18f))
}

internal fun GlassKind.surfaceColor(
    colors: JhsPalette, mode: GlassMode, active: Boolean, hasBackdrop: Boolean,
): Color = when {
    mode == GlassMode.SOLID -> colors.elevated
    this == GlassKind.SHEET -> colors.canvas.copy(alpha = if (colors.dark) .62f else .56f)
    active -> colors.accent.copy(alpha = .08f)
    else -> (if (colors.dark) Color.Black else Color.White).copy(alpha = if (hasBackdrop) .05f else .07f)
}

@Composable
fun GlassRoot(modifier: Modifier = Modifier, surface: @Composable BoxScope.() -> Unit, overlay: @Composable BoxScope.() -> Unit) {
    val backdrop = rememberLayerBackdrop()
    val colors = jhsPalette
    val sheets = remember { SheetHostState() }
    val blocked = sheets.entries.isNotEmpty()
    // Keep backdrop consumers outside the recorded RenderNode.
    CompositionLocalProvider(LocalJhsBackdrop provides null, LocalSheetHost provides sheets) {
        Box(modifier) {
            Box(Modifier.fillMaxSize().suspendPageInput(blocked)
                .layerBackdrop(backdrop).background(colors.canvas), content = surface)
            CompositionLocalProvider(LocalJhsBackdrop provides backdrop) {
                Box(Modifier.matchParentSize().suspendPageInput(blocked), content = overlay)
                SheetOverlayHost(sheets)
            }
        }
    }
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
    val backdrop = LocalJhsBackdrop.current
    val mode = LocalGlassMode.current
    val supportsBackdrop = Build.VERSION.SDK_INT >= 31
    val tint = kind.surfaceColor(colors, mode, active, supportsBackdrop && backdrop != null)
    val effect = if (mode == GlassMode.SOLID) {
        Modifier.clip(shape).background(tint).border(1.dp, colors.hairline, shape)
    } else if (!supportsBackdrop || backdrop == null) {
        Modifier.clip(shape).background(tint)
            .border(.8.dp, Color.White.copy(alpha = if (colors.dark) .2f else .6f), shape)
    } else {
        Modifier.drawBackdrop(
            backdrop = backdrop,
            shape = { shape },
            effects = {
                val measured = size
                if (measured != Size.Unspecified && measured.minDimension > 0f && mode != GlassMode.CLEAR) {
                    val optics = kind.optics(measured.minDimension / density)
                    val refracts = Build.VERSION.SDK_INT >= 33 && mode == GlassMode.AUTO
                    if (refracts) vibrancy()
                    blur(optics.blur.dp.toPx())
                    if (refracts) lens(optics.height.dp.toPx(), optics.refraction.dp.toPx())
                }
            },
            highlight = {
                if (kind == GlassKind.SHEET) Highlight.Plain.copy(width = 1.2.dp, alpha = .9f)
                else Highlight.Plain.copy(width = if (active) 1.15.dp else .7.dp, alpha = if (active) .86f else .57f)
            },
            onDrawSurface = { drawRect(tint) },
        )
    }
    Box(modifier.then(effect)) {
        CompositionLocalProvider(LocalTransparentGlassChrome provides (mode != GlassMode.SOLID && kind != GlassKind.SHEET)) {
            content()
        }
    }
}

enum class DockTab(val label: String) { DISCOVER("发现"), FOLLOW("追新"), LIBRARY("片库"), MINE("我的") }

@Composable
fun LiquidCapsuleBar(selected: DockTab, onSelect: (DockTab) -> Unit, modifier: Modifier = Modifier) {
    val colors = jhsPalette
    val feedback = LocalHapticFeedback.current
    val selection by rememberUpdatedState(onSelect)
    val selectedIndex by rememberUpdatedState(selected.ordinal)
    var drag by remember { mutableStateOf<Float?>(null) }
    var landing by remember { mutableStateOf<Float?>(null) }
    var settle by remember { mutableIntStateOf(0) }
    val position = remember { Animatable(selected.ordinal.toFloat()) }
    LaunchedEffect(selected, drag == null, settle) {
        if (drag != null) return@LaunchedEffect
        landing?.let { position.snapTo(it); landing = null }
        position.animateTo(selected.ordinal.toFloat(), spring(dampingRatio = .69f, stiffness = 410f))
    }
    val inputMode = LocalInputModeManager.current
    LiquidGlassSurface(modifier, kind = GlassKind.BAR) {
        BoxWithConstraints(Modifier.height(61.dp).fillMaxWidth().padding(4.dp)) {
            val width = maxWidth / DockTab.entries.size
            val px = with(LocalDensity.current) { width.toPx() }
            LiquidGlassSurface(
                Modifier.width(width).fillMaxHeight().graphicsLayer { translationX = (drag ?: landing ?: position.value) * px },
                active = true,
            ) {}
            Row(Modifier.fillMaxSize().selectableGroup().pointerInput(px) {
                detectHorizontalDragGestures(
                    onDragStart = { drag = landing ?: position.value },
                    onDragCancel = {
                        landing = drag
                        drag = null
                        settle++
                    },
                    onDragEnd = {
                        val released = requireNotNull(drag)
                        landing = released
                        drag = null
                        settle++
                        val target = released.roundToInt().coerceIn(DockTab.entries.indices)
                        if (target != selectedIndex) {
                            feedback.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            selection(DockTab.entries[target])
                        }
                    },
                ) { change, delta ->
                    change.consume()
                    drag = (requireNotNull(drag) + delta / px).coerceIn(0f, DockTab.entries.lastIndex.toFloat())
                }
            }) {
                for (item in DockTab.entries) {
                    val active = item == selected
                    var focused by remember { mutableStateOf(false) }
                    val focusOutline = if (focused && inputMode.inputMode == InputMode.Keyboard) {
                        Modifier.border(1.dp, colors.accent, RoundedCornerShape(50))
                    } else Modifier
                    Column(
                        Modifier.weight(1f).fillMaxHeight().then(focusOutline).onFocusChanged { focused = it.isFocused }
                            .selectable(active, interactionSource = null, indication = null, role = Role.Tab, onClick = {
                            if (!active) {
                                feedback.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                selection(item)
                            }
                        }), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                    ) {
                        val ink = if (active) colors.accent else colors.text
                        DockIcon(item, ink)
                        Text(item.label, color = ink, fontSize = 12.sp,
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
private fun DockIcon(tab: DockTab, color: Color) {
    Canvas(Modifier.size(23.dp).padding(2.dp)) {
        val x = size.width
        val y = size.height
        val stroke = 1.7.dp.toPx()
        when (tab) {
            DockTab.DISCOVER -> {
                drawCircle(color, x * .45f, style = Stroke(stroke))
                val north = Path().apply {
                    moveTo(x * .69f, y * .29f); lineTo(x * .38f, y * .41f)
                    lineTo(x * .30f, y * .72f); lineTo(x * .60f, y * .61f); close()
                }
                drawPath(north, color)
            }
            DockTab.FOLLOW -> {
                val bolt = Path().apply {
                    moveTo(x * .55f, y * .03f); lineTo(x * .16f, y * .57f)
                    lineTo(x * .49f, y * .57f); lineTo(x * .43f, y * .95f)
                    lineTo(x * .85f, y * .40f); lineTo(x * .54f, y * .40f); close()
                }
                drawPath(bolt, color, style = Stroke(stroke))
            }
            DockTab.LIBRARY -> {
                for (index in 0..2) {
                    val left = (.12f + index * .28f) * x
                    drawRoundRect(color, Offset(left, y * .14f), Size(x * .19f, y * .73f),
                        androidx.compose.ui.geometry.CornerRadius(x * .04f), style = Stroke(stroke))
                }
            }
            DockTab.MINE -> {
                drawCircle(color, x * .20f, center = Offset(x * .5f, y * .29f), style = Stroke(stroke))
                drawArc(color, 190f, 160f, false, Offset(x * .08f, y * .58f), Size(x * .84f, y * .61f),
                    style = Stroke(stroke, cap = StrokeCap.Round))
            }
        }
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
