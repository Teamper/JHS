package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.SyncFile
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import androidx.compose.material3.Text

@Composable
internal fun SettingsPanel(
    model: SettingsActionModel, padding: PaddingValues, content: @Composable ColumnScope.() -> Unit,
) {
    val status by model.status.collectAsStateWithLifecycle()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = padding) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (status.busy) LoadingProgress()
                status.message?.let { Text(it, color = jhsPalette.secondary) }
                content()
            }
        }
    }
}

@Composable
private fun Confirm(title: String, dismiss: () -> Unit, accept: () -> Unit) {
    GlassSheet(dismiss) {
        SectionTitle(title)
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill("取消", dismiss)
            Pill("确认", { dismiss(); accept() }, active = true)
        }
    }
}

@Composable
fun AccountsScreen(model: AccountsViewModel, padding: PaddingValues, login: (String) -> Unit) {
    val accounts by model.state.collectAsStateWithLifecycle()
    var clear by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsPanel(model, padding) {
        for ((site, label) in accountNames) Group(label) {
            SettingRow("登录", accounts[site], onClick = { login(site) })
            SettingRow("核对连接", onClick = { model.check(site) })
            SettingRow("清除会话", onClick = { clear = site })
        }
    }
    clear?.let { site -> Confirm("清除 " + accountNames[site] + " 会话", { clear = null }) { model.clear(site) } }
}

@Composable
fun CloudTasksScreen(model: CloudTasksViewModel, padding: PaddingValues) {
    val state by model.state.collectAsStateWithLifecycle()
    SettingsPanel(model, padding) {
        ChipRail {
            for ((site, name) in accountNames.filterKeys { it != "javdb" }) {
                Pill(name, { model.open(site, 1) }, state.site == site, compact = true)
            }
            Pill("刷新", { model.open() }, compact = true)
        }
        Group("待核实回执") {
            if (state.receipts.isEmpty()) SettingRow("暂无待核实回执")
            for ((key, entry) in state.receipts.take(40)) {
                val site = accountNames[entry.string("providerId")] ?: entry.string("providerId").orEmpty()
                val subtitle = entry.string("resourceType") == "subtitle"
                val title = if (subtitle) entry.string("filename") ?: "115 字幕" else entry.string("carNum") ?: "旧回执"
                SettingRow(title, site, icon = if (subtitle) Glyph.SUBTITLES else Glyph.CLOUD, onClick = { model.verify(key) })
            }
        }
        Group("远端任务") {
            for (row in state.tasks) SettingRow(row.title.ifBlank { row.id }, row.state)
            if (state.tasks.isNotEmpty()) ChipRail {
                if (state.page > 1) Pill("上一页", { model.open(page = state.page - 1) }, compact = true)
                if (state.page < 1_000) Pill("下一页", { model.open(page = state.page + 1) }, compact = true)
            }
        }
    }
}

@Composable
fun WebDavScreen(model: WebDavViewModel, padding: PaddingValues) {
    val state by model.state.collectAsStateWithLifecycle()
    var restore by remember { mutableStateOf<SyncFile?>(null) }
    var includeLayout by rememberSaveable { mutableStateOf(false) }
    SettingsPanel(model, padding) {
        Group {
            ToggleRow("自动同步", state.autoSync, icon = Glyph.CLOUD) { model.autoSync(it) }
            val time = state.sync.at.takeIf { it > 0 }
                ?.let { davTime.format(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault())) }
            SettingRow(state.sync.result, time, icon = Glyph.HISTORY)
        }
        val form = state.form
        FormField(form.url, { model.edit(form.copy(url = it)) }, "HTTPS WebDAV 地址",
            keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, validate = { connectionAddressIssue(it) })
        FormField(form.user, { model.edit(form.copy(user = it)) }, "用户名", imeAction = ImeAction.Next)
        FormField(form.password, { model.edit(form.copy(password = it)) }, "密码", secret = true)
        ChipRail {
            Pill("测试", model::test, compact = true)
            Pill("保存", model::save, compact = true)
            Pill("双向同步", model::syncNow, active = true, compact = true)
            Pill("历史快照", model::readHistory, compact = true)
        }
        if (state.history.isNotEmpty()) Group("远端快照") {
            for (file in state.history.take(40)) SettingRow(file.createdAt, "#" + file.sequence, onClick = { restore = file })
        }
        restore?.let { file ->
            ToggleRow("同时恢复布局", includeLayout) { includeLayout = it }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("取消", { restore = null })
                Pill("确认恢复", { restore = null; model.restore(file, includeLayout) }, active = true)
            }
        }
    }
}

