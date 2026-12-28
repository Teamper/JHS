package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.model.*
import java.time.Instant
import kotlinx.serialization.json.*

data class LibraryHistory(val operations: List<HistoryOperation>, val offline: List<OfflineAttempt>)

data class HistoryOperation(
    val localId: String?, val label: String, val numbers: List<String>, val at: Long, val undone: Boolean,
    val pending: Boolean = false,
)

data class OfflineAttempt(
    val id: String?, val site: String?, val type: String, val number: String?, val at: Long, val state: DownloadState,
)

// Only the native operations table can confer undo rights. Portable activity entries are
// informational, even when they carry a full copy of the old work or an undoState field.
internal fun libraryHistory(local: List<OperationRow>, domains: Map<String, JsonElement>): LibraryHistory {
    val ids = local.mapTo(hashSetOf(), OperationRow::id)
    val operations = local.mapTo(mutableListOf()) {
        val changes = runCatching { Json.parseToJsonElement(it.changes).arrayValue() }.getOrNull()
        HistoryOperation(it.id, it.label, changes?.numbers().orEmpty(), timestamp(it.createdAt), it.undone)
    }
    for (value in domains["activity_log"].objectValue()["entries"].arrayValue()) {
        val entry = value as? JsonObject ?: continue
        val id = entry.string("id")
        if (!id.isNullOrBlank() && !ids.add(id)) continue
        val changes = entry["changes"].arrayValue()
        val reverted = changes.isNotEmpty() && changes.all { it.objectValue().string("undoState") == "reverted" }
        operations += HistoryOperation(null, activityLabel(entry.string("type")), changes.numbers(),
            timestamp(entry.string("createdAt")), reverted, entry.string("commitState") == "pending")
    }
    val offline = domains["offline_history"].arrayValue().mapNotNull { value ->
        val entry = value as? JsonObject ?: return@mapNotNull null
        val outcome = entry.string("submissionOutcome")
        val status = entry.string("status")
        val state = when {
            outcome == "unknown" || status == "pending" -> DownloadState.PENDING
            status == "failed" && outcome.isNullOrBlank() &&
                entry.string("errorCode") in setOf("TIMEOUT", "NETWORK_ERROR", "ABORTED") -> DownloadState.PENDING
            status == "failed" -> DownloadState.FAILED
            status == "submitted" -> DownloadState.SUBMITTED
            status == "downloading" -> DownloadState.DOWNLOADING
            status == "completed" -> DownloadState.COMPLETED
            else -> DownloadState.PENDING
        }
        val type = entry.string("resourceType")?.takeIf { it in setOf("magnet", "ed2k", "subtitle") } ?: when {
            entry.string("resource")?.startsWith("ed2k:", ignoreCase = true) == true -> "ed2k"
            entry.string("resource")?.startsWith("magnet:", ignoreCase = true) == true -> "magnet"
            else -> "other"
        }
        OfflineAttempt(entry.string("id")?.takeIf(String::isNotBlank), historySite(entry.string("providerId")),
            type, historyNumber(entry.string("carNum")), timestamp(entry.string("createdAt")), state)
    }
    return LibraryHistory(operations, offline)
}

fun historySite(id: String?) = when (id) {
    "115", "one115" -> "one115"
    "123", "pan123" -> "pan123"
    else -> null
}

private val numberPattern = Regex("[\\p{L}\\p{N}._-]{1,80}")
fun historyNumber(value: String?) = normalizeNumber(value?.takeIf { it.length <= 100 })?.takeIf(numberPattern::matches)

private fun JsonArray.numbers() = mapNotNull { historyNumber(it.objectValue().string("carNum")) }.distinct()

private fun timestamp(value: String?) = value?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L

private fun activityLabel(type: String?) = when (type) {
    "personal-rating" -> "更新个人评分"
    "detail-remark" -> "编辑作品备注"
    "manual-car-number-import", "javdb-list-import" -> "导入作品"
    "record-delete" -> "移出片库"
    "collection-membership" -> "更新清单"
    "new-video-decision", "new-video-remove", "new-video-batch-state" -> "处理新作"
    "actor-page-block" -> "屏蔽演员作品"
    "offline-mark-downloaded" -> "标记已下载"
    "history-edit" -> "编辑作品"
    "history-batch-state", "list-batch-state", "actor-page-batch-state" -> "批量更新状态"
    "state-patch", "history-state", "list-card-state", "detail-state", "legacy-save", "legacy-update" -> "更新作品状态"
    else -> "操作记录"
}
