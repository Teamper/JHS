package io.github.teamper.jhs.mine

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.ThemeMode
import io.github.teamper.jhs.parsers.SheetSource

enum class MinePanel(val label: String, val icon: Glyph) {
    ACCOUNTS("账号会话", Glyph.PERSON), CLOUD("下载任务", Glyph.DOWNLOAD), DAV("WebDAV", Glyph.CLOUD),
    MEDIA("Emby / Jellyfin", Glyph.PLAY), RULES("屏蔽规则", Glyph.BLOCK), HISTORY("操作与离线历史", Glyph.HISTORY),
    BACKUP("备份与恢复", Glyph.BACKUP), IMAGES("图片缓存", Glyph.PHOTO), LISTS("自建清单", Glyph.LIST),
    FOLLOW("追新管理", Glyph.FOLLOW), TRANSLATION("翻译服务", Glyph.TRANSLATE), DIAGNOSTICS("诊断日志", Glyph.DIAGNOSTICS),
}

private val AccentMode.displayName get() = if (this == AccentMode.INDIGO) "系统蓝" else label

private val connections = (accountNames + ("dav" to "WebDAV")).entries.toList()

@Composable
private fun ConnectionCard(states: Map<String, ConnectionState>, open: (String) -> Unit) {
    val colors = jhsPalette
    Group("账号与同步") {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val columns = if (maxWidth < 284.dp * LocalDensity.current.fontScale) 2 else 4
            Column {
                for ((index, row) in connections.chunked(columns).withIndex()) {
                    if (index > 0) Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp).height(.5.dp).background(colors.hairline))
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        for ((key, name) in row) {
                            if (key != row.first().key) Box(Modifier.size(.5.dp, 24.dp).background(colors.hairline))
                            ConnectionItem(name, states[key] ?: ConnectionState.CHECKING) { open(key) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RowScope.ConnectionItem(name: String, state: ConnectionState, open: () -> Unit) {
    val colors = jhsPalette
    val dot = when (state) {
        ConnectionState.CONNECTED -> if (colors.dark) Color(0xFF30D158) else Color(0xFF218647)
        ConnectionState.SAVED, ConnectionState.SYNCING -> colors.tint
        ConnectionState.VERIFY, ConnectionState.FAILED -> colors.warning
        else -> colors.secondary.copy(alpha = .54f)
    }
    Column(Modifier.weight(1f).clickable(role = Role.Button, onClick = open).padding(vertical = 13.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(name, style = MaterialTheme.typography.titleSmall, color = colors.text, textAlign = TextAlign.Center)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Box(Modifier.size(6.dp).background(dot, CircleShape))
            Text(state.label, style = MaterialTheme.typography.labelSmall, color = colors.secondary)
        }
    }
}

@Composable
fun MineScreen(
    state: MineUiState, action: PanelStatus, update: ((Preferences) -> Preferences) -> Unit,
    open: (MinePanel) -> Unit, syncNow: () -> Unit, padding: PaddingValues, chooseCloud: (String?) -> Unit, save: () -> Unit,
    connections: Map<String, ConnectionState> = emptyMap(), openAccount: (String) -> Unit = { open(MinePanel.ACCOUNTS) },
    one115Sync: @Composable () -> Unit = {},
) {
    val preference = state.preferences
    var choice by rememberSaveable { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize().padding(padding)) {
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(vertical = JhsSpace.xs),
            verticalArrangement = Arrangement.spacedBy(JhsSpace.md)) {
            item("connections") {
                ConnectionCard(connections) { if (it == "dav") open(MinePanel.DAV) else openAccount(it) }
            }
            item("appearance") {
                Group("外观与浏览") {
                    // The draft may follow the system while the saved app theme is still fixed.
                    val systemTheme = if (preference.theme == ThemeMode.SYSTEM) {
                        if (isSystemInDarkTheme()) "系统当前为深色" else "系统当前为浅色"
                    } else null
                    SettingRow("主题", preference.theme.label, { choice = "主题" }, Glyph.BRIGHTNESS, detail = systemTheme)
                    SettingRow("强调色", preference.accent.displayName, { choice = "强调色" }, Glyph.PALETTE)
                    SettingRow("玻璃特效", preference.glass.label, { choice = "玻璃特效" }, Glyph.LAYERS)
                    ToggleRow("紧凑列表", preference.compact, Glyph.LIST) { update { current -> current.copy(compact = it) } }
                    ToggleRow("自动翻页", preference.autoPage, Glyph.DOWN, "浏览到列表末尾时加载下一页") {
                        update { current -> current.copy(autoPage = it) }
                    }
                    ToggleRow("隐私遮罩", preference.privacy, Glyph.LOCK, "阻止截图和录屏，隐藏最近任务预览") {
                        update { current -> current.copy(privacy = it) }
                    }
                    ToggleRow("标题翻译", preference.translate, Glyph.TRANSLATE, "保存后将可见标题发给已启用的翻译服务，优先显示译文") {
                        update { current -> current.copy(translate = it) }
                    }
                    if (preference.translate) ToggleRow("同时显示原题", preference.showOriginalTitle, Glyph.SUBTITLES) {
                        update { current -> current.copy(showOriginalTitle = it) }
                    }
                    SettingRow(MinePanel.TRANSLATION.label, "服务与顺序", { open(MinePanel.TRANSLATION) }, Glyph.TRANSLATE)
                    SettingRow("长图与省流量", if (preference.dataSaver) "手动加载" else "自动加载",
                        { choice = "长图与省流量" }, Glyph.PHOTO)
                }
            }
            item("accounts") {
                Group("账号与云盘") {
                    SettingRow(MinePanel.ACCOUNTS.label, "登录与联动", { open(MinePanel.ACCOUNTS) }, Glyph.PERSON)
                    SettingRow("默认云盘", state.cloud?.let { accountNames[it] } ?: "每次询问", { choice = "默认云盘" }, Glyph.CLOUD)
                    ToggleRow("投递成功自动标已下载", preference.markCompleted, Glyph.CHECK, "离线任务被云盘接收后立即标为已下载并入库") {
                        update { current -> current.copy(markCompleted = it) }
                    }
                    ToggleRow("115 自动重命名", preference.autoRename115, Glyph.CLOUD, "核实下载完成后，按模板修改本次任务的视频文件名") {
                        update { current -> current.copy(autoRename115 = it) }
                    }
                    if (preference.autoRename115) SettingRow("重命名模板",
                        if (preference.renameTemplate115.isBlank()) "默认" else "自定义", { choice = "重命名模板" }, Glyph.LIST)
                    for (panel in listOf(MinePanel.CLOUD, MinePanel.MEDIA)) {
                        SettingRow(panel.label, onClick = { open(panel) }, icon = panel.icon)
                    }
                }
            }
            item("one115-sync") {
                one115Sync()
            }
            item("sync") {
                Group("同步与备份") {
                    // The card at the top opens the WebDAV settings. This row only starts a sync and shows its result.
                    SettingRow("立即同步", icon = Glyph.REFRESH,
                        detail = state.sync.at.takeIf { it > 0 }?.let(::syncTime),
                        onClick = syncNow.takeUnless { action.busy || state.sync.phase == DavPhase.RUNNING }) {
                        DavBadge(state.sync)
                    }
                    SettingRow(MinePanel.BACKUP.label, "导入 / 导出", { open(MinePanel.BACKUP) }, Glyph.BACKUP)
                }
            }
            item("advanced") {
                Group("内容与追新") {
                    SettingRow(MinePanel.RULES.label, "标题、短评、番号与演员", { open(MinePanel.RULES) }, Glyph.BLOCK)
                    ToggleRow("自动扫新", preference.autoScan, Glyph.SCHEDULE, "启动时检查已关注演员的新作") {
                        update { current -> current.copy(autoScan = it) }
                    }
                    SettingRow(MinePanel.FOLLOW.label, "已关注 " + state.actors + " 人", { open(MinePanel.FOLLOW) }, Glyph.FOLLOW)
                }
            }
            item("storage") {
                Group("片库与存储") {
                    for (panel in listOf(MinePanel.LISTS, MinePanel.HISTORY, MinePanel.IMAGES, MinePanel.DIAGNOSTICS)) {
                        SettingRow(panel.label, onClick = { open(panel) }, icon = panel.icon)
                    }
                }
            }
        }
        action.message?.let { Text(it, Modifier.padding(vertical = JhsSpace.xs),
            color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall) }
        if (state.dirty) PrimaryActionButton("保存设置", save, Modifier.fillMaxWidth().padding(top = JhsSpace.xs), enabled = !action.busy)
    }
    choice?.let { name ->
        if (name == "重命名模板") {
            RenameTemplateSheet(preference.renameTemplate115, { choice = null }) { template ->
                update { it.copy(renameTemplate115 = template) }
                choice = null
            }
            return@let
        }
        GlassSheet({ choice = null }) {
            SectionTitle(name)
            when (name) {
                "长图与省流量" -> {
                    ToggleRow("省流量", preference.dataSaver, Glyph.DOWNLOAD, "手动加载详情页长图") {
                        update { current -> current.copy(dataSaver = it) }
                    }
                    for (source in SheetSource.entries) {
                        ToggleRow("长图 · " + source.label, source.name !in preference.disabledSheets, Glyph.PHOTO) { enabled ->
                            update { current -> current.copy(disabledSheets = if (enabled) current.disabledSheets - source.name
                                else current.disabledSheets + source.name) }
                        }
                    }
                    TextAction("完成", { choice = null }, Modifier.fillMaxWidth())
                }
                "默认云盘" -> for (site in listOf(null, "one115", "pan123")) {
                    SettingRow(site?.let { accountNames[it] } ?: "每次询问", icon = Glyph.CLOUD, checked = site == state.cloud, onClick = {
                        chooseCloud(site)
                        choice = null
                    })
                }
                "主题" -> for (item in ThemeMode.entries) SettingRow(item.label, icon = Glyph.BRIGHTNESS,
                    detail = if (item == ThemeMode.SYSTEM) "系统开启夜间模式时自动切换为深色，关闭时切回浅色" else null,
                    checked = item == preference.theme, onClick = {
                        update { current -> current.copy(theme = item) }
                        choice = null
                    })
                "强调色" -> for (item in AccentMode.entries) SettingRow(item.displayName, icon = Glyph.PALETTE,
                    checked = item == preference.accent, onClick = {
                        update { current -> current.copy(accent = item) }
                        choice = null
                    })
                else -> for (item in GlassMode.entries) SettingRow(item.label, icon = Glyph.LAYERS,
                    checked = item == preference.glass, onClick = {
                        update { current -> current.copy(glass = item) }
                        choice = null
                    })
            }
        }
    }
}