@Composable
fun MediaServerScreen(model: MediaServerViewModel, padding: PaddingValues) {
    val form by model.state.collectAsStateWithLifecycle()
    SettingsPanel(model, padding) {
        ChipRail {
            Pill("Emby", { model.change("emby") }, form.kind == "emby", compact = true)
            Pill("Jellyfin", { model.change("jellyfin") }, form.kind == "jellyfin", compact = true)
        }
        FormField(form.url, { model.edit(form.copy(url = it)) }, "HTTPS 服务地址",
            keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, validate = { connectionAddressIssue(it) })
        FormField(form.key, { model.edit(form.copy(key = it)) }, "API 密钥", secret = true)
        ChipRail {
            Pill("测试连接", model::test, compact = true)
            Pill("保存", model::save, active = true, compact = true)
        }
    }
}

@Composable
fun RulesScreen(model: RulesViewModel, padding: PaddingValues) {
    val form by model.state.collectAsStateWithLifecycle()
    SettingsPanel(model, padding) {
        FormField(form.title, { model.edit(form.copy(title = it)) }, "标题关键词，每行一项", singleLine = false)
        FormField(form.review, { model.edit(form.copy(review = it)) }, "评论关键词，每行一项", singleLine = false)
        FormField(form.numbers, { model.edit(form.copy(numbers = it)) }, "作品番号，每行一项", singleLine = false)
        FormField(form.actors, { model.edit(form.copy(actors = it)) }, "演员 ID，每行一项", singleLine = false)
        Pill("保存规则", model::save, active = true)
    }
}

@Composable
fun HistoryScreen(model: HistoryViewModel, padding: PaddingValues) {
    val operations by model.state.collectAsStateWithLifecycle()
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsPanel(model, padding) {
        Group {
            if (operations.isEmpty()) SettingRow("暂无本机操作记录")
            for (entry in operations) SettingRow(entry.label, if (entry.undone) "已撤销" else entry.createdAt.take(16).replace('T', ' '),
                onClick = if (entry.undone) null else ({ selected = entry.id }))
        }
    }
    selected?.let { id -> Confirm("撤销此操作", { selected = null }) { model.undo(id) } }
}

@Composable
fun BackupScreen(model: BackupViewModel, padding: PaddingValues, export: (Boolean) -> Unit, import: () -> Unit) {
    val backups by model.state.collectAsStateWithLifecycle()
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsPanel(model, padding) {
        ChipRail {
            Pill("导出备份", { export(false) }, compact = true)
            Pill("加密导出", { export(true) }, compact = true)
            Pill("导入", import, active = true, compact = true)
        }
        Pill("创建本机恢复点", model::snapshot, compact = true)
        Group("本机恢复点") {
            if (backups.isEmpty()) SettingRow("暂无恢复点")
            for (point in backups) SettingRow(point.string("name") ?: "恢复点", point.string("createdAt")?.take(10),
                onClick = { selected = point.string("id") })
        }
    }
    selected?.let { id -> Confirm("恢复此备份", { selected = null }) { model.restore(id) } }
}

@Composable
fun ImageCacheScreen(model: ImageCacheViewModel, padding: PaddingValues) {
    val size by model.state.collectAsStateWithLifecycle()
    SettingsPanel(model, padding) {
        Group {
            SettingRow("磁盘图片缓存", String.format(Locale.ROOT, "%.2f MiB", size / 1048576.0))
            SettingRow("清理图片缓存", onClick = model::clear)
        }
    }
}

@Composable
fun ListsScreen(model: ListsViewModel, padding: PaddingValues) {
    val names by model.state.collectAsStateWithLifecycle()
    var draft by rememberSaveable { mutableStateOf("") }
    val create: () -> Unit = {
        if (draft.isNotBlank()) {
            model.create(draft)
            draft = ""
        }
    }
    SettingsPanel(model, padding) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            FormField(draft, { draft = it.take(80) }, "清单名称", Modifier.weight(1f), onDone = create,
                validate = { name -> "请输入清单名称。".takeIf { name.isBlank() } })
            Pill("新建", create, compact = true, active = true, enabled = draft.isNotBlank())
        }
        Group {
            if (names.isEmpty()) SettingRow("暂无清单")
            for (name in names.values) SettingRow(name)
        }
    }
}

@Composable
fun DiagnosticsScreen(model: DiagnosticsViewModel, padding: PaddingValues) {
    val status by model.state.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxSize().padding(padding)) { Group { SettingRow("WebDAV", status.result) } }
}

private val accountNames = linkedMapOf("javdb" to "JavDB", "one115" to "115 云盘", "pan123" to "123 云盘")
private val davTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

internal fun connectionAddressIssue(value: String, defaultPort: Boolean = false): String? {
    val url = SessionBoundary.https(value.trim())
    return if (url != null && url.query == null && url.fragment == null && (!defaultPort || url.port == 443)) null
    else "请输入完整 HTTPS 地址，凭证请单独填写。"
}
