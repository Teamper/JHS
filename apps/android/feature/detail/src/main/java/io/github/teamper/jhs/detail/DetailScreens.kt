package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first
import top.yukonga.miuix.kmp.basic.Text

@Composable
fun WorkDetailScreen(
    state: DetailUiState, event: (DetailUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    copy: (String) -> Unit, rate: (Work) -> Unit, more: (Work) -> Unit,
    resource: (Work, DetailAction) -> Unit, open: (Work) -> Unit, actor: (Actor) -> Unit, login: (String) -> Unit,
) {
    LifecycleResumeEffect(Unit) {
        event(DetailUiEvent.Visible(true))
        onPauseOrDispose { event(DetailUiEvent.Visible(false)) }
    }
    DetailPage(state.work, state.loading, state.issue?.message, padding, copy,
        flag = { event(DetailUiEvent.ToggleFlag(it)) }, rate = { rate(state.work) }, selected = selected, more = more,
        action = { resource(state.work, it) }, open = open, showActor = actor, translation = state.title,
        showOriginal = state.showOriginalTitle, retryTranslation = { event(DetailUiEvent.RetryTranslation) },
        retryDetail = { event(DetailUiEvent.RetryDetail) }, openSession = state.issue?.loginSite?.let { site -> { login(site) } })
}

@Composable
fun ActorDetailScreen(
    state: ActorDetailUiState, event: (ActorDetailUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    open: (Work) -> Unit, more: (Work) -> Unit, login: (String) -> Unit, external: (String) -> Unit,
) {
    val data = state.catalog
    val actor = data.profile
    val grid = rememberLazyGridState()
    if (state.autoPage && !data.loading && data.issue == null && data.nextPage != null) {
        LaunchedEffect(grid, data.nextPage) {
            snapshotFlow { grid.layoutInfo.visibleItemsInfo.any { it.key == "footer" } }.first { it }
            event(ActorDetailUiEvent.NextPage)
        }
    }
    WorkWall(data.works, state.compact, selected, padding, state = grid, top = {
        Group {
            SettingRow(actor.name, if (state.following) "已关注" else "关注", icon = Glyph.PERSON,
                onClick = { event(ActorDetailUiEvent.ToggleFollow) })
            if (!actor.source.online) SettingRow("打开原站", onClick = {
                external(actor.source.origin + "/star/" + actor.id)
            })
        }
    }, end = {
        val issue = data.issue
        when {
            data.loading -> Text("正在读取作品…", color = jhsPalette.secondary)
            issue != null -> Column(Modifier.padding(8.dp)) {
                Text(issue.message, color = jhsPalette.secondary)
                ChipRail {
                    Pill("重试", { event(ActorDetailUiEvent.Retry) }, compact = true)
                    issue.loginSite?.let { Pill("打开官方登录或验证", { login(it) }, compact = true) }
                }
            }
            data.nextPage != null -> Pill("下一页", { event(ActorDetailUiEvent.NextPage) }, compact = true)
        }
    }, open = open, more = more)
}
