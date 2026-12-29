package io.github.teamper.jhs.mine

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.session.SessionBoundary
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun SettingsPanel(
    model: SettingsActionModel, padding: PaddingValues, content: @Composable ColumnScope.() -> Unit,
) {
    val status by model.status.collectAsStateWithLifecycle()
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = padding) {
        item {
            Column(Modifier.padding(top = JhsSpace.xs), verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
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
fun AccountsScreen(model: AccountsViewModel, padding: PaddingValues, login: (String) -> Unit, focusSite: String? = null) {
    val accounts by model.state.collectAsStateWithLifecycle()
    val progress by model.status.collectAsStateWithLifecycle()
    val links by model.options.collectAsStateWithLifecycle()
    val actorLinks by model.actorLinks.collectAsStateWithLifecycle()
    val transfer by model.transfer.state.collectAsStateWithLifecycle()
    androidx.lifecycle.compose.LifecycleStartEffect(model) {
        onStopOrDispose { model.transfer.cancel() }
    }
    var clear by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsPanel(model, padding) {
        for ((site, label) in accountNames.entries.sortedByDescending { it.key == focusSite }) {
            val status = accounts[site] ?: if (site == "javdb" && links.bound) "已配置" else "待检测"
            AccountSessionCard(label, if (site == "javdb") Glyph.PERSON else Glyph.CLOUD, status, !progress.busy && !transfer.busy,
                login = { model.forgetStatus(site); login(site) }, check = { model.check(site) }, clear = { clear = site })
            if (site == "javdb") JavDbImportCard(transfer, links.bound, !progress.busy,
                start = { if (links.bound) model.transfer.start() else model.check("javdb") },
                cancel = model.transfer::cancel)
        }
        Group("JavDB 原站联动") {
            if (!links.bound) SettingRow("检测 JavDB 账号后设置", icon = Glyph.PERSON, onClick = { model.check("javdb") })
            else {
                ToggleRow("收藏同步 JavDB 想看", links.favorite, Glyph.STAR, "同步单部作品的收藏与取消，保留原站看过和短评") {
                    model.link(Status.FAVORITE, it)
                }
                ToggleRow("已看同步 JavDB 看过", links.watched, Glyph.WATCHED, "同步单部作品的已看、取消与改分。未评分只改本地，原站有短评时请手动取消") {
                    model.link(Status.WATCHED, it)
                }
                if (actorLinks.available) {
                    ToggleRow("关注演员同步 JavDB", actorLinks.enabled, Glyph.FOLLOW, "单次关注或取消关注 JavDB 演员时同步原站，保留本地追新与 JavBus 演员") {
                        model.linkActors(it)
                    }
                    SettingRow("从 JavDB 导入关注演员", icon = Glyph.FOLLOW,
                        detail = "按分页增量合并原站关注列表，保留已有追新缓存与备注",
                        onClick = if (!progress.busy && !transfer.busy) ({ model.importActors() }) else null)
                }
            }
        }
    }
    clear?.let { site -> Confirm("清除 " + accountNames[site] + " 会话", { clear = null }) { model.clear(site) } }
}

@Composable
private fun AccountSessionCard(label: String, icon: Glyph, status: String, enabled: Boolean,
                               login: () -> Unit, check: () -> Unit, clear: () -> Unit) {
    SettingsCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
            SettingIcon(icon)
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            StatusBadge(status, if (status == "已连接") jhsPalette.success else jhsPalette.secondary)
        }
        FilterFlow {
            Pill("登录", login, active = true, compact = true, enabled = enabled)
            Pill("检测", check, compact = true, icon = Glyph.REFRESH, enabled = enabled)
            Pill("清除会话", clear, compact = true, enabled = enabled)
        }
    }
}

@Composable
fun WebDavScreen(model: WebDavViewModel, padding: PaddingValues) {
    val state by model.state.collectAsStateWithLifecycle()
    val status by model.status.collectAsStateWithLifecycle()
    var start by remember(state.history) { mutableIntStateOf(0) }
    var includeLayout by rememberSaveable { mutableStateOf(false) }
    SettingsPanel(model, padding) {
        Group("同步状态") {
            ToggleRow("自动同步", state.autoSync, Glyph.CLOUD, "有本地更改时安排后台同步") { model.autoSync(it) }
            val test = state.directoryTest
            val testDetail = test?.error ?: test?.at?.let { "仅检查目录，未读写快照" }
            SettingRow("目录连接测试", icon = Glyph.DIAGNOSTICS,
                detail = davDetail(test?.at, testDetail)) {
                when {
                    test == null -> StatusBadge("尚未测试")
                    test.at == null -> StatusBadge("测试中", jhsPalette.accent)
                    test.error != null -> StatusBadge("测试失败", jhsPalette.danger)
                    else -> StatusBadge("目录可访问", jhsPalette.success)
                }
            }
            val sync = state.sync
            val summary = when (sync.phase) {
                DavPhase.SUCCEEDED -> "合入 ${sync.imported} 个远端快照"
                DavPhase.FAILED -> sync.error
                else -> null
            }
            SettingRow(if (sync.phase == DavPhase.RUNNING) "当前同步" else "上次同步", icon = Glyph.HISTORY,
                detail = davDetail(sync.at, summary)) { DavBadge(sync) }
            SettingRow("立即同步", icon = Glyph.REFRESH, detail = "合并两端更改",
                onClick = model::syncNow.takeUnless { status.busy })
            SettingRow("历史快照", icon = Glyph.BACKUP, detail = "从远端快照预览并恢复",
                onClick = model::readHistory.takeUnless { status.busy })
        }
        if (state.history.isNotEmpty()) SettingsCard("远端快照") {
            ToggleRow("同时恢复布局", includeLayout, Glyph.LAYERS) { includeLayout = it }
            val first = start.coerceIn(0, state.history.lastIndex)
            val end = minOf(first + 20, state.history.size)
            for (file in state.history.subList(first, end)) {
                val time = syncTime(Instant.parse(file.createdAt).toEpochMilli())
                val replica = "副本 ${file.replicaId.take(8)} · #${file.sequence}"
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(time, color = jhsPalette.text)
                        Text(replica, color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
                    }
                    Pill("预览恢复", { model.preview(file, includeLayout, "$time · $replica") }, compact = true, enabled = !status.busy)
                }
            }
            ChipRail {
                if (first > 0) TextAction("上一页", { start = (first - 20).coerceAtLeast(0) })
                if (end < state.history.size) TextAction("下一页", { start = end })
            }
        }
        val form = state.form
        SettingsCard("连接") {
            FormField(form.url, { model.edit(form.copy(url = it)) }, "HTTPS WebDAV 地址",
                keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, validate = { connectionAddressIssue(it) })
            FormField(form.user, { model.edit(form.copy(user = it)) }, "用户名", imeAction = ImeAction.Next)
            FormField(form.password, { model.edit(form.copy(password = it)) }, "密码", secret = true)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                TextAction("测试目录", model::test, enabled = !status.busy)
                PrimaryActionButton("保存连接", model::save, Modifier.weight(1f), enabled = !status.busy)
            }
        }
    }
    RestoreSheet(model.restore)
}

