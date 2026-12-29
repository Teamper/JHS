package io.github.teamper.jhs.detail

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onVisibilityChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*

private fun Char.numberSeparator() = isWhitespace() || category == CharCategory.DASH_PUNCTUATION

// Match only the leading code. Leave the original spelling and punctuation of the rest of the title intact.
internal fun detailTitle(title: String, number: String?): String {
    val code = number?.filterNot { it.numberSeparator() }?.takeIf { it.isNotEmpty() } ?: return title
    var index = title.indexOfFirst { !it.isWhitespace() }
    if (index < 0) return title
    for (char in code) {
        while (index < title.length && title[index].numberSeparator()) index++
        if (index == title.length || !title[index].equals(char, ignoreCase = true)) return title
        index++
    }
    // Do not strip ABC-123 from ABC-1234 or ABC-123A. Japanese and Chinese can follow without a space.
    if (title.getOrNull(index)?.let { it.isDigit() || it in 'a'..'z' || it in 'A'..'Z' } == true) return title
    return title.substring(index).trimStart { it.numberSeparator() || it in ":：|｜·" }
}

@Composable
internal fun DetailMetadata(
    work: Work, translation: TitleTranslation?, showOriginal: Boolean, retry: () -> Unit, configure: () -> Unit,
    copy: (String) -> Unit, showActor: (Actor) -> Unit, action: (DetailAction) -> Unit,
    followed: Set<String>?, event: (DetailUiEvent) -> Unit,
) {
    val colors = jhsPalette
    val type = MaterialTheme.typography
    val number = work.displayNumber ?: work.number
    val title = remember(work.title, number) { detailTitle(work.title, number) }
    val translated = remember(translation?.text, number, title) {
        translation?.text?.let { detailTitle(it, number) }?.takeIf { it.isNotBlank() && it != title }
    }
    var original by remember(work.key, title, translated) { mutableStateOf(false) }
    var expanded by rememberSaveable(work.key) { mutableStateOf(false) }
    var details by rememberSaveable(work.key) { mutableStateOf(false) }
    var visible by remember { mutableStateOf(false) }
    val available = inMediaLibrary(work, visible)
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).onVisibilityChanged(minDurationMs = 100, minFractionVisible = .2f) {
        visible = it
    }.horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (number != null) {
            Box(Modifier.height(48.dp).testTag("detail-number").clip(MaterialTheme.shapes.medium)
                .clickable(role = Role.Button, onClickLabel = "复制番号") { copy(number) }, contentAlignment = Alignment.Center) {
                Text(number, Modifier.background(colors.accent.copy(alpha = .09f), CircleShape)
                    .padding(horizontal = 9.dp, vertical = 4.dp), color = colors.accent,
                    style = type.labelSmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.5.sp,
                        lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp), maxLines = 1)
            }
        }
        if (available) Box(Modifier.heightIn(min = 48.dp).testTag("detail-open-media").clip(CircleShape)
            .clickable(role = Role.Button, onClickLabel = "打开已有视频") { action(DetailAction.MEDIA) },
            contentAlignment = Alignment.Center) {
            StatusBadge("库内已有", colors.success)
        }
        val badge = type.labelSmall.copy(fontSize = 11.5.sp, lineHeight = 16.sp, letterSpacing = 0.sp)
        work.releaseDate?.takeIf { it.isNotBlank() }?.let {
            Text(it, Modifier.background(colors.recessed, CircleShape).padding(horizontal = 8.dp, vertical = 4.dp),
                color = colors.secondary, style = badge, maxLines = 1)
        }
        work.publicRating?.let { rating ->
            Text("★ $rating", Modifier.background(colors.warning.copy(alpha = .09f), CircleShape)
                .padding(horizontal = 8.dp, vertical = 4.dp).semantics { contentDescription = "站评 $rating" },
                color = colors.warning, style = badge, fontWeight = FontWeight.SemiBold)
        }
    }
    if (title.isNotBlank() || translated != null || translation?.loading == true) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(if (original && title.isNotBlank()) title else translated ?: title, Modifier.weight(1f)
                .testTag("detail-title").clickable(role = Role.Button, onClickLabel = if (expanded) "收起标题" else "展开标题") {
                    expanded = !expanded
                }, maxLines = if (expanded) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis,
                color = colors.text, style = type.titleMedium.copy(fontSize = 17.sp, lineHeight = 23.sp,
                    fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp))
            if (translated != null && title.isNotBlank())
                TextAction(if (original) "译文" else "原文", { original = !original }, style = type.labelSmall)
            else if (translation?.loading == true) Text("翻译中", style = type.labelSmall, color = colors.secondary)
        }
    }
    if (showOriginal && translated != null && !original && title.isNotBlank())
        Text(title, color = colors.secondary, style = type.bodyMedium,
            maxLines = if (expanded) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
    translation?.error?.let {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(it, Modifier.weight(1f), style = type.labelSmall, color = colors.secondary)
            if (translation.configure) TextAction("翻译设置", configure) else TextAction("重试翻译", retry)
        }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val cast = work.cast.filter { io.github.teamper.jhs.parsers.CatalogParser.siteId.matches(it.id) }
            val names = (work.actorNames + work.cast.map(Actor::name)).distinct().filter { name ->
                name.isNotBlank() && cast.none { it.name == name }
            }
            for (actor in cast) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ActorChip(actor.name, actor) { showActor(actor) }
                    if (followed != null) ActorFollowControl(actor, actor.key in followed) {
                        event(DetailUiEvent.ToggleActor(actor))
                    }
                }
            }
            for (name in names) ActorChip(name, null) { event(DetailUiEvent.ResolveActor(name)) }
            if (cast.isEmpty() && names.isEmpty()) Text("暂无演员资料", style = type.labelLarge,
                color = colors.secondary, maxLines = 1)
        }
        if (work.fields.isNotEmpty() || work.url != null) TextAction(if (details) "收起资料 ‹" else "更多资料 ›",
            { details = !details }, Modifier.padding(start = 8.dp).testTag("detail-info"), style = type.labelSmall)
    }
    if (details) {
        for ((label, value) in work.fields.take(15)) {
            Row(Modifier.padding(vertical = JhsSpace.xxs), horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
                Text(label.trimEnd(':', '：'), Modifier.widthIn(min = 60.dp, max = 108.dp), color = colors.secondary)
                Text(value, Modifier.weight(1f), color = colors.text)
            }
        }
        if (work.url != null) TextAction(DetailAction.SITE.label, { action(DetailAction.SITE) }, icon = Glyph.CHEVRON)
    }
}

