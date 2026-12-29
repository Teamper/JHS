package io.github.teamper.jhs.detail

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.model.Magnet
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.normalizeNumber
import io.github.teamper.jhs.parsers.CatalogParser

private fun Work.nativeMatches(): Set<Pair<String, String>> {
    val code = normalizeNumber(searchNumber()) ?: return emptySet()
    val exact = Regex("(?<![a-z0-9])(?:" + libraryNumberAliases(code).joinToString("|") { Regex.escape(it) } +
        ")(?![a-z0-9])", RegexOption.IGNORE_CASE)
    return magnets.mapNotNullTo(hashSetOf()) {
        if (exact.containsMatchIn(it.title) && CatalogParser.magnetHash(it.uri) != null) it.uri to it.title else null
    }
}

// MagnetResults already applies MagnetRanking. Source ownership must survive external enrichment.
internal fun directMagnet(work: Work, items: List<Magnet>, matches: Set<Pair<String, String>> = work.nativeMatches()) =
    items.firstOrNull { (it.uri to it.title) in matches }

internal sealed interface DownloadDecision {
    data object Pick : DownloadDecision
    data class Confirm(val choice: ResourceEvent.Submit) : DownloadDecision
    data class Send(val choice: ResourceEvent.Submit) : DownloadDecision
}

internal class DownloadRecommendation(
    private val work: Work, private val ranked: List<Magnet>, defaultCloud: String?,
    private val receipts: List<DownloadReceipt>, private val sessions: Map<String, Int>,
    private val fileSelection115: Boolean = false, nativeVerified: Boolean = true,
) {
    private val matches = if (nativeVerified) work.nativeMatches() else emptySet()
    val magnet = directMagnet(work, ranked, matches)
    val site = defaultCloud?.takeIf { it == "pan123" || it == "one115" && !fileSelection115 }
    val primary = if (site != null && magnet != null) choose(site, magnet) else DownloadDecision.Pick
    val label = when (primary) {
        DownloadDecision.Pick -> if (magnet != null && site != null) "下载其他版本" else "选资源下载"
        is DownloadDecision.Send -> "一键下载到 " + cloudLabel(primary.choice.site)
        is DownloadDecision.Confirm -> "确认下载到 " + cloudLabel(primary.choice.site)
    }

    fun choose(destination: String, item: Magnet): DownloadDecision {
        if (!work.eligible || item !in ranked) return DownloadDecision.Pick
        val plan = receipts.downloadPlan(work.number, destination, item.uri) ?: return DownloadDecision.Pick
        if (plan.existing.isNotEmpty()) return DownloadDecision.Pick
        val choice = ResourceEvent.Submit(destination, item, plan.takeIf { it.conflicts.isNotEmpty() }, sessions[destination])
        return if (site == null || destination == "one115" && fileSelection115 || choice.confirmation != null ||
            (item.uri to item.title) !in matches) DownloadDecision.Confirm(choice)
        else DownloadDecision.Send(choice)
    }
}

internal fun Magnet.tags(): String = listOfNotNull(
    quality().takeIf { it > 0 }?.let { "${it}p" }, "中文字幕".takeIf { subtitle },
    magnetSize.find(metadata)?.value ?: magnetSize.find(title)?.value,
).joinToString(" · ").ifBlank { title.ifBlank { "站内磁力" } }

internal val magnetSize = Regex("""(?i)\d+(?:\.\d+)?\s*[KMGT]i?B""")
