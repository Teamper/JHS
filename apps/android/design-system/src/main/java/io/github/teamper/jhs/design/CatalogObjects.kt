package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.Actor

@Composable
fun <T> SegmentedTabs(
    values: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit, modifier: Modifier = Modifier,
) {
    SingleChoiceSegmentedButtonRow(modifier) {
        values.forEachIndexed { index, value ->
            SegmentedButton(
                selected = value == selected,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(index, values.size),
                icon = {},
            ) {
                Text(label(value), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
fun FilterButton(count: Int, action: () -> Unit, label: String = "筛选") {
    BadgedBox(badge = {
        if (count > 0) Badge(containerColor = jhsPalette.accent, contentColor = jhsPalette.onAccent) { Text(count.toString()) }
    }) {
        GlyphButton(Glyph.FILTER, label, action, Modifier.semantics {
            if (count > 0) stateDescription = "已启用 " + count + " 项条件"
        })
    }
}

@Composable
fun StatusBadge(label: String, color: Color = jhsPalette.secondary, modifier: Modifier = Modifier) {
    Text(label, modifier.clip(CircleShape).background(color.copy(alpha = .10f))
        .padding(horizontal = JhsSpace.xs, vertical = JhsSpace.xxs),
        color = color, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
fun ActorAvatar(actor: Actor, modifier: Modifier = Modifier) {
    Box(modifier.clip(CircleShape).background(jhsPalette.recessed), contentAlignment = Alignment.Center) {
        Text(actor.name.trim().take(1), style = MaterialTheme.typography.titleMedium, color = jhsPalette.accent)
        if (actor.cover != null) Artwork(actor.cover, Modifier.matchParentSize(), showStatus = false,
            cacheOnly = !actor.source.online, transparentPlaceholder = true, fade = true)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ActorCard(actor: Actor, open: () -> Unit, pending: Int = 0) {
    Surface(onClick = open, modifier = Modifier.fillMaxWidth(), color = jhsPalette.surface,
        shape = MaterialTheme.shapes.large) {
        Row(Modifier.padding(JhsSpace.sm), horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm),
            verticalAlignment = Alignment.CenterVertically) {
            ActorAvatar(actor, Modifier.size(48.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                Text(actor.name, style = MaterialTheme.typography.titleMedium, color = jhsPalette.text)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xxs), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                    StatusBadge(actor.source.label)
                    actor.classification?.let { StatusBadge(it) }
                    actor.heightCm?.let { StatusBadge("$it cm") }
                    actor.cup?.let { StatusBadge(it) }
                }
            }
            if (pending > 0) StatusBadge("$pending 部待处理", jhsPalette.accent)
            JhsIcon(Glyph.CHEVRON, Modifier.size(16.dp))
        }
    }
}