private fun davDetail(at: Long?, detail: String?): String? =
    listOfNotNull(at?.takeIf { it > 0 }?.let(::syncTime), detail).joinToString("\n").ifEmpty { null }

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
fun BackupScreen(model: BackupViewModel, padding: PaddingValues, export: (Boolean) -> Unit) {
    val backups by model.state.collectAsStateWithLifecycle()
    val status by model.status.collectAsStateWithLifecycle()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(model::previewImport)
    }
    SettingsPanel(model, padding) {
        ChipRail {
            Pill("导出备份", { export(false) }, compact = true)
            Pill("加密导出", { export(true) }, compact = true)
            Pill("导入", { picker.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) },
                active = true, compact = true, enabled = !status.busy)
        }
        Pill("创建本机恢复点", model::snapshot, compact = true, enabled = !status.busy)
        SectionTitle("本机恢复点")
        if (backups.isEmpty()) StatePlaceholder(Glyph.EMPTY, "暂无恢复点")
        for (point in backups) SettingsCard(point.string("name") ?: "恢复点") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val raw = point.string("createdAt") ?: point.string("time")
                val time = raw?.let { runCatching { syncTime(Instant.parse(it).toEpochMilli()) }.getOrNull() }.orEmpty()
                Text(time, Modifier.weight(1f), color = jhsPalette.secondary)
                val id = point.string("id")
                Pill("预览恢复", { if (id != null) model.preview(id, time) }, compact = true, enabled = !status.busy && !id.isNullOrBlank())
            }
        }
    }
    RestoreSheet(model.restore)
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
fun ListsScreen(model: ListsViewModel, padding: PaddingValues, open: (String) -> Unit) {
    val names by model.state.collectAsStateWithLifecycle()
    var draft by rememberSaveable { mutableStateOf("") }
    val create: () -> Unit = {
        if (draft.isNotBlank()) {
            model.create(draft)
            draft = ""
        }
    }
    val status by model.status.collectAsStateWithLifecycle()
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = padding, verticalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                FormField(draft, { draft = it.take(80) }, "清单名称", Modifier.weight(1f), onDone = create)
                PrimaryActionButton("新建", create, enabled = draft.isNotBlank() && !status.busy)
            }
            status.message?.let { Text(it, color = jhsPalette.secondary) }
            if (names.isEmpty()) StatePlaceholder(Glyph.LIST, "暂无清单")
        }
        items(names.entries.toList(), key = { it.key }) { (id, name) ->
            Group { SettingRow(name, onClick = { open(id) }, icon = Glyph.LIST) }
        }
    }
}