@Composable
private fun ActorChip(name: String, actor: Actor?, open: () -> Unit) {
    val target = Modifier.clip(CircleShape).clickable(role = Role.Button,
        onClickLabel = if (actor == null) "搜索演员" else "演员详情", onClick = open)
    Box(Modifier.heightIn(min = 48.dp).then(target), contentAlignment = Alignment.Center) {
        Row(Modifier.background(jhsPalette.recessed, CircleShape).padding(start = 3.dp, end = 10.dp, top = 3.dp, bottom = 3.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (actor?.cover != null) ActorAvatar(actor, Modifier.size(22.dp).clearAndSetSemantics {})
            else InitialAvatar(name, Modifier.size(22.dp))
            Text(name, color = jhsPalette.text, style = MaterialTheme.typography.labelLarge.copy(
                fontSize = 12.5.sp, lineHeight = 17.sp, letterSpacing = 0.sp), maxLines = 1)
        }
    }
}

private val anchorLabels = listOf("剧照", "长图", "评论", "资源")

@Composable
internal fun DetailAnchors(ready: Boolean, current: Int, modifier: Modifier, jump: (Int) -> Unit) {
    BoxWithConstraints(modifier.testTag("detail-anchors")) {
        val density = LocalDensity.current
        val cell = maxOf(48.dp, maxWidth / anchorLabels.size, with(density) { 13.sp.toDp() * 2 + 8.dp })
        val scroll = rememberScrollState()
        // A very narrow split window or large font may require scrolling just the middle tabs.
        LaunchedEffect(current, cell, maxWidth, scroll.maxValue) {
            val left = cell * current - (maxWidth - cell) / 2
            scroll.scrollTo(with(density) { left.roundToPx() }.coerceAtLeast(0))
        }
        Row(Modifier.horizontalScroll(scroll).selectableGroup()) {
            anchorLabels.forEachIndexed { index, label ->
                AnchorTab(label, index, current, ready, Modifier.width(cell), jump)
            }
        }
    }
}

@Composable
private fun AnchorTab(label: String, index: Int, current: Int, ready: Boolean, modifier: Modifier, jump: (Int) -> Unit) {
    val active = index == current
    val colors = jhsPalette
    val ink by animateColorAsState(if (active && ready) colors.accent else colors.secondary, label = "anchor")
    Box(modifier.heightIn(min = 48.dp).testTag("detail-anchor-$index")
        .selectable(active, enabled = ready, role = Role.Tab) { jump(index) }, contentAlignment = Alignment.Center) {
        Text(label, Modifier.padding(horizontal = 3.dp, vertical = 7.dp), color = ink, style = MaterialTheme.typography.labelLarge,
            fontSize = 13.sp, lineHeight = 17.sp, letterSpacing = 0.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
        if (active) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 4.dp)
            .size(18.dp, 2.dp).background(ink, CircleShape))
    }
}

