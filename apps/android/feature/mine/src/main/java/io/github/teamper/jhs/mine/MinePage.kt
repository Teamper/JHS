package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.design.*

data class Preferences(
    val theme: ThemeMode = ThemeMode.SYSTEM,
    val accent: AccentMode = AccentMode.INDIGO,
    val glass: GlassMode = GlassMode.AUTO,
    val compact: Boolean = false,
    val translate: Boolean = false,
    val autoPage: Boolean = true,
    val autoScan: Boolean = false,
    val privacy: Boolean = false,
    val showOriginalTitle: Boolean = true,
    val autoDav: Boolean = false,
)

enum class MinePanel(val label: String) {
    ACCOUNTS("账号会话"), CLOUD("云盘任务"), DAV("WebDAV"), MEDIA("Emby / Jellyfin"),
    RULES("屏蔽规则"), HISTORY("操作记录"), BACKUP("备份与恢复"), IMAGES("图片缓存"), LISTS("本地清单"),
    TRANSLATION("翻译服务"),
}

@Composable
fun MinePage(preference: Preferences, update: (Preferences) -> Unit, open: (MinePanel) -> Unit, padding: PaddingValues) {
    var choice by remember { mutableStateOf<String?>(null) }
    LazyColumn(contentPadding = padding, verticalArrangement = Arrangement.spacedBy(15.dp), modifier = Modifier.fillMaxSize()) {
        item {
            Group("外观") {
                SettingRow("主题", preference.theme.label, { choice = "主题" })
                SettingRow("强调色", preference.accent.label, { choice = "强调色" })
                SettingRow("玻璃特效", preference.glass.label, { choice = "玻璃特效" }, icon = Glyph.SETTINGS)
                ToggleRow("紧凑列表", preference.compact) { update(preference.copy(compact = it)) }
            }
        }
        item {
            Group("浏览") {
                ToggleRow("标题翻译", preference.translate) { update(preference.copy(translate = it)) }
                if (preference.translate) ToggleRow("同时显示原题", preference.showOriginalTitle) { update(preference.copy(showOriginalTitle = it)) }
                SettingRow(MinePanel.TRANSLATION.label, onClick = { open(MinePanel.TRANSLATION) }, icon = Glyph.SETTINGS)
                ToggleRow("自动翻页", preference.autoPage) { update(preference.copy(autoPage = it)) }
                ToggleRow("自动扫新", preference.autoScan) { update(preference.copy(autoScan = it)) }
                ToggleRow("隐私遮罩", preference.privacy) { update(preference.copy(privacy = it)) }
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
                for (panel in listOf(MinePanel.LISTS, MinePanel.RULES, MinePanel.HISTORY, MinePanel.BACKUP, MinePanel.IMAGES)) {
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
                    update(preference.copy(theme = item)); choice = null
                })
                "强调色" -> for (item in AccentMode.entries) SettingRow(item.label, checked = item == preference.accent, onClick = {
                    update(preference.copy(accent = item)); choice = null
                })
                else -> for (item in GlassMode.entries) SettingRow(item.label, checked = item == preference.glass, onClick = {
                    update(preference.copy(glass = item)); choice = null
                })
            }
        }
    }
}
