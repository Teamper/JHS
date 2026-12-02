package io.github.teamper.jhs.design

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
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
import androidx.compose.ui.unit.dp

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
            color = jhsPalette.accent,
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
        JhsIcon(icon, Modifier.size(32.dp), color = jhsPalette.accent)
        Text(title, Modifier.semantics { heading() }, color = jhsPalette.text,
            style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        description?.let {
            Text(it, color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        }
        if (primary != null || secondary != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs, Alignment.CenterHorizontally)) {
                primary?.let { Button(onClick = it.onClick) { Text(it.label) } }
                secondary?.let { OutlinedButton(onClick = it.onClick) { Text(it.label) } }
            }
        }
    }
}

@Composable
fun LoadingProgress(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(JhsSpace.md), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = jhsPalette.accent)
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

@Composable
fun WorkCardSkeleton(compact: Boolean, modifier: Modifier = Modifier) {
    val colors = jhsPalette
    val phase = shimmer()
    val base = colors.recessed
    val highlight = colors.elevated
    val status = modifier.fillMaxWidth().semantics { progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate }
    val captions: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            Box(Modifier.fillMaxWidth(.45f).height(10.dp).skeleton(phase, base, highlight, JhsSpace.xxs))
            Box(Modifier.fillMaxWidth(.92f).height(14.dp).skeleton(phase, base, highlight, JhsSpace.xxs))
            Box(Modifier.fillMaxWidth(.64f).height(10.dp).skeleton(phase, base, highlight, JhsSpace.xxs))
        }
    }
    if (compact) {
        Row(status.padding(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            Box(Modifier.width(100.dp).aspectRatio(1.48f).skeleton(phase, base, highlight, JhsSpace.xs))
            Box(Modifier.weight(1f)) { captions() }
        }
    } else {
        Column(status) {
            Box(Modifier.fillMaxWidth().aspectRatio(1.48f).skeleton(phase, base, highlight, JhsSpace.sm))
            Box(Modifier.padding(JhsSpace.xs)) { captions() }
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
    OutlinedTextField(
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
        shape = MaterialTheme.shapes.large,
    )
}
