package io.github.teamper.jhs.mine

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.sync.RecordCounts
import io.github.teamper.jhs.sync.RestorePreview
import io.github.teamper.jhs.sync.RestoreSource

@Composable
internal fun RestoreSheet(session: RestoreSession) {
    val state by session.state.collectAsStateWithLifecycle()
    DisposableEffect(session) { onDispose { session.cancel() } }
    val current = state ?: return
    GlassSheet(session::cancel) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            when (current) {
                RestoreStep.Loading -> {
                    SectionTitle("正在比对本机数据")
                    LoadingProgress()
                    TextAction("取消", session::cancel)
                }
                RestoreStep.Applying -> {
                    SectionTitle("正在核对来源并恢复")
                    LoadingProgress()
                }
                is RestoreStep.Ready -> RestoreDetails(current.preview, current.caption, session)
                is RestoreStep.Result -> {
                    Text(current.message, style = MaterialTheme.typography.titleMedium,
                        color = if (current.failed) jhsPalette.danger else jhsPalette.text)
                    TextAction("关闭", session::cancel)
                }
            }
        }
    }
}

@Composable
private fun RestoreDetails(preview: RestorePreview, caption: String?, session: RestoreSession) {
    val importing = preview.source == RestoreSource.FILE || preview.source == RestoreSource.ENCRYPTED_FILE
    SectionTitle(when (preview.source) {
        RestoreSource.FILE -> "导入预览"
        RestoreSource.ENCRYPTED_FILE -> "加密备份导入预览"
        RestoreSource.SNAPSHOT -> "本机恢复点预览"
        RestoreSource.WEBDAV -> "WebDAV 恢复预览"
    })
    if (!caption.isNullOrBlank()) Text(caption, color = jhsPalette.text, style = MaterialTheme.typography.bodyMedium)
    val layout = when (preview.includeLayout) {
        true -> "同时恢复快照中的布局。"
        false -> "保留本机布局。"
        null -> "备份中未提供的类别会保留。"
    }
    Text(layout + "本机专属设置会保留。", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
    Group {
        CounterRow("合计", preview.total)
        for ((domain, counts) in preview.counts) CounterRow(domainNames[domain] ?: domain, counts)
    }
    Text("确认后将替换对应类别。若本机已有数据，会先创建恢复点，最多保留最近 10 个。",
        style = MaterialTheme.typography.bodySmall, color = jhsPalette.secondary)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        TextAction("取消", session::cancel)
        PrimaryActionButton(if (importing) "确认导入" else "确认恢复", session::confirm)
    }
}

@Composable
private fun CounterRow(name: String, counts: RecordCounts) {
    Column(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.sm, vertical = JhsSpace.xs)) {
        Text(name, color = jhsPalette.text, style = MaterialTheme.typography.titleSmall)
        FilterFlow {
            Text("新增 ${counts.added}", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            Text("更新 ${counts.updated}", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            Text("保留 ${counts.retained}", color = jhsPalette.secondary, style = MaterialTheme.typography.bodySmall)
            Text("将移除 ${counts.removed}", style = MaterialTheme.typography.bodySmall,
                color = if (counts.removed > 0) jhsPalette.danger else jhsPalette.secondary)
        }
    }
}

private val domainNames = mapOf(
    "car_list" to "片库作品", "personal_ratings" to "个人评分", "favorite_actresses" to "关注演员",
    "new_video_decisions" to "追新处理记录", "blacklist" to "屏蔽演员", "blacklist_car_list" to "屏蔽作品",
    "filter_keyword_title" to "标题关键词", "filter_keyword_review" to "评论关键词", "highlighted_tags" to "高亮标签",
    "setting" to "设置项", "activity_log" to "操作记录", "offline_history" to "离线历史",
)
