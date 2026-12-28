package io.github.teamper.jhs.design

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutBoundsHolder
import androidx.compose.ui.layout.layoutBounds
import androidx.compose.ui.platform.LocalLayoutDirection

@Composable
fun CatalogScaffold(
    padding: PaddingValues,
    header: @Composable ColumnScope.() -> Unit,
    content: @Composable (PaddingValues) -> Unit,
) {
    val direction = LocalLayoutDirection.current
    val start = padding.calculateStartPadding(direction)
    val end = padding.calculateEndPadding(direction)
    val viewport = remember { LayoutBoundsHolder() }
    Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
        Column(Modifier.fillMaxWidth().padding(start = start, end = end), content = header)
        Box(Modifier.weight(1f).layoutBounds(viewport)) {
            CompositionLocalProvider(LocalTitleViewport provides viewport) {
                content(PaddingValues(start, JhsSpace.xs, end, padding.calculateBottomPadding()))
            }
        }
    }
}
