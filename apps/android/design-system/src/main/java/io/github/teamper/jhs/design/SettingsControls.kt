package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

@Composable
fun SettingIcon(icon: Glyph) {
    val tone = when (icon) {
        Glyph.PALETTE, Glyph.STAR, Glyph.SCHEDULE -> Color(0xFFB65C0D)
        Glyph.LAYERS, Glyph.TRANSLATE, Glyph.SUBTITLES, Glyph.COPY -> Color(0xFF7854CF)
        Glyph.LOCK, Glyph.HIDE, Glyph.BLOCK, Glyph.ERROR -> Color(0xFFDC405A)
        Glyph.REFRESH, Glyph.DOWNLOAD, Glyph.CHECK, Glyph.WATCHED -> Color(0xFF188654)
        Glyph.PHOTO, Glyph.PLAY, Glyph.LIBRARY, Glyph.BACKUP -> Color(0xFF087E96)
        Glyph.SETTINGS, Glyph.HISTORY, Glyph.DIAGNOSTICS -> Color(0xFF686875)
        else -> jhsPalette.tint
    }
    val ink = if (contrast(tone, Color.White) >= 3.0) Color.White else Color.Black
    Box(Modifier.size(28.dp).background(tone, RoundedCornerShape(7.dp)), contentAlignment = Alignment.Center) {
        JhsIcon(icon, Modifier.size(17.dp), ink)
    }
}

private val LocalGroupedRows = staticCompositionLocalOf { false }
private val separator = .5.dp
private val cellPadding = 14.dp

@Composable
private fun SettingsCell(
    title: String, icon: Glyph?, detail: String?, modifier: Modifier,
    trailing: @Composable RowScope.() -> Unit,
) {
    val colors = jhsPalette
    val grouped = LocalGroupedRows.current
    val inset = if (icon == null) cellPadding else 52.dp
    Row(Modifier.fillMaxWidth().drawBehind {
        val stroke = separator.toPx().coerceAtLeast(1f)
        // The group clips the last separator. Adjacent cells leave a half-point gap.
        val y = if (grouped) size.height + stroke / 2 else size.height - stroke / 2
        val start = if (layoutDirection == LayoutDirection.Ltr) inset.toPx() else 0f
        val end = if (layoutDirection == LayoutDirection.Ltr) size.width else size.width - inset.toPx()
        drawLine(colors.hairline, Offset(start, y), Offset(end, y), stroke)
    }.then(modifier).heightIn(min = 48.dp).padding(horizontal = cellPadding, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        icon?.let { SettingIcon(it) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, color = colors.text, style = MaterialTheme.typography.bodyLarge)
            detail?.let { Text(it, color = colors.secondary, style = MaterialTheme.typography.bodySmall) }
        }
        trailing()
    }
}

@Composable
fun SettingRow(title: String, value: String? = null, onClick: (() -> Unit)? = null, icon: Glyph? = null,
               checked: Boolean = false, detail: String? = null, trailing: @Composable RowScope.() -> Unit = {}) {
    val modifier = if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier
    SettingsCell(title, icon, detail, modifier) {
        value?.let { Text(it, Modifier.widthIn(max = 132.dp), color = jhsPalette.secondary,
            style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        trailing()
        if (checked) JhsIcon(Glyph.CHECK, color = jhsPalette.accent, description = "已选中")
        else if (onClick != null) JhsIcon(Glyph.CHEVRON, Modifier.size(14.dp), jhsPalette.secondary.copy(alpha = .65f))
    }
}

@Composable
fun ToggleRow(title: String, active: Boolean, icon: Glyph? = null, change: (Boolean) -> Unit) =
    ToggleRow(title, active, icon, null, change)

@Composable
fun ToggleRow(title: String, active: Boolean, icon: Glyph?, detail: String?, change: (Boolean) -> Unit) {
    val motion = remember(title) { SwitchMotion(active) }
    val input = Modifier.switchInput(motion, active, enabled = true, endInset = cellPadding, change = change)
    SettingsCell(title, icon, detail, input) {
        SwitchFace(motion, active, enabled = true)
    }
}

@Composable
fun Group(title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        title?.let {
            Text(it, Modifier.padding(horizontal = 14.dp).semantics { heading() },
                color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        }
        CompositionLocalProvider(LocalGroupedRows provides true) {
            Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.large).background(jhsPalette.surface),
                verticalArrangement = Arrangement.spacedBy(separator), content = content)
        }
    }
}
