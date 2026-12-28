package io.github.teamper.jhs.mine

import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.sync.RestoreChangedException
import io.github.teamper.jhs.sync.RestorePreview
import io.github.teamper.jhs.sync.RestoreSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal sealed interface RestoreStep {
    data object Loading : RestoreStep
    data class Ready(val preview: RestorePreview, val caption: String?) : RestoreStep
    data object Applying : RestoreStep
    data class Result(val message: String, val failed: Boolean) : RestoreStep
}

internal class RestoreSession(
    private val scope: CoroutineScope, private val apply: suspend (RestorePreview) -> Int,
    private val onCommitted: () -> Unit = {},
) {
    private val step = MutableStateFlow<RestoreStep?>(null)
    val state = step.asStateFlow()
    private var loading: Job? = null

    fun start(caption: String? = null, load: suspend () -> RestorePreview) {
        if (step.value != null) return
        step.value = RestoreStep.Loading
        loading = scope.launch {
            try {
                val preview = load()
                ensureActive()
                step.value = RestoreStep.Ready(preview, caption)
            } catch (cancel: CancellationException) {
                ensureActive()
                step.value = null
            } catch (error: Exception) {
                ensureActive()
                step.value = RestoreStep.Result(restoreError(error, "无法预览，请检查备份内容和来源。"), true)
            }
        }
    }

    fun cancel() {
        if (step.value == RestoreStep.Applying) return
        loading?.cancel()
        loading = null
        (step.value as? RestoreStep.Ready)?.preview?.cancel()
        step.value = null
    }

    fun confirm() {
        val preview = (step.value as? RestoreStep.Ready)?.preview ?: return
        step.value = RestoreStep.Applying
        scope.launch {
            try {
                apply(preview)
                ensureActive()
                val message = when (preview.source) {
                    RestoreSource.FILE, RestoreSource.ENCRYPTED_FILE -> "备份已导入"
                    RestoreSource.SNAPSHOT -> "已从本机恢复点恢复"
                    RestoreSource.WEBDAV -> "已从 WebDAV 快照恢复"
                }
                step.value = RestoreStep.Result(message, false)
                onCommitted()
            } catch (cancel: CancellationException) {
                ensureActive()
                step.value = RestoreStep.Result("恢复已中断，请重新预览。", true)
            } catch (error: Exception) {
                ensureActive()
                step.value = RestoreStep.Result(restoreError(error, "无法完成恢复，请检查来源后重新预览。"), true)
            }
        }
    }

    private fun restoreError(error: Exception, fallback: String) = when (error) {
        is RestoreChangedException -> "本机数据或备份已变化，请重新预览。"
        else -> when (error.message) {
            "同步快照来自不支持的数据版本。" -> "此快照的数据版本不受支持，请更新 JHS 后重试。"
            else -> operationError(error, fallback)
        }
    }
}
