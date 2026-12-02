package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutBoundsHolder
import androidx.compose.ui.layout.layoutBounds
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.dp
import com.kyant.backdrop.backdrops.layerBackdrop
import com.kyant.backdrop.backdrops.rememberLayerBackdrop

internal val LocalCatalogChrome = staticCompositionLocalOf { false }

@Composable
fun CatalogScaffold(
    padding: PaddingValues,
    header: @Composable ColumnScope.() -> Unit,
    content: @Composable (PaddingValues) -> Unit,
) {
    val backdrop = rememberLayerBackdrop()
    val direction = LocalLayoutDirection.current
    val density = LocalDensity.current
    val top = padding.calculateTopPadding()
    val start = padding.calculateStartPadding(direction)
    val end = padding.calculateEndPadding(direction)
    var headerHeight by remember { mutableIntStateOf(0) }
    val viewport = remember { LayoutBoundsHolder() }
    val insetTop = top + with(density) { headerHeight.toDp() } + 4.dp
    val insetBottom = padding.calculateBottomPadding()
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().layerBackdrop(backdrop).background(jhsPalette.canvas)) {
            Box(Modifier.fillMaxSize().padding(top = insetTop, bottom = insetBottom).layoutBounds(viewport))
            CompositionLocalProvider(LocalTitleViewport provides viewport) {
                content(PaddingValues(start, insetTop, end, insetBottom))
            }
        }
        CompositionLocalProvider(LocalJhsBackdrop provides backdrop, LocalCatalogChrome provides true) {
            LiquidGlassSurface(Modifier.align(Alignment.TopCenter).padding(start = start, top = top, end = end)
                .fillMaxWidth().onSizeChanged { headerHeight = it.height }, RoundedCornerShape(20.dp), kind = GlassKind.BAR) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp), content = header)
            }
        }
    }
}
