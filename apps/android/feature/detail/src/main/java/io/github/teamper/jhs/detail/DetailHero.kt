package io.github.teamper.jhs.detail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Stills
import io.github.teamper.jhs.model.Work

internal val detailToolbarHeight = 52.dp

@Composable
internal fun DetailTopBar(
    collapsed: Boolean, back: () -> Unit, more: () -> Unit, modifier: Modifier,
    anchors: @Composable RowScope.() -> Unit,
) {
    val window = LocalContext.current.findActivity()?.window
    val dark = jhsPalette.dark
    LifecycleResumeEffect(window, dark, collapsed, LocalConfiguration.current.uiMode) {
        val controller = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        controller?.isAppearanceLightStatusBars = collapsed && !dark
        onPauseOrDispose { controller?.isAppearanceLightStatusBars = !dark }
    }
    val row = modifier.fillMaxWidth().statusBarsPadding().heightIn(min = detailToolbarHeight)
    if (collapsed) {
        LiquidGlassSurface(Modifier.fillMaxWidth().testTag("detail-compact-bar"), shape = RoundedCornerShape(0.dp),
            kind = GlassKind.BAR) {
            Row(row.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                GlyphButton(Glyph.BACK, "返回", back, Modifier.size(48.dp).testTag("detail-back"))
                anchors()
                GlyphButton(Glyph.MORE, "更多", more, Modifier.size(48.dp).testTag("detail-more"))
            }
        }
        return
    }
    Box(Modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().background(Brush.verticalGradient(
            0f to Color.Black.copy(alpha = .72f),
            .4f to Color.Black.copy(alpha = .59f),
            .72f to Color.Black.copy(alpha = .18f),
            1f to Color.Transparent,
        )).statusBarsPadding().height(64.dp))
        Row(row.padding(horizontal = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            HeroAction(Glyph.BACK, "返回", Modifier.testTag("detail-back"), onClick = back)
            HeroAction(Glyph.MORE, "更多", Modifier.testTag("detail-more"), onClick = more)
        }
    }
}

@Composable
internal fun DetailHero(work: Work, covers: List<Stills>, open: () -> Unit) {
    val canvas = jhsPalette.canvas
    Box(Modifier.fillMaxWidth().aspectRatio(16f / 10).sharedWorkCover(work.key, RectangleShape).testTag("detail-hero")) {
        val target = if (covers.isEmpty()) Modifier else Modifier.semantics { contentDescription = "查看封面" }
            .clickable(role = Role.Button, onClick = open)
        Artwork(covers.firstOrNull()?.url, Modifier.matchParentSize().then(target),
            alternates = covers.drop(1).map(Stills::url), cacheOnly = !work.source.online)
        Box(Modifier.fillMaxWidth().fillMaxHeight(.46f).align(Alignment.BottomCenter)
            .background(Brush.verticalGradient(
                0f to canvas.copy(alpha = 0f), .3f to canvas.copy(alpha = .07f),
                .6f to canvas.copy(alpha = .34f), .85f to canvas.copy(alpha = .82f), 1f to canvas,
            )))
        if (work.subtitle) Text("中字", Modifier.align(Alignment.BottomStart).padding(JhsSpace.md)
            .background(Color.Black.copy(alpha = .56f), CircleShape)
            .padding(horizontal = 8.dp, vertical = 3.dp), color = Color.White, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable
internal fun DetailPreview(list: LazyListState, topPx: Int, ready: Boolean, preview: () -> Unit) {
    // Follow the hero in the overlay so the button can sample the recorded cover without recording itself.
    val heroBottom = remember(list) {
        derivedStateOf { list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == "hero" }?.let { it.offset + it.size } ?: 0 }
    }
    val visible by remember(heroBottom, topPx) { derivedStateOf { heroBottom.value > topPx } }
    if (!visible) return
    Box(Modifier.fillMaxSize().statusBarsPadding().padding(top = detailToolbarHeight, end = 10.dp).clipToBounds(),
        contentAlignment = Alignment.TopEnd) {
        HeroAction(Glyph.PLAY, "预告", Modifier.offset {
            IntOffset(0, heroBottom.value - topPx - 56.dp.roundToPx())
        }.testTag("detail-preview"), enabled = ready, showLabel = true, onClick = preview)
    }
}

@Composable
private fun HeroAction(
    icon: Glyph, label: String, modifier: Modifier, enabled: Boolean = true, showLabel: Boolean = false, onClick: () -> Unit,
) {
    val ink = if (enabled) jhsPalette.text else jhsPalette.secondary
    Box(modifier.height(48.dp).widthIn(min = 48.dp).clip(CircleShape)
        .clickable(enabled, role = Role.Button, onClick = onClick).padding(3.dp), contentAlignment = Alignment.Center) {
        LiquidGlassSurface(kind = GlassKind.PILL) {
            Row(Modifier.height(42.dp).widthIn(min = 42.dp)
                .padding(horizontal = if (showLabel) 14.dp else 0.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally)) {
                JhsIcon(icon, Modifier.size(if (showLabel) 18.dp else 22.dp), ink, description = label.takeUnless { showLabel })
                if (showLabel) Text(label, color = ink, style = MaterialTheme.typography.labelLarge, maxLines = 1)
            }
        }
    }
}
