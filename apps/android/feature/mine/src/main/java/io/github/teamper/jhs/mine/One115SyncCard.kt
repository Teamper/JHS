package io.github.teamper.jhs.mine

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import io.github.teamper.jhs.design.*

@Composable
fun One115SyncCard(viewModel: One115SyncViewModel) {
    val status by viewModel.status.collectAsState()
    Group("115 云端自动同步") {
        ToggleRow("同步片库", status.enabled, Glyph.CLOUD,
            "登录同一 115 账号后，通过 /JHS-同步 交换加密快照。首次合并前会保留本机恢复点。") {
            viewModel.setEnabled(it)
        }
        SettingRow(if (status.running) "正在同步…" else if (status.enabled) "立即同步" else "已关闭",
            detail = status.message.takeIf { it.isNotBlank() },
            onClick = if (status.enabled && !status.running) ({ viewModel.syncNow() }) else null)
    }
}
