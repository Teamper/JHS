package io.github.teamper.jhs.android

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.DetailAction
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.collect
import top.yukonga.miuix.kmp.basic.Text

sealed interface EditSheet {
    data class Rating(val work: Work) : EditSheet
    data class Membership(val works: List<Work>) : EditSheet
    data class Statuses(val works: List<Work>) : EditSheet
    data class Remove(val works: List<Work>) : EditSheet
}

@Composable
fun QuickSheet(
    work: Work, onDismiss: () -> Unit, copy: (String) -> Unit, edit: (WorkEdit) -> Unit,
    options: (EditSheet) -> Unit, select: () -> Unit, resource: (DetailAction) -> Unit,
) {
    GlassSheet(onDismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionTitle(work.number ?: work.title)
            work.number?.let { Pill("复制番号", { copy(it) }, compact = true, icon = Glyph.COPY) }
            if (work.eligible) {
                ChipRail {
                    for (status in Status.entries) {
                        Pill(status.label, { edit(WorkEdit.Flag(status, work.flags and status.bit == 0)) },
                            active = work.flags and status.bit != 0, compact = true, icon = status.glyph())
                    }
                }
                Group {
                    SettingRow("个人评分与备注", work.personalRating?.toString(), { options(EditSheet.Rating(work)) }, icon = Glyph.STAR)
                    SettingRow("加入清单", onClick = { options(EditSheet.Membership(listOf(work))) })
                    SettingRow("多选", onClick = select)
                }
            }
            Group {
                for (action in listOf(DetailAction.LONG, DetailAction.ORIGINAL, DetailAction.CLOUD)) {
                    if (!work.source.online && action == DetailAction.ORIGINAL) continue
                    SettingRow(action.label, onClick = { resource(action) })
                }
            }
            if (work.eligible) ChipRail {
                for (days in listOf(1L, 3L, 7L)) Pill("暂缓 $days 天", { edit(WorkEdit.Snooze(days)) }, compact = true)
                Pill("跳过", { edit(WorkEdit.Dismiss) }, compact = true)
            }
        }
    }
}

@Composable
fun WorkEditSheet(sheet: EditSheet, collections: Map<String, String>, dismiss: () -> Unit, submit: (List<Work>, WorkEdit) -> Unit) {
    GlassSheet(dismiss) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (sheet) {
                is EditSheet.Rating -> {
                    val work = sheet.work
                    var selected by remember(work.key) { mutableStateOf(work.personalRating) }
                    var note by remember(work.key) { mutableStateOf(work.note) }
                    SectionTitle("个人评分与备注")
                    ChipRail {
                        for (stars in 1..5) Pill(stars.toString(), { selected = stars.takeUnless { selected == stars } },
                            active = selected == stars, compact = true, icon = Glyph.STAR)
                    }
                    SearchField(note, { note = it.take(1200) }, "备注", singleLine = false)
                    Pill("保存", { submit(listOf(work), WorkEdit.Rating(selected, note)) }, active = true)
                }
                is EditSheet.Membership -> {
                    SectionTitle("本地清单")
                    if (collections.isEmpty()) Text("可在「我的 → 本地清单」新建清单", color = jhsPalette.secondary)
                    else for ((id, label) in collections) {
                        val checked = sheet.works.all { id in it.collections }
                        SettingRow(label, checked = checked,
                            onClick = { submit(sheet.works, WorkEdit.Membership(id, !checked)) })
                    }
                }
                is EditSheet.Statuses -> {
                    SectionTitle("批量状态")
                    for (status in Status.entries) {
                        val checked = sheet.works.all { it.flags and status.bit != 0 }
                        SettingRow(status.label, checked = checked, icon = status.glyph(),
                            onClick = { submit(sheet.works, WorkEdit.Flag(status, !checked)) })
                    }
                }
                is EditSheet.Remove -> {
                    SectionTitle("移出 ${sheet.works.size} 部作品")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill("取消", dismiss)
                        Pill("移出片库", { submit(sheet.works, WorkEdit.Remove) }, active = true)
                    }
                }
            }
        }
    }
}

@Composable
fun PersonPage(
    actor: Actor, summary: WorkspaceSummary, compact: Boolean, padding: PaddingValues, selected: Set<String>,
    vm: JhsViewModel, open: (Work) -> Unit, more: (Work) -> Unit, onVisible: (List<Work>) -> Unit,
    sessionRevision: Int, openSession: () -> Unit, openLegacySite: (String) -> Unit,
) {
    var result by remember(actor.key) { mutableStateOf(CatalogPage()) }
    var page by rememberSaveable(actor.key) { mutableIntStateOf(1) }
    var issue by remember(actor.key) { mutableStateOf<Exception?>(null) }
    var loading by remember(actor.key) { mutableStateOf(false) }
    var retry by remember(actor.key) { mutableIntStateOf(0) }
    var works by remember(actor.key) { mutableStateOf(emptyList<Work>()) }
    val saved = summary.actors.any { it.key == actor.key }
    var appliedSession by remember { mutableIntStateOf(sessionRevision) }
    LaunchedEffect(sessionRevision) {
        if (appliedSession != sessionRevision && (issue is CatalogAccessRequired || loading)) retry++
        appliedSession = sessionRevision
    }
    LaunchedEffect(actor.key, page, retry) {
        if (!actor.source.online) return@LaunchedEffect
        loading = true
        issue = null
        try {
            val new = vm.actor(actor, page)
            result = if (page == 1) new else new.copy(works = (result.works + new.works).distinctBy(Work::key))
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { issue = error }
        finally { loading = false }
    }
    val sourceWorks = if (actor.source.online) result.works else summary.updates
        .filter { it.actor.key == actor.key }.map { it.work }.distinctBy(Work::key)
    LaunchedEffect(sourceWorks) { vm.project(sourceWorks).collect { works = it } }
    SideEffect { onVisible(works) }
    WorkWall(works, compact, selected, padding, top = {
        Group {
            SettingRow(result.actor?.name ?: actor.name, if (saved) "已关注" else "关注", icon = Glyph.PERSON,
                onClick = { vm.follow(result.actor ?: actor, !saved) })
            if (!actor.source.online) SettingRow("打开原站", onClick = {
                openLegacySite(actor.source.origin + "/star/" + actor.id)
            })
        }
    }, end = {
        val next = result.nextPage
        if (loading) Text("正在读取作品…", color = jhsPalette.secondary)
        else if (issue != null) Column {
            Text(operationError(requireNotNull(issue), "演员作品读取失败。"), color = jhsPalette.secondary)
            ChipRail {
                Pill("重试", { retry++ }, compact = true)
                if (issue is CatalogAccessRequired) Pill("打开官方登录或验证", openSession, compact = true)
            }
        } else if (next != null) Pill("下一页", { page = next }, compact = true)
    }, open = open, more = more)
}
