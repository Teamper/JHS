package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.Status

@Composable
fun PrimaryActionButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val colors = jhsPalette
    Box(modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(MaterialTheme.shapes.medium)
        .background(if (enabled) colors.accent else colors.recessed)
        .clickable(enabled, role = Role.Button, onClick = onClick).padding(horizontal = JhsSpace.sm),
        contentAlignment = Alignment.Center) {
        Text(label, color = if (enabled) colors.onAccent else colors.secondary, style = MaterialTheme.typography.labelLarge,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun IconAction(icon: Glyph, label: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    enabled: Boolean = true, color: Color = jhsPalette.text, background: Color = Color.Transparent) {
    Box(modifier.size(48.dp).clip(MaterialTheme.shapes.medium).background(background)
        .clickable(enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        JhsIcon(icon, Modifier.size(22.dp), if (enabled) color else jhsPalette.secondary, description = label)
    }
}

@Composable
fun TextAction(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    icon: Glyph? = null, color: Color = jhsPalette.accent, style: TextStyle = MaterialTheme.typography.labelLarge) {
    val ink = if (enabled) color else jhsPalette.secondary
    Row(modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(MaterialTheme.shapes.medium)
        .clickable(enabled, role = Role.Button, onClick = onClick), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs, Alignment.CenterHorizontally)) {
        if (icon != null) JhsIcon(icon, Modifier.size(17.dp), ink)
        Text(label, color = ink, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal fun JhsTokens.glassToggleInk(checked: Boolean) =
    if (checked) lerp(accent, text, if (dark) .70f else .65f) else dockInk(false)

@Composable
fun StatusToggle(status: Status, checked: Boolean, onToggle: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val ink = when {
        LocalTransparentGlassChrome.current -> jhsPalette.glassToggleInk(checked)
        checked -> jhsPalette.accent
        else -> jhsPalette.secondary
    }
    Column(modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(MaterialTheme.shapes.medium)
        .toggleable(checked, enabled, role = Role.Checkbox, onValueChange = { onToggle() }),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            JhsIcon(status.glyph(), color = ink)
            if (checked) JhsIcon(Glyph.CHECK, Modifier.size(13.dp), color = ink)
        }
        Text(status.label, color = ink, style = MaterialTheme.typography.labelSmall, maxLines = 1)
    }
}
