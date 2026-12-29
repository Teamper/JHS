package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbTabs
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The intent is part of the receipt write. Old submitted receipts never acquire one on refresh. */
internal const val ACCEPTED_EFFECT = "acceptedDownloadEffect"

internal fun JsonObject.withAcceptedEffect(previous: DownloadState): JsonObject {
    val attempt = string("attemptId")?.takeIf(String::isNotBlank) ?: return this
    if (previous != DownloadState.PENDING || string("submissionOutcome") != "confirmed" ||
        string("state") !in setOf("submitted", "downloading", "completed")) return this
    return JsonObject(this + (ACCEPTED_EFFECT to JsonPrimitive(attempt)))
}

internal class AcceptedDownloadEffect private constructor(val attempt: String, private val work: Work) {
    // The receipt database is separate from the library. Commit the local consumption marker
    // alongside StateService.edit, so even a crash before acknowledging the receipt is safe.
    suspend fun apply(library: LibraryStore, markDownloaded: suspend (Work) -> Unit) = library.atomic {
        val marker = "jhs_local_accepted_download_v1:$attempt"
        if (domain(marker) != null) return@atomic
        val candidates = remoteCandidates(requireNotNull(work.number))
        val local = candidates.singleOrNull()
        check(candidates.size <= 1 && local?.eligible != false &&
            !(local != null && JavDbTabs.supports(local) && JavDbTabs.supports(work) && local.id != work.id)) {
            "片库中存在多条同番号记录，请先核对。"
        }
        markDownloaded(work.copy(number = local?.number ?: work.number))
        store(marker, JsonPrimitive(true))
    }

    companion object {
        fun from(row: JsonObject): AcceptedDownloadEffect? {
            val attempt = row.string(ACCEPTED_EFFECT) ?: return null
            val receipt = downloadReceipt("", row) ?: return null
            if (receipt.attemptId != attempt || receipt.hash == null || row.string("accountBinding").isNullOrBlank() ||
                row.string("submissionOutcome") != "confirmed" || receipt.state == DownloadState.PENDING) return null
            val work = savedWork(row["work"].objectValue())
            if (!work.eligible || work.number != receipt.number) return null
            return AcceptedDownloadEffect(attempt, work)
        }
    }
}
