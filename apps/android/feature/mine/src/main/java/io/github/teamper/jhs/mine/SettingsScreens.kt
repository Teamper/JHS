package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.data.DavSyncStatus
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.model.CloudTask
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.SyncFile
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.json.JsonObject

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
internal fun SettingsCard(title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.large) {
        Column(Modifier.fillMaxWidth().padding(JhsSpace.md), verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            title?.let { Text(it, style = MaterialTheme.typography.titleMedium, color = jhsPalette.text) }
            content()
        }
    }
}

@Composable
internal fun DavBadge(status: DavSyncStatus) {
    val colors = jhsPalette
    when (status.phase) {
        DavPhase.IDLE -> StatusBadge("尚未同步")
        DavPhase.RUNNING -> StatusBadge("正在同步", colors.accent)
        DavPhase.SUCCEEDED -> StatusBadge("同步完成", colors.success)
        DavPhase.FAILED -> StatusBadge("同步失败", colors.danger)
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
        for ((site, label) in accountNames) AccountSessionCard(label, accounts[site] ?: "待检测",
            login = { login(site) }, check = { model.check(site) }, clear = { clear = site })
    }
    clear?.let { site -> Confirm("清除 " + accountNames[site] + " 会话", { clear = null }) { model.clear(site) } }
}

@Composable
private fun AccountSessionCard(label: String, status: String, login: () -> Unit, check: () -> Unit, clear: () -> Unit) {
    SettingsCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            JhsIcon(Glyph.PERSON)
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            StatusBadge(status, if (status == "已连接") jhsPalette.success else jhsPalette.secondary)
        }
        FilterFlow {
            Pill("登录", login, active = true, compact = true)
            Pill("检测", check, compact = true, icon = Glyph.REFRESH)
            Pill("清除会话", clear, compact = true)
        }
    }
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
        SectionTitle("待核实回执")
        if (state.receipts.isEmpty()) StatePlaceholder(Glyph.EMPTY, "暂无待核实回执")
        for ((key, entry) in state.receipts.take(40)) {
            ReceiptCard(entry) { model.verify(key) }
        }
        SettingsCard("远端任务") {
            for (row in state.tasks) CloudTaskCard(row, accountNames.getValue(state.site))
            if (state.tasks.isNotEmpty()) ChipRail {
                if (state.page > 1) Pill("上一页", { model.open(page = state.page - 1) }, compact = true)
                if (state.page < 1_000) Pill("下一页", { model.open(page = state.page + 1) }, compact = true)
            }
        }
    }
}

@Composable
private fun ReceiptCard(entry: JsonObject, verify: () -> Unit) {
    val subtitle = entry.string("resourceType") == "subtitle"
    val number = entry.string("carNum")
    val title = if (subtitle) entry.string("filename") ?: "字幕" else number ?: "离线任务"
    val site = when (entry.string("providerId")) {
        "one115", "115" -> "115 云盘"
        "pan123", "123" -> "123 云盘"
        else -> "历史回执"
    }
    SettingsCard(title) {
        FilterFlow {
            StatusBadge(if (subtitle) "字幕" else "磁力")
            StatusBadge(site)
            if (subtitle && number != null) StatusBadge(number)
            StatusBadge("待核实", jhsPalette.warning)
        }
        Pill("核实", verify, active = true, compact = true)
    }
}

