package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.design.*

/** Keep one overlay entry while changing between selection, review and the submitted attempt. */
@Composable
fun QuickOfflineSheet(
    state: ResourceUiState, event: (ResourceEvent) -> Unit, copy: (String) -> Unit,
    login: (String) -> Unit, dismiss: () -> Unit, viewTask: (DownloadReceipt) -> Unit = {},
) {
    val work = state.work
    val label = work.displayNumber ?: work.number ?: work.title
    var pending by remember(state.request, work.number) { mutableStateOf<ResourceEvent.Submit?>(null) }
    var submitted by remember(state.request) { mutableStateOf(false) }
    var alternatives by remember(state.request) { mutableStateOf(false) }
    val recommendation = remember(work, state.magnets, state.offline, state.downloads, state.sessions, state.nativeIssue) {
        DownloadRecommendation(work, state.magnets, state.offline.defaultCloud, state.downloads, state.sessions,
            state.offline.fileSelection115, nativeVerified = state.nativeIssue == null)
    }
    fun send(choice: ResourceEvent.Submit) {
        if (submitted || !state.canConfirm(choice)) return
        submitted = true
        pending = choice
        event(choice)
    }
    fun decide(decision: DownloadDecision) {
        when (decision) {
            DownloadDecision.Pick -> alternatives = true
            is DownloadDecision.Confirm -> pending = decision.choice
            is DownloadDecision.Send -> send(decision.choice)
        }
    }
    val activity = LocalContext.current.findActivity()
    DisposableEffect(state.request, activity) {
        onDispose { if (activity?.isChangingConfigurations != true) dismiss() }
    }
    LifecycleResumeEffect(state.request) {
        onPauseOrDispose {
            pending = null
            submitted = false
            event(ResourceEvent.CancelMagnets)
        }
    }
    GlassSheet({ if (pending != null && !submitted) pending = null else dismiss() }) {
        val choice = pending
        if (choice != null) {
            if (submitted) {
                SectionTitle(cloudLabel(choice.site) + " 云盘 · " + label)
                if (state.busy) LoadingProgress()
                if (state.result != null) SubmissionLink(state.result, state.downloads, viewTask)
                else state.message?.let { Text(it, color = jhsPalette.secondary) }
                state.loginSite?.let { site -> TextAction("打开官方登录或验证", { login(site) }) }
                if (!state.busy) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextAction("返回资源", { submitted = false; pending = null })
                    TextAction("完成", dismiss)
                }
            } else ConfirmMagnet(label, choice, state.canConfirm(choice), viewTask, { pending = null },
                state.offline.fileSelection115) {
                if (pending === choice) send(choice)
            }
            return@GlassSheet
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("快速离线下载", Modifier.weight(1f))
            TextAction("关闭", dismiss)
        }
        Text(label, color = jhsPalette.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (state.busy) LoadingProgress()
        if (!state.ready) Text("正在读取站内磁力…", color = jhsPalette.secondary)
        state.nativeIssue?.let { issue ->
            Text("站内磁力读取失败，仍可搜索其他来源。", color = jhsPalette.secondary)
            FilterFlow {
                issue.loginSite?.let { site -> TextAction("登录或验证", { login(site) }) }
                TextAction("重试站内", { event(ResourceEvent.Refresh) }, enabled = !state.busy)
            }
        }
        if (state.result != null) SubmissionLink(state.result, state.downloads, viewTask)
        else state.message?.let { Text(it, color = jhsPalette.secondary) }
        state.loginSite?.let { site -> TextAction("打开官方登录或验证", { login(site) }) }
        val commands = MagnetCommands({ event(ResourceEvent.FindMagnets(it)) },
            { event(ResourceEvent.RetryMagnets) }, { event(ResourceEvent.CancelMagnets) })
        val enabled = !state.busy && state.ready && state.downloadsReady && work.eligible
        if (!alternatives && state.nativeIssue == null && recommendation.magnet != null) {
            RecommendedDownload(recommendation, enabled && !state.magnetSearch.searching, ::decide)
        }
        MagnetOptions(state.magnetResults, state.magnetSearch, work.searchNumber() != null, state.busy && state.ready,
            enabled, copy, commands, state.downloads, viewTask) { site, magnet ->
            decide(recommendation.choose(site, magnet))
        }
    }
}

@Composable
internal fun ConfirmMagnet(
    label: String, choice: ResourceEvent.Submit, valid: Boolean, viewTask: (DownloadReceipt) -> Unit,
    dismiss: () -> Unit, fileSelection115: Boolean, confirm: () -> Unit,
) {
    SectionTitle("确认投递到 " + cloudLabel(choice.site) + " 云盘？")
    Text(label, color = jhsPalette.accent)
    Text(choice.magnet.title.ifBlank { "磁力链接" }, color = jhsPalette.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
    if (choice.magnet.metadata.isNotBlank()) Text(choice.magnet.metadata, color = jhsPalette.secondary)
    if (choice.site == "one115" && fileSelection115) {
        Text("已启用 115 选文件。继续将投递完整资源，无法在这里单独选择文件。", color = jhsPalette.warning)
    }
    if (!valid) Text("账号、资源或回执已变化，请重新选择。", color = jhsPalette.warning)
    else choice.confirmation?.let { plan ->
        plan.warning?.let { Text(it, color = jhsPalette.warning) }
        MagnetReceipts(plan.conflicts, viewTask)
    }
    FlowRow(Modifier.fillMaxWidth().padding(top = JhsSpace.sm), horizontalArrangement = Arrangement.SpaceBetween) {
        TextAction("重新选择", dismiss)
        PrimaryActionButton("确认投递", confirm, enabled = valid)
    }
}
