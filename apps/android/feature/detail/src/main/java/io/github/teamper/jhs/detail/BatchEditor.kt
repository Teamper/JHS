package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Status

enum class BatchPage { STATUS, COLLECTION, REMOVE }

@Composable
internal fun BatchEditor(sheet: EditSheet.Batch, collections: Map<String, String>, dismiss: () -> Unit,
                         commit: (WorkBatch, BatchChange) -> Unit) {
    val count = sheet.targets.numbers.size
    val summary = "已选 $count 项" + if (sheet.excluded == 0) "" else "，排除 ${sheet.excluded} 项"
    var pending by remember(sheet) { mutableStateOf<Pair<String, BatchChange>?>(null) }
    var name by remember(sheet) { mutableStateOf("") }
    val confirmation = pending
    if (confirmation != null || sheet.page == BatchPage.REMOVE) {
        SectionTitle(confirmation?.first ?: "移出 $count 部作品")
        Text(summary, color = jhsPalette.text)
        Text(if (confirmation == null) "将同时移除所选作品的个人评分、备注和清单记录。" else "仅更新本机片库，已符合的作品会跳过。",
            color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            TextAction("取消", { if (confirmation == null) dismiss() else pending = null })
            PrimaryActionButton(if (confirmation == null) "移出片库" else "确认", {
                commit(sheet.targets, confirmation?.second ?: BatchChange.Edit(WorkEdit.Remove))
            })
        }
        return
    }

    SectionTitle(if (sheet.page == BatchPage.STATUS) "批量状态" else "批量管理清单")
    Text(summary, color = jhsPalette.secondary)
    if (sheet.page == BatchPage.STATUS) {
        for (status in Status.entries) {
            SettingRow(status.label, icon = status.glyph()) {
                BatchChoice("设为", status.label) { pending = it to BatchChange.Edit(WorkEdit.Flag(status, true)) }
                BatchChoice("取消", status.label) { pending = it to BatchChange.Edit(WorkEdit.Flag(status, false)) }
            }
        }
    } else {
        val add = {
            val label = name.trim()
            if (label.isNotEmpty()) pending = "新建并加入「$label」" to BatchChange.Create(label)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            FormField(name, { name = it.take(80) }, "清单名称", Modifier.weight(1f), onDone = add)
            PrimaryActionButton("新建并加入", add, enabled = name.isNotBlank())
        }
        val current = (sheet.targets as? WorkBatch.Local)?.query?.collection
        for ((id, label) in collections.entries.sortedByDescending { it.key == current }) {
            SettingRow(label, detail = "当前清单".takeIf { id == current }) {
                BatchChoice("加入", label) { pending = it to BatchChange.Edit(WorkEdit.Membership(id, true)) }
                BatchChoice("移出", label) { pending = it to BatchChange.Edit(WorkEdit.Membership(id, false)) }
            }
        }
    }
}

@Composable
private fun BatchChoice(action: String, label: String, choose: (String) -> Unit) {
    val description = "$action「$label」"
    TextAction(action, { choose(description) }, Modifier.semantics { contentDescription = description })
}
