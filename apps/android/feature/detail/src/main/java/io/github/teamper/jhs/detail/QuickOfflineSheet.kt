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
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.design.*

/** List actions always require a choice and confirmation, even for a single native result. */
@Composable
fun QuickOfflineSheet(
    state: ResourceUiState, event: (ResourceEvent) -> Unit, copy: (String) -> Unit,
    login: (String) -> Unit, dismiss: () -> Unit, viewTask: (DownloadReceipt) -> Unit = {},
) {
    val work = state.work
    val label = work.displayNumber ?: work.number ?: work.title
    var pending by remember(state.request, work.number) { mutableStateOf<ResourceEvent.Submit?>(null) }
    val activity = LocalContext.current.findActivity()
    DisposableEffect(state.request, activity) {
        onDispose { if (activity?.isChangingConfigurations != true) dismiss() }
    }
    LifecycleResumeEffect(state.request) {
        onPauseOrDispose {
            pending = null
            event(ResourceEvent.CancelMagnets)
        }
    }
    GlassSheet(dismiss) {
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
        MagnetOptions(state.magnetResults, state.magnetSearch, work.searchNumber() != null, state.busy && state.ready,
            !state.busy && state.downloadsReady && work.eligible, copy, commands, state.downloads, viewTask) { site, magnet ->
            val plan = state.downloads.downloadPlan(work.number, site, magnet.uri) ?: return@MagnetOptions
            pending = ResourceEvent.Submit(site, magnet, plan.takeIf { it.conflicts.isNotEmpty() }, state.sessions[site])
        }
    }
    pending?.let { choice ->
        var submitted by remember(choice) { mutableStateOf(false) }
        GlassSheet({ pending = null }) {
            if (submitted) {
                SectionTitle(cloudLabel(choice.site) + " 云盘 · " + label)
                if (state.busy) LoadingProgress()
                if (state.result != null) SubmissionLink(state.result, state.downloads, viewTask)
                else state.message?.let { Text(it, color = jhsPalette.secondary) }
                state.loginSite?.let { site -> TextAction("打开官方登录或验证", { login(site) }) }
                if (!state.busy) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextAction("返回资源", { pending = null })
                    TextAction("完成", dismiss)
                }
                return@GlassSheet
            }
            ConfirmMagnet(label, choice, state.canConfirm(choice), viewTask, { pending = null }) {
                if (!submitted && pending === choice && state.canConfirm(choice)) {
                    submitted = true
                    event(choice)
                }
            }
        }
    }
}

@Composable
internal fun ConfirmMagnet(
    label: String, choice: ResourceEvent.Submit, valid: Boolean, viewTask: (DownloadReceipt) -> Unit,
    dismiss: () -> Unit, confirm: () -> Unit,
) {
    SectionTitle("确认投递到 " + cloudLabel(choice.site) + " 云盘？")
    Text(label, color = jhsPalette.accent)
    Text(choice.magnet.title.ifBlank { "磁力链接" }, color = jhsPalette.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
    if (choice.magnet.metadata.isNotBlank()) Text(choice.magnet.metadata, color = jhsPalette.secondary)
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
