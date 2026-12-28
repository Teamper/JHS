package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import io.github.teamper.jhs.cloud.Rename115
import io.github.teamper.jhs.cloud.DownloadPlan
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.eligibleNumber
import io.github.teamper.jhs.model.normalizeNumber
import io.github.teamper.jhs.parsers.CloudDownloadProtocol

@Composable
internal fun RenameTemplateSheet(initial: String, dismiss: () -> Unit, done: (String) -> Unit) {
    var template by remember { mutableStateOf(initial) }
    val preview = remember(template) { Rename115.preview(template) }
    GlassSheet(dismiss) {
        SectionTitle("115 重命名模板")
        Text("保留 \${code} 番号，可添加 \${title} 标题、\${actors} 演员和 \${suffix} 分段与清晰度。留空使用默认模板。",
            style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
        FormField(template, { template = it.take(180) }, "模板 · " + Rename115.DEFAULT,
            validate = { if (preview == null) "请保留 \${code} 并检查占位符" else null })
        if (preview != null) Text("预览 · $preview", style = MaterialTheme.typography.bodyMedium, color = jhsPalette.text)
        Text("自动保留扩展名。仅处理保存设置后提交、能唯一确认归属且没有重名的视频。",
            style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
        TextAction("完成", { done(template.trim()) }, Modifier.fillMaxWidth(), enabled = preview != null)
    }
}

@Composable
internal fun Ed2kSubmissionSheet(
    downloads: List<DownloadReceipt>, dismiss: () -> Unit, viewTask: (DownloadReceipt) -> Unit,
    submit: (String, String, DownloadPlan?) -> Unit,
) {
    var code by remember { mutableStateOf("") }
    var link by remember { mutableStateOf("") }
    val number = normalizeNumber(code)?.takeIf { eligibleNumber(it) && it.matches(Regex("[A-Z0-9_-]{2,64}")) }
    val file = remember(link) { CloudDownloadProtocol.ed2k(link) }
    val plan = remember(downloads, number, link) { downloads.downloadPlan(number, "one115", link) }
    var confirmation by remember(number, link) { mutableStateOf<DownloadPlan?>(null) }
    GlassSheet(dismiss) {
        SectionTitle("115 ED2K 离线下载")
        FormField(code, { code = it.take(64) }, "作品番号", imeAction = ImeAction.Next,
            validate = { if (number == null) "请填写完整番号" else null })
        FormField(link, { link = it }, "ED2K 文件链接", singleLine = false,
            validate = { if (file == null) "请粘贴一条完整的 ed2k://|file|…|/ 链接" else null })
        if (file != null) Text(file.name, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        Text("请核对番号与文件。云盘完成下载后，自动标记将使用此番号。",
            color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
        if (!plan?.existing.isNullOrEmpty()) {
            for (item in plan.existing) TextAction("查看 115 · " + item.number + " · " + item.state.label, { viewTask(item) })
        } else {
            PrimaryActionButton("提交至 115", {
                if (number != null && file != null && plan != null) {
                    if (plan.conflicts.isEmpty()) submit(number, link, null) else confirmation = plan
                }
            }, Modifier.fillMaxWidth(), enabled = plan != null && file != null)
        }
        TextAction("取消", dismiss, Modifier.fillMaxWidth())
    }
    confirmation?.let { snapshot ->
        GlassSheet({ confirmation = null }) {
            SectionTitle("确认投递到 115 云盘？")
            Text(snapshot.number + " · " + file?.name.orEmpty(), color = jhsPalette.text)
            if (snapshot != plan) Text("回执已更新，请重新核对。", color = jhsPalette.warning)
            else {
                snapshot.warning?.let { Text(it, color = jhsPalette.warning) }
                for (row in snapshot.conflicts) TextAction("查看 " + accountNames.getValue(row.site) + " · " + row.state.label,
                    { viewTask(row) })
            }
            PrimaryActionButton("确认投递", { if (snapshot == plan && confirmation === snapshot) submit(snapshot.number, link, snapshot) },
                enabled = snapshot == plan)
            TextAction("取消", { confirmation = null })
        }
    }
}
