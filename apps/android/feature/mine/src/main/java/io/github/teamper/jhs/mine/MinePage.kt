package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.AccentMode
import io.github.teamper.jhs.model.GlassMode
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.ThemeMode

enum class MinePanel(val label: String) {
    ACCOUNTS("账号会话"), CLOUD("云盘任务"), DAV("WebDAV"), MEDIA("Emby / Jellyfin"),
    RULES("屏蔽规则"), HISTORY("操作记录"), BACKUP("备份与恢复"), IMAGES("图片缓存"), LISTS("本地清单"),
    TRANSLATION("翻译服务"), DIAGNOSTICS("诊断日志"),
}

@Composable
fun MineScreen(state: MineUiState, action: PanelStatus, update: ((Preferences) -> Preferences) -> Unit,
               open: (MinePanel) -> Unit, syncNow: () -> Unit, padding: PaddingValues) {
    val preference = state.preferences
    var choice by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf<String?>(null) }
    LazyColumn(contentPadding = padding, verticalArrangement = Arrangement.spacedBy(15.dp), modifier = Modifier.fillMaxSize()) {
        item {
            SettingsCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(JhsSpace.lg)) {
                    Column(Modifier.weight(1f)) {
                        Text(state.works.toString(), color = jhsPalette.text, style = MaterialTheme.typography.displayLarge)
                        Text("片库作品", color = jhsPalette.secondary)
                    }
                    Column(Modifier.weight(1f)) {
                        Text(state.actors.toString(), color = jhsPalette.text, style = MaterialTheme.typography.displayLarge)
                        Text("已关注演员", color = jhsPalette.secondary)
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                        Text("WebDAV", style = MaterialTheme.typography.titleMedium)
                        DavBadge(state.sync)
                        state.sync.at.takeIf { it > 0 }?.let { Text(syncTime(it), color = jhsPalette.secondary) }
                    }
                    Pill("立即同步", syncNow, compact = true, active = true, enabled = !action.busy && state.sync.phase != DavPhase.RUNNING)
                }
                action.message?.let { Text(it, color = jhsPalette.secondary) }
            }
        }
        item {
            Group("外观") {
                SettingRow("主题", preference.theme.label, { choice = "主题" })
                SettingRow("强调色", preference.accent.label, { choice = "强调色" })
                SettingRow("玻璃特效", preference.glass.label, { choice = "玻璃特效" }, icon = Glyph.SETTINGS)
                ToggleRow("紧凑列表", preference.compact) { update { current -> current.copy(compact = it) } }
            }
        }
        item {
            Group("浏览") {
                ToggleRow("标题翻译", preference.translate) { update { current -> current.copy(translate = it) } }
                if (preference.translate) ToggleRow("同时显示原题", preference.showOriginalTitle) { update { current -> current.copy(showOriginalTitle = it) } }
                SettingRow(MinePanel.TRANSLATION.label, onClick = { open(MinePanel.TRANSLATION) }, icon = Glyph.SETTINGS)
                ToggleRow("自动翻页", preference.autoPage) { update { current -> current.copy(autoPage = it) } }
                ToggleRow("自动扫新", preference.autoScan) { update { current -> current.copy(autoScan = it) } }
                ToggleRow("隐私遮罩", preference.privacy) { update { current -> current.copy(privacy = it) } }
            }
        }
        item {
            Group("连接") {
                for (panel in listOf(MinePanel.ACCOUNTS, MinePanel.CLOUD, MinePanel.DAV, MinePanel.MEDIA)) {
                    SettingRow(panel.label, onClick = { open(panel) }, icon = if (panel == MinePanel.ACCOUNTS) Glyph.PERSON else Glyph.CLOUD)
                }
            }
        }
        item {
            Group("数据") {
                for (panel in listOf(MinePanel.LISTS, MinePanel.RULES, MinePanel.HISTORY, MinePanel.BACKUP, MinePanel.IMAGES, MinePanel.DIAGNOSTICS)) {
                    val glyph = when (panel) {
                        MinePanel.HISTORY -> Glyph.HISTORY
                        MinePanel.LISTS -> Glyph.LIST
                        MinePanel.RULES -> Glyph.BLOCK
                        else -> Glyph.SETTINGS
                    }
                    SettingRow(panel.label, onClick = { open(panel) }, icon = glyph)
                }
            }
        }
    }
    choice?.let { name ->
        GlassSheet({ choice = null }) {
            SectionTitle(name)
            when (name) {
                "主题" -> for (item in ThemeMode.entries) SettingRow(item.label, checked = item == preference.theme, onClick = {
                    update { current -> current.copy(theme = item) }; choice = null
                })
                "强调色" -> for (item in AccentMode.entries) SettingRow(item.label, checked = item == preference.accent, onClick = {
                    update { current -> current.copy(accent = item) }; choice = null
                })
                else -> for (item in GlassMode.entries) SettingRow(item.label, checked = item == preference.glass, onClick = {
                    update { current -> current.copy(glass = item) }; choice = null
                })
            }
        }
    }
}
