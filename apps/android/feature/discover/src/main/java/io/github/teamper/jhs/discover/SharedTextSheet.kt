package io.github.teamper.jhs.discover

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.data.SharedAction
import io.github.teamper.jhs.data.SharedItem
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.Status

@Composable
fun SharedTextSheet(state: ShareReviewState, event: (ShareEvent) -> Unit) {
    val back = { event(ShareEvent.Back) }
    key(state.request, state.confirmation != null, state.result != null) {
        GlassSheet(back) {
            Column(Modifier.fillMaxWidth().testTag("share-review"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    val title = when {
                        state.undone -> "已撤销"
                        state.result != null -> "本地处理结果"
                        state.confirmation != null -> "确认片库修改"
                        else -> "核对分享内容"
                    }
                    SectionTitle(title, Modifier.weight(1f))
                    if (!state.busy) TextAction(when {
                        state.result != null -> "完成"
                        state.confirmation != null -> "返回编辑"
                        else -> "取消"
                    }, back)
                }
                state.error?.let { Hint(it, error = true) }
                when {
                    state.busy -> Hint(if (state.result == null) "正在保存…" else "正在撤销…")
                    state.result != null -> Result(state, event)
                    state.confirmation != null -> Confirmation(state, event)
                    else -> Draft(state, event)
                }
            }
        }
    }
}

@Composable
private fun Draft(state: ShareReviewState, event: (ShareEvent) -> Unit) {
    FormField(state.text, { event(ShareEvent.Edit(it)) }, "番号或 JavDB 作品链接",
        Modifier.testTag("share-text"), singleLine = false)
    val parsed = state.parsed
    parsed.error?.let { Hint(it, error = true) }
    parsed.detail?.let {
        Hint("将打开 " + it.url)
        PrimaryActionButton("打开 JavDB 作品详情", { event(ShareEvent.Open) }, Modifier.fillMaxWidth())
        return
    }
    if (parsed.numbers.isNotEmpty() || parsed.invalid.isNotEmpty()) {
        Hint("有效 " + parsed.numbers.size + " · 重复 " + parsed.duplicates + " · 无效 " + parsed.invalid.size)
        if (parsed.invalid.isNotEmpty()) {
            var expanded by remember(state.text) { mutableStateOf(false) }
            TextAction(if (expanded) "收起无效项" else "查看无效项", { expanded = !expanded })
            if (expanded) Hint(parsed.invalid.joinToString("、"), error = true)
        }
    }
    if (parsed.numbers.isEmpty()) return
    parsed.numbers.singleOrNull()?.let { number ->
        Hint("识别为 $number")
        PrimaryActionButton("精确搜索", { event(ShareEvent.Open) }, Modifier.fillMaxWidth())
    }
    val preview = state.preview
    if (preview == null) {
        if (state.error == null) Hint("正在核对本地片库…")
        else TextAction("重新读取", { event(ShareEvent.Retry) })
        return
    }
    val selectable = preview.items.filter { it.selectable }.map { it.number }.toSet()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        SectionTitle("已选 " + state.selected.size + " 项", Modifier.weight(1f))
        TextAction("全选", { event(ShareEvent.Select(selectable)) }, enabled = state.selected != selectable)
        TextAction("清空", { event(ShareEvent.Select(emptySet())) }, enabled = state.selected.isNotEmpty())
    }
    Paged(preview.items) { items ->
        Group {
            items.forEach { item ->
                val number = item.number
                if (item.selectable) ToggleRow(number, number in state.selected, null, item.description()) { enabled ->
                    event(ShareEvent.Select(if (enabled) state.selected + number else state.selected - number))
                } else SettingRow(number, detail = item.description())
            }
        }
    }
    Hint("只修改本地片库，不联动 JavDB 或提交云盘任务。")
    val enabled = state.selected.isNotEmpty()
    var lists by rememberSaveable { mutableStateOf(false) }
    FilterFlow {
        Status.entries.forEach { status ->
            Pill(status.label, { event(ShareEvent.Review(SharedAction.Mark(status))) }, icon = status.glyph(), enabled = enabled)
        }
        Pill("加入清单", { lists = !lists }, active = lists, icon = Glyph.LIST, enabled = enabled)
    }
    if (enabled && lists) {
        var name by rememberSaveable { mutableStateOf("") }
        FormField(name, { if (it.length <= 80) name = it }, "新清单名称")
        TextAction("新建并加入", { event(ShareEvent.Review(SharedAction.Create(name.trim()))) }, enabled = name.isNotBlank())
        val entries = remember(preview) { preview.collections.toList() }
        Paged(entries) { page ->
            Group {
                page.forEach { (id, label) ->
                    SettingRow(label, detail = id, onClick = { event(ShareEvent.Review(SharedAction.Join(id, label))) })
                }
            }
        }
    }
}

private fun SharedItem.description(): String {
    if (ambiguous) return "片库有多条同番号记录，请先核对"
    val work = local ?: return "将新增到片库"
    if (!work.eligible) return "只读记录，已跳过"
    return buildList {
        add(work.title.takeIf { it != number } ?: "片库已有")
        for (status in Status.entries) if (work.flags and status.bit != 0) add(status.label)
        work.personalRating?.let { add("$it 星") }
    }.joinToString(" · ")
}

@Composable
private fun <T> Paged(values: List<T>, content: @Composable (List<T>) -> Unit) {
    if (values.isEmpty()) return
    val limit = 10
    val last = values.lastIndex / limit
    var page by rememberSaveable(values) { mutableIntStateOf(0) }
    val index = page.coerceIn(0, last)
    content(values.drop(index * limit).take(limit))
    if (last > 0) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically) {
        TextAction("上一页", { page = index - 1 }, enabled = index > 0)
        Hint("第 " + (index + 1) + " / " + (last + 1) + " 页")
        TextAction("下一页", { page = index + 1 }, enabled = index < last)
    }
}

@Composable
private fun Confirmation(state: ShareReviewState, event: (ShareEvent) -> Unit) {
    val selection = state.selection
    val label = when (val target = requireNotNull(state.confirmation)) {
        is SharedAction.Mark -> "标记为「" + target.status.label + "」"
        is SharedAction.Join -> "加入清单「" + target.name + "」"
        is SharedAction.Create -> "新建并加入清单「" + target.name + "」"
    }
    Text("将 " + selection.size + " 部作品" + label, color = jhsPalette.text)
    Hint(selection.joinToString("、") { it.number })
    Hint("只修改本地片库，保留已有资料和其他标记。")
    if (state.confirmation is SharedAction.Create) Hint("撤销时将移出这些作品，保留新建清单。")
    PrimaryActionButton("确认修改", { event(ShareEvent.Confirm) }, Modifier.fillMaxWidth())
}

@Composable
private fun Result(state: ShareReviewState, event: (ShareEvent) -> Unit) {
    val result = requireNotNull(state.result)
    if (state.undone) {
        Hint("已撤销本次作品修改。")
        return
    }
    Hint("新增 " + result.added + " · 更新 " + result.updated + " · 无变化 " + result.unchanged)
    val skipped = state.parsed.numbers.size - state.selected.size
    Hint("未选或只读 $skipped · 重复 " + state.parsed.duplicates + " · 无效 " + state.parsed.invalid.size)
    if (result.undo != null) PrimaryActionButton("撤销", { event(ShareEvent.Undo) }, Modifier.fillMaxWidth())
}

@Composable
private fun Hint(text: String, error: Boolean = false) {
    Text(text, color = if (error) jhsPalette.danger else jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium)
}
