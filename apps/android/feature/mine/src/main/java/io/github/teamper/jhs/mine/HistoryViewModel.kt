package io.github.teamper.jhs.mine

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.JsonObject

internal enum class HistoryFilter(val label: String) {
    ALL("全部"), BROWSE("浏览"), OPERATIONS("操作记录"), OFFLINE("离线历史"), UNDOABLE("可撤销"), UNDONE("已撤销"),
    PENDING("待核验"), FAILED("失败"), ACTIVE("进行中"), COMPLETED("已完成"), ONE115("115 云盘"), PAN123("123 云盘"),
}

internal enum class HistoryAction(val label: String) { UNDO("撤销"), VERIFY("重新核验"), RETRY("重试") }

internal data class HistoryItem(
    val key: String, val title: String, val numbers: List<String>, val at: Long, val status: String,
    val site: String? = null, val download: DownloadState? = null, val undone: Boolean = false,
    val action: HistoryAction? = null, val localKey: String? = null, val attemptId: String? = null,
    val visit: Work? = null,
) {
    fun matches(query: String, filter: HistoryFilter): Boolean {
        if (visit != null && filter != HistoryFilter.BROWSE) return false
        val include = when (filter) {
            HistoryFilter.ALL -> true
            HistoryFilter.BROWSE -> visit != null
            HistoryFilter.OPERATIONS -> download == null
            HistoryFilter.OFFLINE -> download != null
            HistoryFilter.UNDOABLE -> action == HistoryAction.UNDO
            HistoryFilter.UNDONE -> undone
            HistoryFilter.PENDING -> download == DownloadState.PENDING
            HistoryFilter.FAILED -> download == DownloadState.FAILED
            HistoryFilter.ACTIVE -> download == DownloadState.SUBMITTED || download == DownloadState.DOWNLOADING
            HistoryFilter.COMPLETED -> download == DownloadState.COMPLETED
            HistoryFilter.ONE115 -> site == "one115"
            HistoryFilter.PAN123 -> site == "pan123"
        }
        if (!include) return false
        val term = query.trim()
        return term.isEmpty() || title.contains(term, true) || status.contains(term, true) ||
            numbers.any { it.contains(term, true) }
    }
}

internal fun visitItems(works: List<Work>) = works.distinctBy(Work::url).mapNotNull { work ->
    val url = work.url ?: return@mapNotNull null
    HistoryItem("visit/$url", work.title, listOfNotNull(work.number), 0L, work.source.label, visit = work)
}

private fun offlineItem(
    key: String, site: String?, type: String, number: String?, at: Long, state: DownloadState,
    action: HistoryAction? = null, localKey: String? = null, attemptId: String? = null,
): HistoryItem {
    val provider = accountNames[site] ?: "云盘"
    val resource = when (type) {
        "magnet" -> "磁力"
        "ed2k" -> "ED2K"
        "subtitle" -> "字幕"
        else -> "离线任务"
    }
    val status = if (state == DownloadState.PENDING) "待核验" else state.label
    return HistoryItem(key, "$provider · $resource", listOfNotNull(historyNumber(number)), at, status,
        site, state, action = action, localKey = localKey, attemptId = attemptId)
}

