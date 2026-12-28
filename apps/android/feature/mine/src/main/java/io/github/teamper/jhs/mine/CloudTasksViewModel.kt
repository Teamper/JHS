package io.github.teamper.jhs.mine

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.*
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CloudDownloadProtocol
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch

enum class TaskFilter(val label: String) {
    ALL("全部"), FAILED("失败"), PENDING("待核实"), ACTIVE("进行中");

    fun includes(state: DownloadState) = when (this) {
        ALL -> true
        FAILED -> state == DownloadState.FAILED
        PENDING -> state == DownloadState.PENDING
        ACTIVE -> state == DownloadState.SUBMITTED || state == DownloadState.DOWNLOADING
    }
}

data class PendingUpload(val key: String, val title: String, val time: Long, val canVerify: Boolean)

data class CloudUiState(
    val site: String = "one115", val page: Int = 1,
    val tasks: List<CloudTask> = emptyList(),
    val receipts: List<PendingUpload> = emptyList(),
    val downloads: List<DownloadReceipt> = emptyList(),
    val ready: Boolean = false,
    val target: DownloadTarget? = null,
    val retry: DownloadReceipt? = null,
) {
    val focused get() = target?.resolve(downloads)
    fun current(item: DownloadReceipt) = (target == null || target == item.target) && item.target.resolve(downloads) == item
}

class CloudTasksViewModel(
    private val cloud: CloudRepository, initial: DownloadTarget? = null,
    private val sessions: StateFlow<Map<String, Int>> = MutableStateFlow(emptyMap()),
) : ViewModel() {
    private val data = MutableStateFlow(CloudUiState(target = initial))
    private val progress = MutableStateFlow(PanelStatus())
    val status = progress.asStateFlow()
    internal val session115 get() = sessions.value["one115"]
    private var job: Job? = null
    private val revision = MutableStateFlow(0)

    // The raw receipt may include URLs and account bindings. Keep it out of the screen state.
    private val local = combine(cloud.downloads, revision) { items, _ ->
        val known = items.mapTo(hashSetOf(), DownloadReceipt::key)
        val remaining = cloud.pending().mapNotNull { (key, row) ->
            if (key in known || row.string("state") != "pending") return@mapNotNull null
            val subtitle = row.string("resourceType") == "subtitle"
            val title = if (subtitle) row.string("filename") ?: "115 字幕" else row.string("carNum") ?: "历史回执"
            PendingUpload(key, title, row.number("at") ?: 0, subtitle && !row.string("accountBinding").isNullOrBlank())
        }
        items to remaining
    }
    val state = combine(data, local) { panel, (items, pending) ->
        panel.copy(downloads = items, receipts = pending, ready = true)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(), data.value)

    fun show(item: DownloadReceipt?) {
        if (progress.value.busy) return
        progress.value = PanelStatus()
        data.update { it.copy(target = item?.target, retry = null) }
    }

    fun pause() {
        job?.cancel()
        data.update { it.copy(retry = null, tasks = emptyList()) }
        progress.value = PanelStatus()
    }

    private fun cloudAction(operation: suspend () -> String?) {
        if (progress.value.busy) return
        progress.value = PanelStatus(busy = true)
        job = viewModelScope.launch {
            val message = try { operation() }
            catch (cancel: CancellationException) {
                ensureActive()
                data.update { it.copy(tasks = emptyList()) }
                "账号会话已变更，请重新刷新。"
            } catch (error: Exception) {
                operationError(error, "操作未确认，请在原云盘核对后刷新。")
            }
            ensureActive()
            progress.value = PanelStatus(message = message)
        }
    }

    fun open(site: String = data.value.site, page: Int = data.value.page) = cloudAction {
        data.update { it.copy(site = site, page = page, tasks = emptyList()) }
        val result = cloud.refresh(site, page)
        currentCoroutineContext().ensureActive()
        data.update { it.copy(tasks = result.items) }
        revision.update { it + 1 }
        result.issue?.message
    }

    fun verify(item: DownloadReceipt) = cloudAction {
        if (!state.value.current(item) || !item.queued) return@cloudAction Verification.STALE.message
        val result = cloud.verifyDownload(item)
        if (item.target.resolve(state.value.downloads) == null) Verification.STALE.message else result.message
    }

    fun verifyUpload(item: PendingUpload) = cloudAction {
        if (!item.canVerify || item !in state.value.receipts) return@cloudAction Verification.STALE.message
        val found = cloud.verify(item.key)
        currentCoroutineContext().ensureActive()
        revision.update { it + 1 }
        if (found) "字幕已核实" else "未找到对应字幕，请在 115 文件目录核对。"
    }

    private suspend fun result(outcome: SubmissionResult): String {
        currentCoroutineContext().ensureActive()
        outcome.receipt?.let { row -> data.update { it.copy(target = row.target) } }
        return outcome.message
    }

    fun submitEd2k(number: String, uri: String, plan: DownloadPlan?, session: Int? = null) = cloudAction {
        if (session != session115) return@cloudAction "115 账号已切换，请重新核对文件并提交。"
        val current = state.value
        if (!current.ready || data.value.target != null || CloudDownloadProtocol.ed2k(uri) == null ||
            current.downloads.downloadPlan(number, "one115", uri)?.accepts(plan) != true)
            return@cloudAction Verification.STALE.message
        result(cloud.submitEd2k(number, uri, plan))
    }

    fun prepareRetry(item: DownloadReceipt) = cloudAction {
        if (!item.canRetry || !state.value.current(item)) return@cloudAction Verification.STALE.message
        cloud.checkRetryAccount(item)
        currentCoroutineContext().ensureActive()
        if (!state.value.current(item)) return@cloudAction Verification.STALE.message
        data.update { it.copy(retry = item) }
        null
    }

    fun dismissRetry() { data.update { it.copy(retry = null) } }

    fun retry(item: DownloadReceipt) = cloudAction {
        val prepared = data.value.retry
        dismissRetry()
        if (prepared != item || !item.canRetry || !state.value.current(item)) return@cloudAction Verification.STALE.message
        result(cloud.retryDownload(item.key, requireNotNull(item.attemptId)))
    }
}

internal val DownloadReceipt.canRetry get() = state == DownloadState.FAILED && retryable && !attemptId.isNullOrBlank()
