package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.SingletonImageLoader
import io.github.teamper.jhs.data.RuleDraft
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.mine.MinePanel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.SyncFile
import io.github.teamper.jhs.sync.WebDavProfile
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import top.yukonga.miuix.kmp.basic.Text

@Composable
fun ControlPanel(panel: MinePanel, vm: JhsViewModel, summary: WorkspaceSummary, padding: PaddingValues,
                 login: (String, String?) -> Unit, export: (Boolean) -> Unit, import: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val task = remember(panel, scope) { PanelTask(scope) }
    var selected by remember(panel) { mutableStateOf<String?>(null) }
    var selectedHistory by remember(panel) { mutableStateOf<SyncFile?>(null) }
    var cloudRows by remember(panel) { mutableStateOf(emptyList<CloudTask>()) }
    var cloudSite by remember(panel) { mutableStateOf("one115") }
    var page by remember(panel) { mutableIntStateOf(1) }
    var receipts by remember(panel) { mutableStateOf(emptyList<Pair<String, JsonObject>>()) }
    val operations = if (panel == MinePanel.HISTORY) vm.library.operations.collectAsStateWithLifecycle(emptyList()).value else emptyList()
    var backups by remember(panel) { mutableStateOf(emptyList<JsonObject>()) }
    var davHistory by remember(panel) { mutableStateOf(emptyList<SyncFile>()) }
    var url by remember(panel) { mutableStateOf("") }
    var user by remember(panel) { mutableStateOf("") }
    var secret by remember(panel) { mutableStateOf("") }
    var includeLayout by remember(panel) { mutableStateOf(false) }
    var kind by remember(panel) { mutableStateOf("emby") }
    var ruleTitle by remember(panel) { mutableStateOf("") }
    var ruleReview by remember(panel) { mutableStateOf("") }
    var ruleWorks by remember(panel) { mutableStateOf("") }
    var ruleActors by remember(panel) { mutableStateOf("") }
    var cacheSize by remember(panel) { mutableLongStateOf(0L) }
    var names by remember(panel) { mutableStateOf("") }
    var confirm by remember(panel) { mutableStateOf(false) }
    val loader = remember(context) { SingletonImageLoader.get(context) }
    val status = remember { mutableStateMapOf<String, String>() }

    LaunchedEffect(panel, kind) {
        when (panel) {
            MinePanel.CLOUD -> task.run { receipts = vm.cloud.pending() }
            MinePanel.DAV -> if (url.isEmpty()) task.run {
                vm.sync.profile()?.let { url = it.url.toString(); user = it.username }
            }
            MinePanel.MEDIA -> task.run {
                val config = vm.connections.serverConfig(kind)
                url = config?.first.orEmpty()
                secret = ""
            }
            MinePanel.RULES -> if (!confirm) task.run {
                val rules = vm.rules()
                ruleTitle = rules.title.joinToString("\n"); ruleReview = rules.review.joinToString("\n")
                ruleWorks = rules.numbers.joinToString("\n"); ruleActors = rules.actors.joinToString("\n")
                confirm = true
            }
            MinePanel.BACKUP -> task.run { backups = vm.sync.snapshots() }
            MinePanel.IMAGES -> cacheSize = withContext(Dispatchers.IO) { loader.diskCache?.size ?: 0L }
            else -> Unit
        }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = padding, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (task.busy) Text("正在处理…", Modifier.padding(horizontal = 8.dp), color = jhsPalette.secondary)
                task.message?.let { Text(it, Modifier.padding(horizontal = 8.dp), color = jhsPalette.secondary) }
                when (panel) {
                    MinePanel.TRANSLATION -> TranslationSettings(vm)
                    MinePanel.ACCOUNTS -> for ((site, label) in accountNames) {
                        Group(label) {
                            SettingRow("登录", status[site], onClick = { login(site, null) })
                            SettingRow("核对连接", onClick = { task.run {
                                if (site == "javdb") vm.javdb.account() else vm.cloud.tasks(site)
                                status[site] = "已连接"
                            } })
                            SettingRow("清除会话", onClick = { selected = site })
                        }
                    }
                    MinePanel.CLOUD -> {
                        ChipRail {
                            for ((site, name) in accountNames.filterKeys { it != "javdb" }) {
                                Pill(name, {
                                    cloudSite = site
                                    page = 1
                                    task.run { cloudRows = vm.cloud.tasks(site) }
                                }, cloudSite == site, compact = true)
                            }
                            Pill("刷新", { task.run { cloudRows = vm.cloud.tasks(cloudSite, page); receipts = vm.cloud.pending() } }, compact = true)
                        }
                        Group("待核实回执") {
                            if (receipts.isEmpty()) SettingRow("暂无待核实回执")
                            for ((key, entry) in receipts.take(40)) {
                                val site = accountNames[entry.string("providerId")] ?: entry.string("providerId").orEmpty()
                                val subtitle = entry.string("resourceType") == "subtitle"
                                val title = if (subtitle) entry.string("filename") ?: "115 字幕" else entry.string("carNum") ?: "旧回执"
                                SettingRow(title, site, icon = if (subtitle) Glyph.SUBTITLES else Glyph.CLOUD, onClick = { task.run {
                                    task.message = if (vm.cloud.verify(key)) "回执已核实" else "远端结果待核实"
                                    receipts = vm.cloud.pending()
                                } })
                            }
                        }
                        Group("远端任务") {
                            for (row in cloudRows) SettingRow(row.title.ifBlank { row.id }, row.state)
                            if (cloudRows.isNotEmpty()) Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (page > 1) Pill("上一页", { task.run { cloudRows = vm.cloud.tasks(cloudSite, page - 1); page-- } }, compact = true)
                                Pill("下一页", { task.run { cloudRows = vm.cloud.tasks(cloudSite, page + 1); page++ } }, compact = true)
                            }
                        }
                    }
                    MinePanel.DAV -> {
                        val preference by vm.preference.collectAsStateWithLifecycle()
                        val syncStatus by vm.davStatus.collectAsStateWithLifecycle()
                        Group {
                            ToggleRow("自动同步", preference.autoDav, icon = Glyph.CLOUD) { vm.update { current -> current.copy(autoDav = it) } }
                            if (syncStatus.at > 0) {
                                val time = davTime.format(Instant.ofEpochMilli(syncStatus.at).atZone(ZoneId.systemDefault()))
                                SettingRow(syncStatus.result, time, icon = Glyph.HISTORY)
                            } else SettingRow("尚未同步", icon = Glyph.HISTORY)
                        }
                        SearchField(url, { url = it }, "HTTPS WebDAV 地址")
                        SearchField(user, { user = it }, "用户名")
                        SearchField(secret, { secret = it }, "密码", secret = true)
                        val profile: suspend () -> WebDavProfile = {
                            val target = WebDavProfile.from(url, user, secret)
                            if (secret.isNotEmpty()) target else {
                                val saved = vm.sync.profile()?.takeIf { it.url == target.url && it.username == target.username }
                                target.copy(password = saved?.password.orEmpty())
                            }
                        }
                        ChipRail {
                            Pill("测试", { task.run { vm.sync.test(profile()); task.message = "WebDAV 连通" } }, compact = true)
                            Pill("保存", { task.run { vm.sync.save(profile()); secret = ""; task.message = "连接已保存" } }, compact = true)
                            Pill("双向同步", { task.run {
                                val remote = vm.sync.sync(profile())
                                task.message = "同步完成，合入 $remote 个远端快照"
                            } }, active = true, compact = true)
                            Pill("历史快照", { task.run {
                                davHistory = vm.sync.history(profile())
                                if (davHistory.isEmpty()) task.message = "暂无远端快照"
                            } }, compact = true)
                        }
                        if (davHistory.isNotEmpty()) Group("远端快照") {
                            for (file in davHistory.take(40)) SettingRow(file.createdAt, "#${file.sequence}", onClick = {
                                selectedHistory = file
                            })
                        }
                        selectedHistory?.let { file ->
                            ToggleRow("同时恢复布局", includeLayout) { includeLayout = it }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Pill("取消", { selectedHistory = null })
                                Pill("确认恢复", { task.run {
                                    vm.sync.restore(profile(), file, includeLayout)
                                    selectedHistory = null
                                    task.message = "远端快照已恢复"
                                } }, active = true)
                            }
                        }
                    }
                    MinePanel.MEDIA -> {
                        ChipRail {
                            Pill("Emby", { kind = "emby" }, kind == "emby", compact = true)
                            Pill("Jellyfin", { kind = "jellyfin" }, kind == "jellyfin", compact = true)
                        }
                        SearchField(url, { url = it }, "HTTPS 服务地址")
                        SearchField(secret, { secret = it }, "API 密钥", secret = true)
                        ChipRail {
                            Pill("测试连接", { task.run {
                                val destination = SessionBoundary.https(url.trim()) ?: error("请输入媒体库 HTTPS 地址。")
                                val saved = vm.connections.serverConfig(kind)?.takeIf { SessionBoundary.https(it.first) == destination }
                                val key = secret.ifEmpty { saved?.second.orEmpty() }
                                vm.media.searchServer(destination.toString(), key, null, kind == "jellyfin"); task.message = "媒体库连通"
                            } }, compact = true)
                            Pill("保存", { task.run {
                                val endpoint = SessionBoundary.https(url.trim())?.takeIf { it.query == null && it.fragment == null }
                                    ?: error("请输入媒体库 HTTPS 地址。")
                                val saved = vm.connections.serverConfig(kind)?.takeIf { SessionBoundary.https(it.first) == endpoint }
                                val key = secret.ifEmpty { saved?.second.orEmpty() }
                                require(key.isNotBlank()) { "请输入 API 密钥。" }
                                vm.connections.saveServer(kind, endpoint.toString(), key); secret = ""; task.message = "连接已保存"
                            } }, active = true, compact = true)
                        }
                    }
                    MinePanel.RULES -> {
                        SearchField(ruleTitle, { ruleTitle = it }, "标题关键词，每行一项", singleLine = false)
                        SearchField(ruleReview, { ruleReview = it }, "评论关键词，每行一项", singleLine = false)
                        SearchField(ruleWorks, { ruleWorks = it }, "作品番号，每行一项", singleLine = false)
                        SearchField(ruleActors, { ruleActors = it }, "演员 ID，每行一项", singleLine = false)
                        Pill("保存规则", {
                            vm.saveRules(RuleDraft(terms(ruleTitle), terms(ruleReview), terms(ruleWorks), terms(ruleActors)))
                        }, active = true)
                    }
                    MinePanel.HISTORY -> Group {
                        if (operations.isEmpty()) SettingRow("暂无本机操作记录")
                        for (entry in operations) SettingRow(entry.label, if (entry.undone) "已撤销" else entry.createdAt.take(16).replace('T', ' '),
                            onClick = if (entry.undone) null else ({ selected = entry.id }))
                    }
                    MinePanel.BACKUP -> {
                        ChipRail {
                            Pill("导出备份", { export(false) }, compact = true)
                            Pill("加密导出", { export(true) }, compact = true)
                            Pill("导入", import, active = true, compact = true)
                        }
                        Pill("创建本机恢复点", { task.run {
                            vm.sync.snapshot(); backups = vm.sync.snapshots(); task.message = "恢复点已保存"
                        } }, compact = true)
                        Group("本机恢复点") {
                            if (backups.isEmpty()) SettingRow("暂无恢复点")
                            for (point in backups) SettingRow(point.string("name") ?: "恢复点",
                                point.string("createdAt")?.take(10), onClick = { selected = point.string("id") })
                        }
                    }
                    MinePanel.IMAGES -> {
                        val mib = String.format(java.util.Locale.ROOT, "%.2f MiB", cacheSize / 1048576.0)
                        Group {
                            SettingRow("磁盘图片缓存", mib)
                            SettingRow("清理图片缓存", onClick = {
                                task.run {
                                    withContext(Dispatchers.IO) { loader.diskCache?.clear(); loader.memoryCache?.clear() }
                                    cacheSize = withContext(Dispatchers.IO) { loader.diskCache?.size ?: 0L }
                                    task.message = "已清理"
                                }
                            })
                        }
                    }
                    MinePanel.LISTS -> {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            SearchField(names, { names = it.take(80) }, "清单名称", Modifier.weight(1f))
                            Pill("新建", { if (names.isNotBlank()) { vm.createCollection(names); names = "" } }, compact = true, active = true)
                        }
                        Group {
                            if (summary.collections.isEmpty()) SettingRow("暂无清单")
                            for ((_, name) in summary.collections) SettingRow(name)
                        }
                    }
                }
            }
        }
    }

    selected?.let { id ->
        GlassSheet({ selected = null }) {
            val label = when (panel) {
                MinePanel.ACCOUNTS -> "清除 ${accountNames[id]} 会话"
                MinePanel.HISTORY -> "撤销此操作"
                else -> "恢复此备份"
            }
            SectionTitle(label)
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("取消", { selected = null })
                Pill("确认", {
                    selected = null
                    when (panel) {
                        MinePanel.ACCOUNTS -> task.run {
                            vm.clearSession(id)
                            status[id] = "已清除"
                        }
                        MinePanel.HISTORY -> vm.undo(id)
                        MinePanel.BACKUP -> task.run {
                            vm.sync.restoreBackup(id); backups = vm.sync.snapshots(); task.message = "备份已恢复"
                        }
                        else -> Unit
                    }
                }, active = true)
            }
        }
    }
}

private val accountNames = linkedMapOf("javdb" to "JavDB", "one115" to "115 云盘", "pan123" to "123 云盘")
private val davTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
private fun terms(text: String) = text.lines().map(String::trim).filter(String::isNotBlank).distinct()
