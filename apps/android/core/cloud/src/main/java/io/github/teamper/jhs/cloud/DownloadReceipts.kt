package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.database.ReceiptRow
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogParser
import io.github.teamper.jhs.parsers.CloudDownloadProtocol
import io.github.teamper.jhs.session.CloudSessionFailure
import io.github.teamper.jhs.session.CloudSessionStatus
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

data class DownloadReceipt(
    val key: String, val number: String, val site: String, val hash: String?,
    val state: DownloadState, val submittedAt: Long,
    val attemptId: String? = null,
    val resourceType: String = "magnet",
    val rename: RenameResult? = null,
    val retryable: Boolean = false,
    val canVerify: Boolean = true,
    val fileSize: Long? = null,
) {
    val queued get() = state.active && canVerify
}

enum class RenameResult(val label: String) {
    RENAMED("已改名"), UNCHANGED("名称已符合模板"), SKIPPED("已跳过改名"), UNCONFIRMED("改名待核实"),
}

data class TaskCounts(val pending: Int, val failed: Int, val unverified: Int = 0) {
    val needsAttention get() = failed > 0 || unverified > 0
    val total get() = pending + failed
}

internal fun List<DownloadReceipt>.counts() = TaskCounts(
    count { it.state.active }, count { it.state == DownloadState.FAILED }, count { it.state == DownloadState.PENDING },
)

internal fun ReceiptRow.decode() = runCatching { Json.parseToJsonElement(value) as? JsonObject }.getOrNull()

// A transport or payload error after dispatch cannot tell us whether the server created the job.
internal suspend fun submissionResponse(site: String, send: suspend () -> JsonObject): JsonObject = try {
    send()
} catch (cancel: CancellationException) {
    throw cancel
} catch (error: Exception) {
    if (error is CloudSessionFailure && error.status != CloudSessionStatus.UNAVAILABLE) throw error
    throw CloudSessionFailure(CloudSessionStatus.UNCERTAIN_DISPATCH,
        if (site == "one115") "115 任务结果待核实。" else "123 任务结果待核实。")
}

// A resource key is reused across attempts. Pin the user's choice before even resolving the resource.
internal fun confirmedFailure(key: String, row: JsonObject, expectedAttemptId: String): DownloadReceipt =
    downloadReceipt(key, row)?.takeIf {
        it.retryable && expectedAttemptId.isNotBlank() && it.attemptId == expectedAttemptId
    } ?: error("回执已更新。")

internal fun checkRetry(item: DownloadReceipt, key: String, latest: JsonObject?, accountBinding: String, uri: String) {
    check(item.key == key && latest?.string("accountBinding") == accountBinding) { "请切换到该回执对应的云盘账号。" }
    check(downloadReceipt(key, latest) == item && item.retryable && latest.string("resource") == uri) {
        "回执已更新。"
    }
}

internal fun authorizedRename115(row: JsonObject, accountBinding: String, currentTemplate: String?): Boolean =
    row.bool("acknowledged115") && row.string("accountBinding") == accountBinding &&
        currentTemplate != null && currentTemplate == row.string("renameTemplate") &&
        (row.string("taskId") != null || row.string("responseHash") != null)

internal fun downloadReceipt(key: String, row: JsonObject): DownloadReceipt? {
    if (row.string("resourceType") == "subtitle") return null
    val number = normalizeNumber(row.string("carNum")) ?: return null
    val site = when (row.string("providerId")) {
        "115", "one115" -> "one115"
        "123", "pan123" -> "pan123"
        else -> return null
    }
    val uncertain = row.string("submissionOutcome") == "unknown" ||
        row.string("submissionOutcome") == null && row.string("errorCode") in setOf("TIMEOUT", "NETWORK_ERROR", "ABORTED")
    val phase = when (row.string("state")) {
        "submitted" -> DownloadState.SUBMITTED
        "downloading" -> DownloadState.DOWNLOADING
        "completed" -> DownloadState.COMPLETED
        "failed" -> if (uncertain) DownloadState.PENDING else DownloadState.FAILED
        "pending" -> DownloadState.PENDING
        else -> return null
    }
    val uri = row.string("resource").orEmpty()
    val ed2k = if (site == "one115") CloudDownloadProtocol.ed2k(uri) else null
    val type = row.string("resourceType") ?: if (ed2k != null) "ed2k" else "magnet"
    val hash = when (type) {
        "ed2k" -> ed2k?.hash
        "magnet" -> CatalogParser.magnetHash(uri)
        else -> null
    }
    val attempt = row.string("attemptId")?.takeIf(String::isNotBlank)
    val bound = !row.string("accountBinding").isNullOrBlank()
    val retryable = phase == DownloadState.FAILED && !attempt.isNullOrBlank() && hash != null && bound && row["work"] is JsonObject
    val canVerify = bound && if (site == "one115") hash != null
        else !row.string("taskId").isNullOrBlank() || !row.string("resolutionId").isNullOrBlank()
    return DownloadReceipt(key, number, site, hash, phase, row.number("at") ?: 0, attempt, type,
        RenameResult.entries.find { it.name == row.string("renameResult") }, retryable, canVerify, ed2k?.size)
}

internal fun matches115Source(row: JsonObject, receipt: DownloadReceipt, task: CloudTask): Boolean {
    val hash = receipt.hash ?: return false
    val target = task.target115
    val source = target?.sourceHash
    if (source != null && !source.equals(hash, true)) return false
    val returnedHash = row.string("responseHash")
    if (returnedHash != null && !task.hash.equals(returnedHash, true)) return false
    if (receipt.resourceType != "ed2k") return task.hash.equals(hash, true)
    val file = CloudDownloadProtocol.ed2k(row.string("resource") ?: return false) ?: return false
    // 115's info_hash for ED2K can be an unrelated 40-digit job hash. Prefer the file hash AND byte count.
    if (source != null) return file.hash == source && file.size == target.ed2kSize
    return returnedHash != null || (row.string("taskId") != null && row.string("taskId") == target?.taskId)
}

