package io.github.teamper.jhs.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.BatchPage
import io.github.teamper.jhs.detail.EditSheet
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.WorkSelection
import io.github.teamper.jhs.model.Work

@Composable
internal fun WorkSelectionBar(selection: WorkSelection, actions: WorkActions, visible: List<Work>, busy: Boolean,
                              copy: (String) -> Unit, edit: (EditSheet.Batch) -> Unit) {
    val ready = selection.ready && !busy
    val loaded = remember(selection, visible) { selection.loadedCount(visible) }
    fun open(page: BatchPage) = edit(EditSheet.Batch(page, selection.freeze(), selection.excluded.size))
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = jhsPalette.elevated, shadowElevation = 6.dp) {
        Column(Modifier.padding(horizontal = JhsSpace.sm)) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                Column {
                    Text("已选 ${selection.count} 项", color = jhsPalette.accent,
                        style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (selection.allMatching) Text("排除 ${selection.excluded.size} 项", color = jhsPalette.secondary,
                        style = MaterialTheme.typography.labelSmall)
                }
                val total = selection.matchingCount
                val canSelect = loaded > 0 && !busy
                Column(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(MaterialTheme.shapes.medium)
                    .clickable(canSelect, role = Role.Button) { actions.selectAll(visible) },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Text("全选", color = if (canSelect) jhsPalette.accent else jhsPalette.secondary,
                        style = MaterialTheme.typography.labelLarge)
                    Text("已加载 $loaded 项", color = jhsPalette.secondary, style = MaterialTheme.typography.labelSmall)
                }
                if (selection.query != null) {
                    TextAction(if (total == null) "统计中…" else "全部匹配 $total", actions::selectMatching,
                        enabled = ready && total != 0, icon = Glyph.CHECK.takeIf { selection.allMatching })
                }
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                TextAction("清空", actions::clear, enabled = !busy)
                TextAction("复制番号", { actions.copyNumbers(copy) }, enabled = ready)
                TextAction("状态", { open(BatchPage.STATUS) }, enabled = ready)
                TextAction("清单", { open(BatchPage.COLLECTION) }, enabled = ready)
                TextAction("移出", { open(BatchPage.REMOVE) }, enabled = ready, color = jhsPalette.danger)
            }
        }
    }
}