@Composable
fun CollectionActions(model: ListsViewModel, id: String, name: String, back: () -> Unit) {
    val status by model.status.collectAsStateWithLifecycle()
    val deleted by model.deleted.collectAsStateWithLifecycle()
    var draft by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var deleting by rememberSaveable(id) { mutableStateOf(false) }
    LaunchedEffect(deleted) { if (deleted == id) back() }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        TextAction("重命名", { draft = name }, enabled = !status.busy)
        TextAction("删除清单", { deleting = true }, enabled = !status.busy, color = jhsPalette.danger)
    }
    status.message?.let { Text(it, color = jhsPalette.secondary) }
    draft?.let { value ->
        GlassSheet({ draft = null }) {
            SectionTitle("重命名")
            FormField(value, { draft = it.take(80) }, "清单名称", Modifier.fillMaxWidth())
            PrimaryActionButton("保存", { model.rename(id, value); draft = null }, Modifier.fillMaxWidth(),
                enabled = value.isNotBlank() && value.trim() != name)
        }
    }
    if (deleting) GlassSheet({ deleting = false }) {
        SectionTitle("删除「" + name + "」？")
        Text("作品和其他清单将保留。", color = jhsPalette.secondary)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextAction("取消", { deleting = false })
            TextAction("确认删除", { deleting = false; model.delete(id) }, color = jhsPalette.danger)
        }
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

internal val accountNames = linkedMapOf("javdb" to "JavDB", "one115" to "115 云盘", "pan123" to "123 云盘")
private val davTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
internal fun syncTime(epochMillis: Long) = davTime.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

internal fun connectionAddressIssue(value: String, defaultPort: Boolean = false): String? {
    val url = SessionBoundary.https(value.trim())
    return if (url != null && url.query == null && url.fragment == null && (!defaultPort || url.port == 443)) null
    else "请输入完整 HTTPS 地址，凭证请单独填写。"
}
