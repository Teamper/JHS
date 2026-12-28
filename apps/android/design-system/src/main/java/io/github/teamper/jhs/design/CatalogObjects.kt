package io.github.teamper.jhs.design

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Badge
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.model.Actor

@Composable
fun <T> SegmentedTabs(
    values: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit, modifier: Modifier = Modifier,
) {
    LiquidTabs(values, selected, label, onSelect, modifier, TabStyle.Segment)
}

@Composable
fun FilterButton(count: Int, action: () -> Unit, label: String = "筛选") {
    Box(Modifier.size(48.dp)) {
        GlyphButton(Glyph.FILTER, label, action, Modifier.semantics {
            if (count > 0) stateDescription = "已启用 " + count + " 项条件"
        })
        if (count > 0) Badge(Modifier.align(Alignment.TopEnd).padding(top = 1.dp, end = 1.dp),
            containerColor = jhsPalette.accent, contentColor = jhsPalette.onAccent) {
            Text(count.toString(), style = MaterialTheme.typography.labelSmall)
        }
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
            cacheOnly = !actor.source.online, transparentPlaceholder = true)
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

@Composable
fun FilterChoice(label: String, selected: Boolean, compact: Boolean = false, choose: () -> Unit) {
    val colors = jhsPalette
    val fill by animateColorAsState(if (selected) colors.tint.copy(alpha = .11f) else colors.recessed, label = "filter-fill")
    Box(Modifier.heightIn(min = if (compact) 44.dp else 42.dp).clip(CircleShape).selectable(selected, role = Role.Button, onClick = choose),
        contentAlignment = Alignment.Center) {
        Text(label, Modifier.widthIn(min = 36.dp).background(fill, CircleShape).padding(horizontal = if (compact) 7.dp else 11.dp, vertical = 6.dp),
            color = if (selected) colors.accent else colors.secondary, style = MaterialTheme.typography.titleSmall,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
