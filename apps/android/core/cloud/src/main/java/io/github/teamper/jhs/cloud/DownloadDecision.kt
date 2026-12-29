package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.model.CloudTask
import io.github.teamper.jhs.model.normalizeNumber
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.CloudDownloadProtocol
import io.github.teamper.jhs.session.CloudSessionStatus

/** Only a local key and its particular attempt can identify a task. Old imports lack attempt IDs. */
data class DownloadTarget(val key: String, val attemptId: String?, val legacyTime: Long? = null) {
    fun resolve(rows: List<DownloadReceipt>) = rows.singleOrNull { it.target == this }
}

val DownloadReceipt.target get() = DownloadTarget(key, attemptId, submittedAt.takeIf { attemptId == null })

data class SubmissionResult(
    val message: String,
    val receipt: DownloadReceipt? = null,
    val failure: CloudSessionStatus? = null,
)

/** A confirmation covers exactly the displayed destination, resource and related local attempts. */
@ConsistentCopyVisibility
data class DownloadPlan internal constructor(
    val number: String, val site: String, private val hash: String, private val size: Long?,
    val existing: List<DownloadReceipt>, val conflicts: List<DownloadReceipt>,
) {
    fun accepts(confirmation: DownloadPlan?): Boolean {
        if (existing.isNotEmpty()) return false
        if (confirmation == null) return conflicts.isEmpty()
        // The ED2K preflight can replace an FC2 alias with the single saved library number.
        return confirmation.number in libraryNumberAliases(number) && confirmation.copy(number = number) == this
    }

    val warning: String? get() {
        if (conflicts.isEmpty()) return null
        val otherDrive = conflicts.any { it.site != site }
        val otherResource = conflicts.any { !it.hash.equals(hash, true) || it.fileSize != size }
        val reason = when {
            otherDrive && otherResource -> "同番号已有其他资源，且涉及另一云盘"
            otherResource -> "同番号已有其他资源"
            else -> "另一云盘已有这条资源"
        }
        return "$reason。继续将新增任务，原任务不会取消。"
    }
}

fun List<DownloadReceipt>.downloadPlan(number: String?, site: String, uri: String): DownloadPlan? {
    val code = normalizeNumber(number) ?: return null
    val aliases = libraryNumberAliases(code)
    if (site != "one115" && site != "pan123") return null
    val file = if (site == "one115") CloudDownloadProtocol.ed2k(uri) else null
    val hash = file?.hash ?: CatalogParser.magnetHash(uri) ?: return null
    val type = if (file == null) "magnet" else "ed2k"
    val existing = mutableListOf<DownloadReceipt>()
    val conflicts = mutableListOf<DownloadReceipt>()
    for (row in this) {
        val same = row.resourceType == type && row.hash.equals(hash, true) && row.fileSize == file?.size
        if (same && row.site == site) existing += row
        else if (same || row.number in aliases) conflicts += row
    }
    return DownloadPlan(code, site, hash, file?.size, existing.sortedBy { it.key }, conflicts.sortedBy { it.key })
}

enum class Verification(val message: String) {
    VERIFIED("已核实云盘状态。"),
    INCOMPLETE("未读完云盘任务列表。请在云盘核对或精简旧任务后再核实。"),
    AMBIGUOUS("云盘任务匹配不唯一或标识冲突。请到对应云盘核对任务，暂勿重复投递。"),
    NOT_FOUND("暂未找到对应任务。请稍后再核实，或到对应云盘检查。"),
    UNKNOWN("云盘进度尚未确认。请稍后再核实，暂勿重复投递。"),
    ACCOUNT("账号不符。请在设置中切换至原云盘账号后再核实。"),
    STALE("这次回执已更新，请返回全部任务重新选择。"),
    LEGACY("旧回执缺少身份或任务标识，请到对应云盘手动核对。"),
}

data class DownloadPage(val items: List<CloudTask>, val issue: Verification? = null)