private fun CloudTask.jobId(site: String) = if (site == "one115") target115?.taskId else id

internal data class TaskPage(val items: List<CloudTask>, val more: Boolean, val total: Long?, val count: Long? = null)

internal suspend fun readTaskSnapshot(read: suspend (Int) -> TaskPage): List<CloudTask>? {
    val tasks = mutableListOf<CloudTask>()
    var first: TaskPage? = null
    for (page in 1..5) {
        val batch = read(page)
        if (first == null) first = batch
        if (batch.total != first.total || batch.count != first.count) return null
        if (batch.items.isEmpty() && (page != 1 || batch.more)) return null
        tasks += batch.items
        if (!batch.more) return tasks.takeIf { batch.total == null || batch.total == it.size.toLong() }
    }
    return null
}

// Manual verification is scoped to one receipt, but ownership must be unique across the account.
internal fun uniqueMatches(
    drafts: List<Pair<DownloadReceipt, JsonObject>>, tasks: List<CloudTask>, requested: Set<String>,
    report: (Verification) -> Unit = {},
) = drafts.mapNotNull { (item, row) ->
    lookup(row, item, tasks) { if (item.key in requested) report(it) }?.let { Triple(item, row, it) }
}.groupBy { it.third }.values.mapNotNull { matches ->
    if (matches.size > 1 && matches.any { it.first.key in requested }) report(Verification.AMBIGUOUS)
    matches.singleOrNull()?.takeIf { it.first.key in requested }
}

internal fun matchDownload(row: JsonObject, receipt: DownloadReceipt, tasks: List<CloudTask>): CloudTask? =
    lookup(row, receipt, tasks) {}

// 123 resource IDs and task IDs are separate namespaces. Never infer completion from a name or a page position.
private fun lookup(
    row: JsonObject, receipt: DownloadReceipt, tasks: List<CloudTask>, report: (Verification) -> Unit,
): CloudTask? {
    fun unresolved(reason: Verification): CloudTask? { report(reason); return null }
    val task = row.string("taskId")?.takeIf(String::isNotBlank)
    val previous = row["previousTasks"].arrayValue().mapNotNull { it.stringValue() }.toSet()
    val resource = row.string("resolutionId")?.takeIf(String::isNotBlank)
    val candidates = tasks.filter {
        when {
            task != null -> it.jobId(receipt.site) == task
            it.jobId(receipt.site) in previous -> false
            receipt.site == "one115" -> matches115Source(row, receipt, it)
            else -> resource != null && it.hash == resource
        }
    }
    if (candidates.isEmpty()) return unresolved(Verification.NOT_FOUND)
    val match = candidates.singleOrNull() ?: return unresolved(Verification.AMBIGUOUS)
    val inconsistent = if (receipt.site == "one115") !matches115Source(row, receipt, match)
        else match.hash != null && resource != null && match.hash != resource
    // A resource-only match cannot disambiguate conflicting rows carrying the same job ID.
    val job = match.jobId(receipt.site)
    if (inconsistent || job != null && (job in previous || tasks.count { it.jobId(receipt.site) == job } != 1))
        return unresolved(Verification.AMBIGUOUS)
    return if (match.progress == DownloadState.PENDING) unresolved(Verification.UNKNOWN) else match
}

// Before re-submitting, ignore old failed jobs only when their identities are durable and unambiguous.
internal fun failedTaskIds(
    site: String, row: JsonObject, receipt: DownloadReceipt, tasks: List<CloudTask>, resolvedId: String? = null,
): List<String>? {
    if (receipt.state != DownloadState.FAILED || receipt.site != site || !receipt.retryable) return null
    val old = row.string("taskId")
    val previous = row["previousTasks"].arrayValue().mapNotNull { it.stringValue() }.toSet() + listOfNotNull(old)
    val resolution = row.string("resolutionId")
    val responseHash = row.string("responseHash")
    val associated = tasks.filter { task ->
        when {
            task.jobId(site) in previous -> true
            site == "pan123" -> task.hash != null && (task.hash == resolution || task.hash == resolvedId)
            else -> task.hash.equals(receipt.hash, true) || task.target115?.sourceHash == receipt.hash ||
                responseHash != null && task.hash.equals(responseHash, true)
        }
    }
    if (associated.any { it.progress != DownloadState.FAILED }) return null
    val ids = associated.map { task ->
        val id = task.jobId(site) ?: return null
        if (id == old) {
            if (site == "pan123" && resolution != null && task.hash != null && task.hash != resolution) return null
            if (site == "one115" && !matches115Source(row, receipt, task)) return null
        }
        id
    }
    val relevant = ids.toSet()
    if (relevant.size != ids.size || tasks.count { it.jobId(site) in relevant } != ids.size) return null
    return (ids + previous).distinct()
}

internal fun completedWork(receipt: DownloadReceipt, row: JsonObject, task: CloudTask, enabled: Boolean): Work? {
    if (!enabled || !receipt.state.active || task.progress != DownloadState.COMPLETED || receipt.hash == null) return null
    if (matchDownload(row, receipt, listOf(task)) == null) return null
    val data = row["work"] as? JsonObject ?: return null
    return savedWork(data).takeIf { it.eligible && it.number == receipt.number }
}