internal fun historyItems(
    history: LibraryHistory, downloads: List<DownloadReceipt>, pending: List<Pair<String, JsonObject>>,
): List<HistoryItem> {
    val items = mutableListOf<HistoryItem>()
    history.operations.forEachIndexed { i, row ->
        val status = when {
            row.undone -> "已撤销"
            row.pending -> "未完成"
            row.localId != null -> "本机操作"
            else -> "操作记录"
        }
        items += HistoryItem(row.localId?.let { "local/$it" } ?: "activity/$i", row.label, row.numbers,
            row.at, status, undone = row.undone, localKey = row.localId,
            action = HistoryAction.UNDO.takeIf { row.localId != null && !row.undone && !row.pending })
    }

    // A device receipt is the only source of actionable task identity. Never use a URL,
    // number, provider task name or a restored attempt ID to reconstruct a submission.
    val keys = hashSetOf<String>()
    val attempts = hashSetOf<String>()
    val uncertain = history.offline.filter { it.state == DownloadState.PENDING }.mapNotNullTo(hashSetOf()) { it.id }
    val pendingKeys = pending.mapTo(hashSetOf()) { it.first }
    pending.mapNotNullTo(uncertain) { it.second.string("attemptId") }
    for (receipt in downloads) {
        if (!keys.add(receipt.key)) continue
        val attempt = receipt.attemptId?.takeIf(String::isNotBlank)
        if (attempt != null) attempts.add(attempt)
        val action = when {
            receipt.queued -> HistoryAction.VERIFY
            receipt.state == DownloadState.FAILED && receipt.retryable && attempt != null &&
                attempt !in uncertain && receipt.key !in pendingKeys -> HistoryAction.RETRY
            else -> null
        }
        items += offlineItem("receipt/${receipt.key}", receipt.site, receipt.resourceType, receipt.number,
            receipt.submittedAt, receipt.state, action, receipt.key, attempt)
    }
    for ((key, row) in pending) {
        if (!keys.add(key) || row.string("state") != "pending") continue
        val id = row.string("attemptId")?.takeIf(String::isNotBlank)
        if (id != null && !attempts.add(id)) continue
        val site = historySite(row.string("providerId"))
        val verify = HistoryAction.VERIFY.takeIf { site == "one115" && row.string("resourceType") == "subtitle" &&
            !row.string("accountBinding").isNullOrBlank() }
        items += offlineItem("pending/$key", site, row.string("resourceType").orEmpty(), row.string("carNum"),
            row.number("at") ?: 0L, DownloadState.PENDING, verify, key, id)
    }
    history.offline.forEachIndexed { i, row ->
        if (row.id == null || row.id !in attempts) items += offlineItem("offline/$i", row.site, row.type,
            row.number, row.at, row.state)
    }
    return items.sortedByDescending(HistoryItem::at)
}

@OptIn(ExperimentalCoroutinesApi::class)
class HistoryViewModel(
    private val library: HistoryLibrary, private val cloud: CloudRepository, private val saved: SavedStateHandle,
) : SettingsActionModel() {
    private val refresh = MutableStateFlow(0)
    private val receipts = combine(cloud.downloads, refresh) { downloads, _ -> downloads to cloud.pending() }
    private val rows = combine(library.history, receipts) { history, (downloads, pending) ->
        historyItems(history, downloads, pending)
    }.flowOn(Dispatchers.Default)
    internal val query = saved.getStateFlow("historyQuery", "")
    internal val filter = saved.getStateFlow("historyFilter", HistoryFilter.ALL)
    private val source = filter.map { it == HistoryFilter.BROWSE }.distinctUntilChanged().flatMapLatest { browse ->
        if (browse) library.recent.map(::visitItems) else rows
    }
    internal val state = combine(source, query, filter) { items, text, mode ->
        items.filter { it.matches(text, mode) }
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    internal fun search(value: String) { saved["historyQuery"] = value.take(120) }
    internal fun filter(value: HistoryFilter) { saved["historyFilter"] = value }

    internal suspend fun historyWork(number: String) = library.historyWork(number)

    internal fun removeVisit(work: Work) = act {
        work.url?.let { library.removeVisit(it) }
        null
    }

    internal fun clearVisits() = act {
        library.clearVisits()
        "已清空本机浏览记录"
    }

    internal fun perform(item: HistoryItem) = act {
        performHistoryAction(item, rows.first(), undo = { key ->
            library.undo(key)
            library.javDbLinks?.discard(key)
        }, verify = { key -> cloud.verify(key).also { refresh.update { it + 1 } } }, retry = cloud::retry)
    }
}

internal suspend fun performHistoryAction(
    item: HistoryItem, latest: List<HistoryItem>, undo: suspend (String) -> Unit,
    verify: suspend (String) -> Boolean, retry: suspend (String, String) -> String,
): String? {
    val key = item.localKey ?: return null
    // A receipt key can name a later attempt by the time the user confirms the sheet.
    if (item !in latest) return "记录已更新，请重新选择。"
    if (item.action == HistoryAction.UNDO) { undo(key); return "已撤销" }
    return try {
        when (item.action) {
            HistoryAction.RETRY -> {
                val attempt = item.attemptId
                if (attempt.isNullOrBlank() || item.download != DownloadState.FAILED) return "记录已更新，请重新选择。"
                retry(key, attempt)
            }
            HistoryAction.VERIFY -> if (verify(key)) "已核验云盘回执" else "云盘结果仍待核验，未重复投递。"
            else -> null
        }
    } catch (cancel: CancellationException) {
        currentCoroutineContext().ensureActive()
        "云盘操作已中断，请在下载任务中核对。"
    }
}
