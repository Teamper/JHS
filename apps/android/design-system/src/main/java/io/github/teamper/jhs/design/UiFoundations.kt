package io.github.teamper.jhs.design

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RefreshableList(
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    indicatorTop: Dp = 0.dp,
    content: @Composable BoxScope.() -> Unit,
) {
    val state = rememberPullToRefreshState()
    PullToRefreshBox(isRefreshing = isRefreshing, onRefresh = onRefresh, modifier = modifier, state = state, indicator = {
        PullToRefreshDefaults.Indicator(
            state = state,
            isRefreshing = isRefreshing,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = indicatorTop),
            color = jhsPalette.tint,
            containerColor = jhsPalette.elevated,
        )
    }, content = content)
}

data class PlaceholderAction(val label: String, val onClick: () -> Unit)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StatePlaceholder(
    icon: Glyph,
    title: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    primary: PlaceholderAction? = null,
    secondary: PlaceholderAction? = null,
) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = JhsSpace.md, vertical = JhsSpace.lg),
        verticalArrangement = Arrangement.spacedBy(JhsSpace.xs),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(48.dp).background(jhsPalette.tint.copy(alpha = .09f), CircleShape),
            contentAlignment = Alignment.Center) {
            JhsIcon(icon, Modifier.size(23.dp), color = jhsPalette.accent)
        }
        Text(title, Modifier.semantics { heading() }, color = jhsPalette.text,
            style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        description?.let {
            Text(it, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
        }
        if (primary != null || secondary != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs, Alignment.CenterHorizontally)) {
                primary?.let { action ->
                    Box(Modifier.heightIn(min = 48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = action.onClick),
                        contentAlignment = Alignment.Center) {
                        Text(action.label, Modifier.background(jhsPalette.tint.copy(alpha = .10f), CircleShape)
                            .padding(horizontal = 18.dp, vertical = 8.dp),
                            color = jhsPalette.accent, style = MaterialTheme.typography.titleSmall)
                    }
                }
                secondary?.let { TextAction(it.label, it.onClick, style = MaterialTheme.typography.titleSmall) }
            }
        }
    }
}

@Composable
fun LoadingProgress(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(JhsSpace.md), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = jhsPalette.tint)
    }
}

@Composable
private fun shimmer(): State<Float> = rememberInfiniteTransition(label = "loading placeholder").animateFloat(
    initialValue = -0.6f, targetValue = 1.6f,
    animationSpec = infiniteRepeatable(tween(1400), RepeatMode.Restart), label = "shimmer",
)

private fun Modifier.skeleton(phase: State<Float>, base: Color, highlight: Color, corner: Dp) =
    clip(RoundedCornerShape(corner)).drawBehind {
        val position = size.width * phase.value
        val spread = size.width * .55f
        drawRect(Brush.linearGradient(listOf(base, highlight, base),
            start = Offset(position - spread, 0f), end = Offset(position + spread, size.height)))
    }

internal data class WorkPlaceholder(private val tint: Float, val number: Float, val title: Float, val metadata: Float) {
    fun coverColors(colors: JhsTokens): List<Color> {
        val shade = colors.secondary.copy(alpha = .095f).compositeOver(colors.recessed)
        return listOf(
            colors.tint.copy(alpha = tint).compositeOver(colors.recessed),
            colors.tint.copy(alpha = tint * .5f).compositeOver(shade),
        )
    }
}

private val workPlaceholders = listOf(
    WorkPlaceholder(.085f, .34f, .81f, .46f),
    WorkPlaceholder(.018f, .43f, .66f, .38f),
    WorkPlaceholder(.040f, .29f, .74f, .54f),
    WorkPlaceholder(.075f, .38f, .88f, .41f),
    WorkPlaceholder(.025f, .32f, .69f, .49f),
)

internal fun workPlaceholder(index: Int) = workPlaceholders[index.mod(workPlaceholders.size)]

@Composable
internal fun rememberWorkCardSheen(): State<Float>? {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val scale = rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f
    if (scale <= 0f || lifecycle != Lifecycle.State.RESUMED || !LocalWindowInfo.current.isWindowFocused ||
        LocalGlassInputBlocked.current) return null
    return rememberInfiniteTransition(label = "work wall").animateFloat(
        initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(2100, easing = LinearEasing)), label = "cover sheen",
    )
}

private fun Modifier.coverSheen(phase: State<Float>, compact: Boolean, index: Int, dark: Boolean) = drawWithCache {
    val columns = if (compact) 1 else 2
    val column = if (layoutDirection == LayoutDirection.Ltr) index % columns else columns - 1 - index % columns
    val band = Size(size.width * 1.35f, size.height)
    val light = Color.White.copy(alpha = if (dark) .045f else .25f)
    val clear = light.copy(alpha = 0f)
    val brush = Brush.horizontalGradient(listOf(clear, light, clear), endX = band.width)
    onDrawBehind {
        // One pass across the wall. Only the covers read the clock, during drawing.
        val left = phase.value * (columns * size.width + band.width) - band.width - column * size.width
        translate(left = left) { drawRect(brush, size = band) }
    }
}

