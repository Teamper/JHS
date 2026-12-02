package io.github.teamper.jhs.detail

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.model.*
import kotlinx.coroutines.flow.first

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
        retryDetail = { event(DetailUiEvent.RetryDetail) }, openSession = state.issue?.loginSite?.let { site -> { login(site) } },
        magnetPreview = state.magnets, findMagnets = { event(DetailUiEvent.FindMagnets(it)) },
        submitMagnet = { destination, magnet -> event(DetailUiEvent.SubmitMagnet(destination, magnet)) })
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
            ActorProfileHeader(actor, state.following, { event(ActorDetailUiEvent.ToggleFollow) }, external)
        }, end = {
            val issue = data.issue
            val site = issue?.loginSite
            val retry = PlaceholderAction("重试") { event(ActorDetailUiEvent.Retry) }
            when {
                site != null -> StatePlaceholder(Glyph.LOCK, "来源需要验证", description = issue.message,
                    primary = PlaceholderAction("打开官方登录或验证") { login(site) }, secondary = retry)
                issue != null -> StatePlaceholder(Glyph.ERROR, "读取作品失败", description = issue.message, primary = retry)
                data.loading && !initialLoad && !data.refreshing -> LoadingProgress()
                !data.loading && data.nextPage != null -> Pill("下一页", { event(ActorDetailUiEvent.NextPage) }, compact = true)
                !data.loading && data.works.isEmpty() -> StatePlaceholder(Glyph.EMPTY, "暂无作品")
            }
        }, open = open, more = more)
    }
}

@Composable
private fun ActorProfileHeader(actor: Actor, following: Boolean, toggle: () -> Unit, external: (String) -> Unit) {
    Surface(color = jhsPalette.surface, shape = MaterialTheme.shapes.extraLarge) {
        Column(Modifier.fillMaxWidth().padding(JhsSpace.lg), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(JhsSpace.sm)) {
            ActorAvatar(actor, Modifier.size(96.dp))
            Text(actor.name, color = jhsPalette.text, style = MaterialTheme.typography.headlineSmall)
            FilterFlow {
                StatusBadge(actor.source.label)
                actor.classification?.let { StatusBadge(it) }
                actor.heightCm?.let { StatusBadge("$it cm") }
                actor.cup?.let { StatusBadge("$it 罩杯") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(JhsSpace.xs)) {
                Pill(if (following) "已关注" else "关注", toggle, active = true,
                    icon = if (following) Glyph.CHECK else Glyph.PERSON)
                if (!actor.source.online) Pill("打开原站", {
                    external(actor.source.origin + "/star/" + actor.id)
                }, icon = Glyph.CHEVRON)
            }
        }
    }
}
