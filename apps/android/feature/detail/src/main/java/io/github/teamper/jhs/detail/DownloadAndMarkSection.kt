package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbTabs

@Composable
internal fun RecommendedDownload(
    recommendation: DownloadRecommendation, enabled: Boolean, choose: (DownloadDecision) -> Unit,
) {
    val magnet = recommendation.magnet
    if (magnet != null) {
        Text(magnet.tags(), color = jhsPalette.secondary, style = MaterialTheme.typography.bodyMedium,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(JhsSpace.xs))
    }
    if (magnet != null && recommendation.site == null) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            for (site in listOf("one115", "pan123")) {
                val decision = recommendation.choose(site, magnet)
                PrimaryActionButton(if (decision == DownloadDecision.Pick) cloudLabel(site) + " · 换资源"
                    else "下载到 " + cloudLabel(site), { choose(decision) }, Modifier.weight(1f), enabled)
            }
        }
    } else PrimaryActionButton(recommendation.label, { choose(recommendation.primary) },
        Modifier.fillMaxWidth().testTag("recommended-download"), enabled)
}

@Composable
internal fun DownloadAndMarkSection(
    work: Work, recommendation: DownloadRecommendation, preview: MagnetPreview, enabled: Boolean,
    downloads: List<DownloadReceipt>, receipts: List<DownloadReceipt>, choose: (DownloadDecision) -> Unit,
    pick: (Magnet?) -> Unit, tasks: () -> Unit, viewTask: (DownloadReceipt) -> Unit, login: (String) -> Unit,
    flag: (Status) -> Unit, rate: () -> Unit, membership: () -> Unit, action: (DetailAction) -> Unit, modifier: Modifier,
) {
    Column(modifier.fillMaxWidth().detailCard().padding(horizontal = JhsSpace.md, vertical = JhsSpace.sm)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            DetailHeading("下载和标记", Modifier.weight(1f))
            TextAction(if (receipts.isEmpty()) "下载任务" else "查看任务", tasks, icon = Glyph.HISTORY)
        }
        RecommendedDownload(recommendation, enabled && !preview.busy, choose)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            TextAction("切换云盘", { pick(recommendation.magnet) }, icon = Glyph.CLOUD)
            TextAction("换资源", { pick(null) }, icon = Glyph.DOWNLOAD)
        }
        MagnetFeedback(preview, login, downloads, viewTask)
        if (preview.result == null && receipts.isNotEmpty()) {
            val latest = receipts.maxBy { it.submittedAt }
            Text(cloudLabel(latest.site) + " 云盘 · " + latest.state.label, color = jhsPalette.secondary,
                style = MaterialTheme.typography.bodySmall)
        }
        HorizontalDivider(Modifier.padding(vertical = JhsSpace.xs), color = jhsPalette.hairline)
        Row(Modifier.fillMaxWidth()) {
            for (status in listOf(Status.FAVORITE, Status.WATCHED, Status.DOWNLOADED)) {
                StatusToggle(status, work.flags and status.bit != 0, { flag(status) }, Modifier.weight(1f), work.eligible)
            }
        }
        FilterFlow {
            TextAction("评分与备注" + (work.personalRating?.let { " · $it/5" } ?: ""), rate,
                enabled = work.eligible, icon = Glyph.STAR)
            TextAction("加入清单" + (if (work.collections.isEmpty()) "" else " · ${work.collections.size}"),
                membership, enabled = work.eligible, icon = Glyph.LIST)
        }
        if (JavDbTabs.supports(work)) {
            HorizontalDivider(color = jhsPalette.hairline)
            FilterFlow {
                TextAction("原站想看", { action(DetailAction.WANTED) }, enabled = work.eligible)
                TextAction("原站看过", { action(DetailAction.WATCHED) }, enabled = work.eligible)
                TextAction("个人清单", { action(DetailAction.COLLECTIONS) })
            }
        }
    }
}
