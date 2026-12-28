package io.github.teamper.jhs.android

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Badge
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.cloud.TaskCounts
import io.github.teamper.jhs.design.*

@Composable
internal fun MainHeader(
    counts: TaskCounts, search: () -> Unit, tasks: () -> Unit, settings: () -> Unit,
    localSearch: (@Composable () -> Unit)? = null,
) {
    val colors = jhsPalette
    Row(Modifier.fillMaxWidth().height(48.dp).testTag("main-header"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        Box {
            HomeIconButton(Glyph.DOWNLOAD, "下载任务", tasks, Modifier.semantics {
                stateDescription = "共 " + counts.total + " 项，待核实 " + counts.unverified + " 项，失败 " + counts.failed + " 项"
            }, color = if (counts.needsAttention) colors.danger else colors.text)
            if (counts.total > 0) Badge(Modifier.align(Alignment.TopEnd).border(1.dp, colors.canvas, CircleShape),
                containerColor = if (counts.needsAttention) colors.danger else colors.accent,
                contentColor = if (!counts.needsAttention) colors.onAccent else if (colors.dark) colors.canvas else colors.surface) {
                Text(if (counts.total > 99) "99+" else counts.total.toString(), Modifier.testTag("task-badge"))
            }
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            if (localSearch != null) localSearch() else HomePill("搜索", search, Modifier.fillMaxWidth().testTag("main-search")) {
                Row(Modifier.align(Alignment.Center).padding(horizontal = JhsSpace.sm),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                    JhsIcon(Glyph.SEARCH, Modifier.size(19.dp), colors.text)
                    HomeSearchPrompt("搜索番号、作品、演员", "搜索作品", MaterialTheme.typography.titleMedium)
                }
            }
        }
        HomeIconButton(Glyph.SETTINGS, "设置", settings)
    }
}