@Composable
fun WorkCardSkeleton(
    compact: Boolean, modifier: Modifier = Modifier, index: Int = 0, sheen: State<Float>? = rememberWorkCardSheen(),
) {
    val colors = jhsPalette
    val lines = workPlaceholder(index)
    val status = modifier.fillMaxWidth().semantics { progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate }
    WorkCardLayout(compact, status, index, cover = { frame ->
        Spacer(if (sheen == null) frame else frame.coverSheen(sheen, compact, index, colors.dark))
    }) { area ->
        val type = MaterialTheme.typography
        val density = LocalDensity.current
        val number = maxOf(workActionHeight, with(density) { workNumberStyle.lineHeight.toDp() })
        val title = with(density) { type.titleSmall.lineHeight.toDp() } * (if (compact) 1 else 2)
        val metadata = with(density) { type.labelSmall.lineHeight.toDp() }
        Column(area) {
            Spacer(Modifier.fillMaxWidth(lines.number).height(number).wrapContentHeight()
                .height(7.dp).background(colors.accent.copy(alpha = .10f), CircleShape))
            Spacer(Modifier.fillMaxWidth(lines.title).height(title).wrapContentHeight()
                .height(9.dp).background(colors.text.copy(alpha = .10f), CircleShape))
            Spacer(Modifier.padding(top = workMetadataGap).fillMaxWidth(lines.metadata).height(metadata).wrapContentHeight()
                .height(6.dp).background(colors.secondary.copy(alpha = .09f), CircleShape))
        }
    }
}

@Composable
fun ListRowSkeleton(modifier: Modifier = Modifier) {
    val phase = shimmer()
    val colors = jhsPalette
    Row(modifier.fillMaxWidth().heightIn(min = 60.dp).padding(JhsSpace.xs)
        .semantics { progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
        Box(Modifier.size(36.dp).skeleton(phase, colors.recessed, colors.elevated, JhsSpace.xs))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            Box(Modifier.fillMaxWidth(.60f).height(12.dp).skeleton(phase, colors.recessed, colors.elevated, JhsSpace.xxs))
            Box(Modifier.fillMaxWidth(.40f).height(8.dp).skeleton(phase, colors.recessed, colors.elevated, JhsSpace.xxs))
        }
    }
}

@Composable
fun DetailSkeleton(modifier: Modifier = Modifier) {
    val phase = shimmer()
    val colors = jhsPalette
    Column(modifier.fillMaxWidth().padding(vertical = JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
        Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            repeat(3) {
                Box(Modifier.weight(1f).aspectRatio(1.48f).skeleton(phase, colors.recessed, colors.elevated, JhsSpace.xs))
            }
        }
        ListRowSkeleton()
        ListRowSkeleton()
    }
}

@Composable
fun FormField(
    value: String,
    change: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    singleLine: Boolean = true,
    secret: Boolean = false,
    keyboardType: KeyboardType = if (secret) KeyboardType.Password else KeyboardType.Text,
    imeAction: ImeAction = if (singleLine) ImeAction.Done else ImeAction.Default,
    validate: (String) -> String? = { null },
    onDone: (() -> Unit)? = null,
) {
    var entered by remember { mutableStateOf(false) }
    var revealed by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val issue = validate(value).takeIf { entered || value.isNotBlank() }
    val colors = jhsPalette
    // A filled cell, like the search field. The caret and label show focus instead of an outline.
    TextField(
        value = value,
        onValueChange = { entered = true; change(it) },
        modifier = modifier.fillMaxWidth(),
        label = { Text(label) },
        singleLine = singleLine,
        maxLines = if (singleLine) 1 else 5,
        isError = issue != null,
        supportingText = issue?.let { { Text(it) } },
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = imeAction),
        keyboardActions = KeyboardActions(
            onNext = { focus.moveFocus(FocusDirection.Next) },
            onDone = {
                if (validate(value) == null) {
                    keyboard?.hide()
                    focus.clearFocus()
                    onDone?.invoke()
                } else entered = true
            },
        ),
        visualTransformation = if (secret && !revealed) PasswordVisualTransformation() else VisualTransformation.None,
        trailingIcon = when {
            secret -> {
                { GlyphButton(if (revealed) Glyph.HIDE else Glyph.WATCHED,
                    if (revealed) "隐藏内容" else "显示内容", { revealed = !revealed }) }
            }
            value.isNotEmpty() && singleLine -> {
                { GlyphButton(Glyph.CLOSE, "清空$label", { entered = true; change("") }) }
            }
            else -> null
        },
        shape = MaterialTheme.shapes.medium,
        colors = TextFieldDefaults.colors(
            focusedTextColor = colors.text, unfocusedTextColor = colors.text, errorTextColor = colors.text,
            focusedContainerColor = colors.recessed, unfocusedContainerColor = colors.recessed,
            errorContainerColor = colors.danger.copy(alpha = .08f).compositeOver(colors.recessed),
            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
            errorIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent,
            cursorColor = colors.tint, errorCursorColor = colors.danger,
            focusedLabelColor = colors.accent, unfocusedLabelColor = colors.secondary, errorLabelColor = colors.danger,
            errorSupportingTextColor = colors.danger,
        ),
    )
}