@Composable
internal fun DetailSectionSummary(stills: Int, comments: Int?, resources: Int, ready: Boolean, columns: Int,
    changeColumns: (Int) -> Unit, collapsed: Boolean, jump: (Int) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    val colors = jhsPalette
    val labels = listOf("剧照 $stills", "长图", comments?.let { "评论 $it" } ?: "评论", "资源 $resources")
    val type = MaterialTheme.typography.labelSmall.copy(fontSize = 12.5.sp, lineHeight = 17.sp, letterSpacing = 0.sp)
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("detail-summary").padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (collapsed) {
            Text(listOf(labels[0], labels[2], labels[3]).joinToString("   ·   "),
                Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp, vertical = 7.dp),
                color = colors.secondary, style = type, maxLines = 1)
        } else Row(Modifier.weight(1f).testTag("detail-anchors").horizontalScroll(rememberScrollState()).selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            labels.forEachIndexed { index, label ->
                AnchorTab(label, index, 0, ready, Modifier.widthIn(min = 48.dp), jump)
            }
        }
        Box {
            val label = columnLabel(columns)
            Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).testTag("detail-layout").clip(CircleShape)
                .semantics { contentDescription = "剧照排布，当前$label" }
                .clickable(role = Role.Button) { choosing = true }, contentAlignment = Alignment.Center) {
                Row(Modifier.background(colors.recessed, CircleShape).padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    JhsIcon(Glyph.SORT, Modifier.size(14.dp))
                    Text(label, color = colors.secondary, style = type.copy(fontSize = 11.5.sp), maxLines = 1)
                }
            }
            DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false },
                shape = MaterialTheme.shapes.large, containerColor = colors.elevated) {
                for (count in 3 downTo 1) DropdownMenuItem(text = {
                    Text(columnLabel(count), color = colors.text)
                },
                    modifier = Modifier.testTag("detail-columns-$count"), trailingIcon = {
                        if (count == columns) JhsIcon(Glyph.CHECK, description = "已选中")
                    }, onClick = { choosing = false; changeColumns(count) })
            }
        }
    }
}

private fun columnLabel(count: Int) = if (count == 1) "单列" else "${count}列"
