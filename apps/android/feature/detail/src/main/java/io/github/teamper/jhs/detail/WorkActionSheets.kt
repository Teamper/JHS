package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import androidx.compose.material3.Text

sealed interface EditSheet {
    data class Rating(val work: Work) : EditSheet
    data class Membership(val works: List<Work>) : EditSheet
    data class Batch(val page: BatchPage, val targets: WorkBatch, val excluded: Int) : EditSheet
}

@Composable
fun QuickSheet(
    work: Work, onDismiss: () -> Unit, copy: (String) -> Unit, edit: (WorkEdit) -> Unit,
    options: (EditSheet) -> Unit, select: () -> Unit, resource: (DetailAction) -> Unit,
) {
    val available = inMediaLibrary(work, true)
    GlassSheet(onDismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text(work.displayNumber ?: work.number ?: work.title, Modifier.weight(1f),
                    color = jhsPalette.accent, fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace, maxLines = 1)
                (work.displayNumber ?: work.number)?.let { TextAction("复制番号", { copy(it) }, icon = Glyph.COPY) }
            }
            if (work.eligible) {
                Row(Modifier.fillMaxWidth()) {
                    for (status in listOf(Status.FAVORITE, Status.WATCHED, Status.DOWNLOADED)) {
                        val checked = work.flags and status.bit != 0
                        StatusToggle(status, checked, { edit(WorkEdit.Flag(status, !checked)) }, Modifier.weight(1f))
                    }
                }
                Column {
                    if (available) SettingRow("打开已有视频", onClick = { resource(DetailAction.MEDIA) }, icon = Glyph.PLAY)
                    if (work.searchNumber() != null) {
                        SettingRow("预览长缩略图", onClick = { resource(DetailAction.LONG) }, icon = Glyph.PHOTO)
                    }
                    SettingRow("快速离线下载", onClick = { resource(DetailAction.MAGNETS) }, icon = Glyph.DOWNLOAD)
                    SettingRow("加入清单", onClick = { options(EditSheet.Membership(listOf(work))) }, icon = Glyph.LIST)
                    SettingRow("个人评分与备注", onClick = { options(EditSheet.Rating(work)) }, icon = Glyph.STAR)
                }
            }
            var expanded by remember { mutableStateOf(!work.eligible) }
            if (!expanded) TextAction("更多操作", { expanded = true }, Modifier.fillMaxWidth(), icon = Glyph.DOWN)
            else {
                if (work.eligible) {
                    SettingRow("多选", onClick = select)
                    val blocked = work.flags and Status.BLOCKED.bit != 0
                    SettingRow(if (blocked) "取消屏蔽" else "屏蔽", onClick = { edit(WorkEdit.Flag(Status.BLOCKED, !blocked)) })
                }
                if (work.source.online) {
                    SettingRow(DetailAction.ORIGINAL.label, onClick = { resource(DetailAction.ORIGINAL) })
                }
            }
        }
    }
}

@Composable
fun WorkEditSheet(sheet: EditSheet, collections: Map<String, String>, dismiss: () -> Unit,
                  create: (List<Work>, String) -> Unit, commit: ((WorkBatch, BatchChange) -> Unit)? = null,
                  submit: (List<Work>, WorkEdit) -> Unit) {
    GlassSheet(dismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (sheet) {
                is EditSheet.Rating -> {
                    val work = sheet.work
                    var selected by remember(work.key) { mutableStateOf(work.personalRating) }
                    var note by remember(work.key) { mutableStateOf(work.note) }
                    SectionTitle("个人评分与备注")
                    ChipRail {
                        for (stars in 1..5) TextAction(stars.toString(), { selected = stars.takeUnless { selected == stars } },
                            color = if (selected == stars) jhsPalette.accent else jhsPalette.secondary,
                            icon = if (selected == stars) Glyph.CHECK else Glyph.STAR)
                    }
                    FormField(note, { note = it.take(1200) }, "备注", singleLine = false)
                    PrimaryActionButton("保存", { submit(listOf(work), WorkEdit.Rating(selected, note)) })
                }
                is EditSheet.Membership -> {
                    SectionTitle("加入清单")
                    var name by remember { mutableStateOf("") }
                    val add = { if (name.isNotBlank()) create(sheet.works, name.trim()) }
                    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                        FormField(name, { name = it.take(80) }, "清单名称", Modifier.weight(1f), onDone = add)
                        PrimaryActionButton("新建并加入", add, enabled = name.isNotBlank())
                    }
                    for ((id, label) in collections) {
                        val checked = sheet.works.all { id in it.collections }
                        SettingRow(label, checked = checked,
                            onClick = { submit(sheet.works, WorkEdit.Membership(id, !checked)) })
                    }
                }
                is EditSheet.Batch -> BatchEditor(sheet, collections, dismiss, requireNotNull(commit))
            }
        }
    }
}
