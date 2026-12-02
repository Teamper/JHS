package io.github.teamper.jhs.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LayoutBoundsHolder
import androidx.compose.ui.layout.layoutBounds
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.dp

internal val LocalCatalogChrome = staticCompositionLocalOf { false }

@Composable
fun CatalogScaffold(
    padding: PaddingValues,
    header: @Composable ColumnScope.() -> Unit,
    content: @Composable (PaddingValues) -> Unit,
) {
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
        Box(Modifier.fillMaxSize().padding(top = insetTop, bottom = insetBottom).layoutBounds(viewport))
        CompositionLocalProvider(LocalTitleViewport provides viewport) {
            content(PaddingValues(start, insetTop, end, insetBottom))
        }
        CompositionLocalProvider(LocalCatalogChrome provides true) {
            val colors = jhsPalette
            Surface(
                Modifier.align(Alignment.TopCenter).padding(start = start, top = top, end = end)
                    .fillMaxWidth().onSizeChanged { headerHeight = it.height },
                shape = RoundedCornerShape(20.dp), color = Color.Transparent,
            ) {
                Column(Modifier.fillMaxWidth().background(
                    Brush.verticalGradient(listOf(colors.elevated, colors.surface.copy(alpha = .94f))),
                ).padding(horizontal = JhsSpace.xs, vertical = JhsSpace.xxs),
                    verticalArrangement = Arrangement.spacedBy(JhsSpace.xs), content = header)
            }
        }
    }
}
