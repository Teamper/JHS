package io.github.teamper.jhs.design

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Badge
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Choose a complete prompt within the space left by the icon and the user's font size.
@Composable
fun HomeSearchPrompt(full: String, short: String, style: TextStyle) {
    BoxWithConstraints {
        val measure = rememberTextMeasurer()
        val width = constraints.maxWidth
        fun fits(label: String) = measure.measure(label, style, softWrap = false, maxLines = 1).size.width <= width
        val prompt = when {
            fits(full) -> full
            fits(short) -> short
            fits("搜索") -> "搜索"
            else -> return@BoxWithConstraints
        }
        Text(prompt, style = style, color = jhsPalette.text, maxLines = 1, softWrap = false)
    }
}

@Composable
fun HomePill(
    label: String, onClick: () -> Unit, modifier: Modifier = Modifier, horizontalInset: Dp = 0.dp,
    content: @Composable BoxScope.() -> Unit,
) {
    val gestures = remember { MutableInteractionSource() }
    val pressed by gestures.collectIsPressedAsState()
    val focused by gestures.collectIsFocusedAsState()
    val scale by animateFloatAsState(if (pressed) .95f else 1f,
        spring(dampingRatio = .84f, stiffness = 750f), label = "home-press")
    Box(modifier.height(48.dp).semantics { contentDescription = label }
        .clickable(interactionSource = gestures, indication = null, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center) {
        LiquidGlassSurface(Modifier.padding(horizontal = horizontalInset).fillMaxWidth().height(42.dp).graphicsLayer {
            scaleX = scale
            scaleY = scale
        }, active = focused, content = content)
    }
}

@Composable
fun HomeIconButton(
    icon: Glyph, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = jhsPalette.text,
) {
    HomePill(label, onClick, modifier.width(48.dp), horizontalInset = 3.dp) {
        JhsIcon(icon, Modifier.align(Alignment.Center).size(21.dp), color)
    }
}

@Composable
fun HomeFilterButton(count: Int, onClick: () -> Unit, label: String = "筛选") {
    val colors = jhsPalette
    Box {
        HomeIconButton(Glyph.FILTER, label, onClick, Modifier.semantics {
            if (count > 0) stateDescription = "已启用 " + count + " 项条件"
        })
        if (count > 0) Badge(Modifier.align(Alignment.TopEnd).border(1.dp, colors.canvas, CircleShape),
            containerColor = colors.accent, contentColor = colors.onAccent) {
            Text(count.toString(), Modifier.testTag("filter-badge"))
        }
    }
}
