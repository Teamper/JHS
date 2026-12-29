package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first

@Composable
fun WorkDetailScreen(
    state: DetailUiState, event: (DetailUiEvent) -> Unit, padding: PaddingValues, selected: Set<String>,
    copy: (String) -> Unit, rate: (Work) -> Unit, more: (Work) -> Unit,
    resource: (Work, DetailAction) -> Unit, open: (Work) -> Unit, actor: (Actor) -> Unit, login: (String) -> Unit,
    back: () -> Unit, membership: (Work) -> Unit, share: (Work) -> Unit, select: (Work) -> Unit,
    openList: (RemoteList) -> Unit, tasks: () -> Unit, focusSheet: Boolean, viewTask: (DownloadReceipt) -> Unit,
    translationSettings: () -> Unit,
) {
    LifecycleResumeEffect(Unit) {
        event(DetailUiEvent.Visible(true))
        onPauseOrDispose { event(DetailUiEvent.Visible(false)) }
    }
    DetailPage(state.work, state.loading, state.issue?.message, padding, copy,
        flag = { event(DetailUiEvent.ToggleFlag(it)) }, rate = { rate(state.work) }, selected = selected, more = more,
        followed = state.followed, actorLookup = state.actorLookup, actorHints = state.actorHints,
        feed = state.feed, event = event, login = login, tasks = tasks, viewTask = viewTask, openList = openList, focusSheet = focusSheet,
        action = { resource(state.work, it) }, open = open, showActor = actor, translation = state.title,
        columns = state.stillColumns, changeColumns = { event(DetailUiEvent.StillColumns(it)) },
        back = back, membership = { membership(state.work) }, share = { share(state.work) }, select = { select(state.work) },
        defaultCloud = state.defaultCloud, fileSelection115 = state.fileSelection115,
        showOriginal = state.showOriginalTitle, retryTranslation = { event(DetailUiEvent.RetryTranslation) },
        translationSettings = translationSettings,
        retryDetail = { event(DetailUiEvent.RetryDetail) }, openSession = state.issue?.loginSite?.let { site -> { login(site) } },
        magnetPreview = state.magnets, findMagnets = { event(DetailUiEvent.FindMagnets(it)) },
        submitMagnet = { destination, magnet ->
            event(DetailUiEvent.SubmitMagnet(destination, magnet, session = state.feed.sessions[destination]))
        }, cached = state.cached)
}

@Composable
fun ListWorksScreen(
    model: ListWorksViewModel, data: PageState<Work>, compact: Boolean, padding: PaddingValues,
    selected: Set<String>, open: (Work) -> Unit, more: (Work) -> Unit, login: (String) -> Unit,
) {
    LifecycleResumeEffect(model) {
        model.visible(true)
        onPauseOrDispose { model.visible(false) }
    }
    WorkWall(data.items, compact, selected, padding, state = rememberLazyGridState(), loading = data.loading && data.items.isEmpty(),
        top = {}, end = {
            if (data.items.isEmpty() && data.next == null && data.issue == null) {
                StatePlaceholder(Glyph.EMPTY, if (data.sourceEmpty) "清单中暂无作品" else "暂无可显示的作品")
            } else if (!data.loading || data.items.isNotEmpty()) {
                PageFooter(data, "加载更多作品", Modifier, login, model::next)
            }
        }, open = open, more = more)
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
    val initialLoad = data.loading && data.works.isEmpty()
    RefreshableList(data.refreshing, { event(ActorDetailUiEvent.Refresh) }, Modifier.fillMaxSize(), padding.calculateTopPadding()) {
        WorkWall(data.works, state.compact, selected, padding, state = grid, loading = initialLoad, top = {
            Column {
                ActorProfileHeader(actor, state.following, { event(ActorDetailUiEvent.ToggleFollow) }, external)
                state.hint?.let { hint ->
                    ActorLinkRetry(actor.name, hint, login) { event(ActorDetailUiEvent.RetryLink(hint)) }
                }
            }
        }, end = {
            val issue = data.issue
            val site = issue?.loginSite
            val retry = PlaceholderAction("重试") { event(ActorDetailUiEvent.Retry) }
            when {
                site != null -> StatePlaceholder(Glyph.LOCK, "来源需要验证", description = issue.message,
                    primary = PlaceholderAction("打开官方登录或验证") { login(site) }, secondary = retry)
                issue != null -> StatePlaceholder(Glyph.ERROR, "读取作品失败", description = issue.message, primary = retry)
                data.loading && !initialLoad && !data.refreshing -> LoadingProgress()
                !data.loading && data.nextPage != null -> TextAction("下一页", { event(ActorDetailUiEvent.NextPage) }, Modifier.fillMaxWidth())
                !data.loading && data.works.isEmpty() -> StatePlaceholder(Glyph.EMPTY, "暂无作品")
            }
        }, open = open, more = more)
    }
}

@Composable
private fun ActorProfileHeader(actor: Actor, following: Boolean, toggle: () -> Unit, external: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = JhsSpace.sm), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
        ActorAvatar(actor, Modifier.size(60.dp))
        Column(Modifier.weight(1f)) {
            Text(actor.name, color = jhsPalette.text, style = MaterialTheme.typography.titleLarge)
            if (!actor.source.online) TextAction("打开原站", { external(actor.source.origin + "/star/" + actor.id) })
        }
        ActorFollowControl(actor, following, toggle)
    }
}
