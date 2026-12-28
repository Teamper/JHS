package io.github.teamper.jhs.mine

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import io.github.teamper.jhs.data.JavDbImportProgress
import io.github.teamper.jhs.database.LibraryImportResult
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.CatalogAccessRequired
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class JavDbImportState(
    val busy: Boolean = false, val cancelling: Boolean = false,
    val progress: JavDbImportProgress = JavDbImportProgress(),
    val result: LibraryImportResult? = null, val message: String? = null,
)

internal class JavDbImportController(
    private val scope: CoroutineScope,
    private val execute: suspend ((JavDbImportProgress) -> Unit) -> LibraryImportResult,
) {
    private val current = MutableStateFlow(JavDbImportState())
    val state = current.asStateFlow()
    private var task: Job? = null

    fun start() {
        if (task?.isCompleted == false) return
        current.value = JavDbImportState(busy = true)
        task = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val result = execute { progress ->
                    ensureActive()
                    current.update { if (it.busy && !it.cancelling) it.copy(progress = progress) else it }
                }
                ensureActive()
                current.update { it.copy(busy = false, result = result) }
            } catch (cancel: CancellationException) {
                current.update { if (it.busy) JavDbImportState(message = "导入已取消") else it }
                throw cancel
            } catch (failure: Exception) {
                val reason = when (failure) {
                    is CatalogAccessRequired -> "登录已失效或账号已切换，请重新检测 JavDB 账号。"
                    is IOException -> operationError(failure, "网络连接中断，请稍后重试。")
                    else -> operationError(failure, "未能核实全部分页或保存片库，请重新检测账号后重试。")
                }
                current.update { if (it.busy) JavDbImportState(message = "导入失败，片库未变更。$reason") else it }
            }
        }
    }

    fun cancel() {
        if (!current.value.busy) return
        current.update { it.copy(cancelling = true) }
        task?.cancel()
    }

    fun reset() {
        cancel()
        current.value = JavDbImportState()
    }
}

@Composable
internal fun JavDbImportCard(state: JavDbImportState, bound: Boolean, enabled: Boolean, start: () -> Unit, cancel: () -> Unit) {
    SettingsCard("导入 JavDB 片库") {
        Text("想看加入收藏，看过标为已看，并导入个人清单。保留本地评分和备注，不会写回 JavDB。",
            style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
        val progress = state.progress
        val result = state.result
        if (state.busy) {
            LoadingProgress()
            val stage = when {
                state.cancelling -> "正在取消…"
                progress.saving -> "正在合并到片库…"
                progress.shelf == null -> "正在核对登录账号…"
                else -> progress.shelf?.label + " · 第 ${progress.page} 页"
            }
            Text(stage, color = jhsPalette.accent)
            Text("已读 ${progress.totalPages} 页 · ${progress.works} 部作品 · ${progress.lists} 个清单", color = jhsPalette.secondary)
            Pill("取消导入", cancel, compact = true, enabled = !state.cancelling)
        } else {
            if (result != null) {
                Text("导入完成 · 新增 ${result.created} 部，更新 ${result.updated} 部", color = jhsPalette.success)
                Text("未变更 ${result.unchanged} 部 · 跳过 ${result.skipped} 条 · 新建 ${result.newLists} 个清单",
                    style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
            }
            state.message?.let { Text(it, color = jhsPalette.secondary) }
            Pill(if (!bound) "检测 JavDB 账号" else if (result == null) "一键导入" else "再次导入", start,
                active = bound, compact = true, icon = Glyph.LIST, enabled = enabled)
        }
    }
}