@Composable
private fun CloudTaskCard(task: CloudTask, site: String) {
    Surface(Modifier.fillMaxWidth(), color = jhsPalette.recessed, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.padding(JhsSpace.sm), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
            Text(task.title.ifBlank { task.id }, color = jhsPalette.text, style = MaterialTheme.typography.titleMedium)
            FilterFlow {
                StatusBadge(site)
                if (task.state.isNotBlank()) StatusBadge(task.state, jhsPalette.accent)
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
        SettingsCard("同步状态") {
            ToggleRow("自动同步", state.autoSync, icon = Glyph.CLOUD) { model.autoSync(it) }
            DavBadge(state.sync)
            state.sync.at.takeIf { it > 0 }?.let { Text("最近同步 " + syncTime(it), color = jhsPalette.secondary) }
            if (state.sync.phase == DavPhase.SUCCEEDED) Text(state.sync.result, color = jhsPalette.secondary)
            state.sync.error?.let { Text(it, color = jhsPalette.danger) }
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
        if (state.history.isNotEmpty()) SettingsCard("远端快照") {
            for (file in state.history.take(40)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(syncTime(Instant.parse(file.createdAt).toEpochMilli()), Modifier.weight(1f), color = jhsPalette.text)
                    Pill("恢复", { restore = file }, compact = true)
                }
            }
        }
    }
    restore?.let { file ->
        GlassSheet({ restore = null }) {
            SectionTitle("恢复 WebDAV 快照")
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
        if (operations.isEmpty()) StatePlaceholder(Glyph.HISTORY, "暂无本机操作记录")
        for (entry in operations) SettingsCard(entry.label) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(entry.createdAt.take(16).replace('T', ' '), Modifier.weight(1f), color = jhsPalette.secondary)
                if (entry.undone) StatusBadge("已撤销")
                else Pill("撤销", { selected = entry.id }, compact = true)
            }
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
        SectionTitle("本机恢复点")
        if (backups.isEmpty()) StatePlaceholder(Glyph.EMPTY, "暂无恢复点")
        for (point in backups) SettingsCard(point.string("name") ?: "恢复点") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(point.string("createdAt")?.take(10).orEmpty(), Modifier.weight(1f), color = jhsPalette.secondary)
                Pill("恢复", { selected = point.string("id") }, compact = true)
            }
        }
    }
    selected?.let { id -> Confirm("恢复此备份", { selected = null }) { model.restore(id) } }
}

@Composable
fun ImageCacheScreen(model: ImageCacheViewModel, padding: PaddingValues) {
    val size by model.state.collectAsStateWithLifecycle()
    var confirm by rememberSaveable { mutableStateOf(false) }
    SettingsPanel(model, padding) {
        SettingsCard("磁盘图片缓存") {
            Text(String.format(Locale.ROOT, "%.2f MiB", size / 1048576.0), style = MaterialTheme.typography.headlineSmall)
            Pill("清理图片缓存", { confirm = true }, compact = true)
        }
    }
    if (confirm) Confirm("清理图片缓存", { confirm = false }, model::clear)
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
        if (names.isEmpty()) StatePlaceholder(Glyph.LIST, "暂无清单")
        for (name in names.values) SettingsCard { Text(name, style = MaterialTheme.typography.titleMedium) }
    }
}

@Composable
fun DiagnosticsScreen(model: DiagnosticsViewModel, padding: PaddingValues, copy: (String) -> Unit) {
    val entries by model.entries.collectAsStateWithLifecycle()
    var confirm by rememberSaveable { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = padding, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        item {
            FilterFlow {
                Pill("复制报告", { copy(model.report()) }, enabled = entries.isNotEmpty(), icon = Glyph.COPY)
                Pill("清空日志", { confirm = true }, enabled = entries.isNotEmpty())
            }
            if (entries.isEmpty()) StatePlaceholder(Glyph.LIST, "暂无诊断记录")
        }
        items(entries.asReversed()) { entry ->
            SettingsCard(entry.summary) {
                Text(syncTime(entry.at.toEpochMilli()), color = jhsPalette.secondary, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
    if (confirm) Confirm("清空诊断日志", { confirm = false }, model::clear)
}

private val accountNames = linkedMapOf("javdb" to "JavDB", "one115" to "115 云盘", "pan123" to "123 云盘")
private val davTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
internal fun syncTime(epochMillis: Long) = davTime.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

internal fun connectionAddressIssue(value: String, defaultPort: Boolean = false): String? {
    val url = SessionBoundary.https(value.trim())
    return if (url != null && url.query == null && url.fragment == null && (!defaultPort || url.port == 443)) null
    else "请输入完整 HTTPS 地址，凭证请单独填写。"
}
