package io.github.teamper.jhs.follow

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.ActorLinkHint
import io.github.teamper.jhs.data.ActorLinks
import io.github.teamper.jhs.data.FollowRepository
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.data.ScanProgress
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

enum class ActorHeight(val label: String, val range: IntRange?) {
    ANY("不限", null), UNDER_155("154 cm 以下", 0..154), MID("155–164 cm", 155..164),
    TALL("165–174 cm", 165..174), OVER_174("175 cm 以上", 175..Int.MAX_VALUE),
}

data class FollowFilters(
    val actorsView: Boolean = false,
    val groupByActor: Boolean = true,
    val classification: String? = null,
    val height: ActorHeight = ActorHeight.ANY,
    val cups: Set<String> = emptySet(),
    val disposition: FollowDisposition? = FollowDisposition.PENDING,
) {
    val activeCount: Int get() = listOf(classification != null, height != ActorHeight.ANY,
        cups.isNotEmpty(), !actorsView && disposition != FollowDisposition.PENDING).count { it }

    fun cleared() = FollowFilters(actorsView = actorsView, groupByActor = groupByActor,
        disposition = if (actorsView) disposition else FollowDisposition.PENDING)
}

data class FollowRows(val actors: List<Actor> = emptyList(), val updates: List<FollowWork> = emptyList())

data class FollowQueueState(
    val works: List<Work>,
    val index: Int = 0,
    val loading: Boolean = false,
    val issue: String? = null,
    val message: String? = null,
    val undoId: String? = null,
)

data class FollowCatalog(
    val rows: FollowRows = FollowRows(),
    val filters: FollowFilters = FollowFilters(),
) {
    val actors = rows.actors.filter {
        (filters.classification == null || it.classification == filters.classification) &&
            (filters.height.range?.let { range -> it.heightCm?.let(range::contains) == true } ?: true) &&
            (filters.cups.isEmpty() || it.cup?.uppercase(Locale.ROOT)?.take(1)?.let(filters.cups::contains) == true)
    }
    private val scoped = actors.map(Actor::key).toSet().let { keys -> rows.updates.filter { it.actor.key in keys } }
    val updates = scoped.filter { filters.disposition == null || it.disposition == filters.disposition }
    val selectableWorks = if (filters.actorsView) emptyList() else updates.map(FollowWork::work).distinctBy(Work::key)
    val pending = scoped.filter { it.disposition == FollowDisposition.PENDING && it.work.eligible }
        .map(FollowWork::work).distinctBy(Work::number)
}

data class FollowUiState(
    val catalog: FollowCatalog = FollowCatalog(),
    val progress: ScanProgress = ScanProgress(),
    val compact: Boolean = false,
    val queue: FollowQueueState? = null,
    val links: ActorLinks = ActorLinks(),
    val linkProgress: String? = null,
)

sealed interface FollowUiEvent {
    data object ImportActors : FollowUiEvent
    data class EnableLink(val enabled: Boolean) : FollowUiEvent
    data class RetryLink(val hint: ActorLinkHint) : FollowUiEvent
    data class Filters(val value: FollowFilters) : FollowUiEvent
    data class RetryActor(val actor: Actor) : FollowUiEvent
    data class Process(val action: FollowAction) : FollowUiEvent
    data object StartScan : FollowUiEvent
    data object CancelScan : FollowUiEvent
    data object OpenQueue : FollowUiEvent
    data object CloseQueue : FollowUiEvent
    data object UndoQueue : FollowUiEvent
}

class FollowViewModel(
    private val saved: SavedStateHandle,
    private val repository: FollowRepository,
    private val library: LibraryRepository,
    preferences: PreferencesRepository,
    private val notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val filters = MutableStateFlow(FollowFilters(
        actorsView = saved["followActorsView"] ?: false,
        groupByActor = saved["followGroup"] ?: true,
        classification = saved["followClassification"],
        height = saved.get<String>("followHeight")?.let(ActorHeight::valueOf) ?: ActorHeight.ANY,
        cups = saved.get<ArrayList<String>>("followCups").orEmpty().toSet(),
        disposition = (saved.get<String>("followDisposition") ?: FollowDisposition.PENDING.name)
            .takeUnless { it.isBlank() }?.let(FollowDisposition::valueOf),
    ))
    private val queue = MutableStateFlow<FollowQueueState?>(null)
    private val catalog = combine(combine(repository.actors, repository.updates, ::FollowRows), filters, ::FollowCatalog)
    private val linkProgress = MutableStateFlow<String?>(null)
    private val links = combine(repository.actorLinks, linkProgress, ::Pair)
    val state = combine(catalog, repository.scanProgress, preferences.values, queue, links) { catalog, progress, prefs, queue, sync ->
        FollowUiState(catalog, progress, prefs.compact, queue, sync.first, sync.second)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, FollowUiState(FollowCatalog(filters = filters.value)))

    fun onEvent(event: FollowUiEvent) {
        when (event) {
            FollowUiEvent.ImportActors -> linkedAction {
                val count = repository.importActors { page, size ->
                    linkProgress.value = "正在读取第 $page 页 · $size 人"
                }
                notify(Notice("导入完成，新增关注 $count 人"))
            }
            is FollowUiEvent.EnableLink -> linkedAction { repository.enableActorLink(event.enabled) }
            is FollowUiEvent.RetryLink -> linkedAction { repository.retryActorLink(event.hint) }
            is FollowUiEvent.Filters -> store(event.value)
            is FollowUiEvent.RetryActor -> repository.scan(event.actor)
            is FollowUiEvent.Process -> process(event.action)
            FollowUiEvent.StartScan -> repository.scan()
            FollowUiEvent.CancelScan -> repository.cancelScan()
            FollowUiEvent.OpenQueue -> {
                val pending = state.value.catalog.pending
                if (pending.isNotEmpty()) queue.value = FollowQueueState(pending)
            }
            FollowUiEvent.CloseQueue -> {
                val current = queue.value
                queue.value = null
                if (current != null && !current.loading && current.undoId != null) {
                    notify(Notice(current.message ?: "队列已更新", current.undoId))
                }
            }
            FollowUiEvent.UndoQueue -> undoQueue()
        }
    }

    private fun linkedAction(block: suspend () -> Unit) {
        if (linkProgress.value != null) return
        linkProgress.value = "正在连接 JavDB…"
        viewModelScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: CatalogAccessRequired) { notify(Notice("请在账号设置中重新连接 JavDB。")) }
            catch (error: Exception) { notify(Notice(operationError(error, "同步关注演员失败，请重试。"))) }
            finally { linkProgress.value = null }
        }
    }

    private fun store(value: FollowFilters) {
        filters.value = value
        saved["followActorsView"] = value.actorsView
        saved["followGroup"] = value.groupByActor
        saved["followClassification"] = value.classification
        saved["followHeight"] = value.height.name
        saved["followCups"] = ArrayList(value.cups)
        saved["followDisposition"] = value.disposition?.name.orEmpty()
    }

    private fun process(action: FollowAction) {
        val active = queue.value ?: return
        if (active.loading || active.index >= active.works.size) return
        val busy = active.copy(loading = true, issue = null)
        queue.value = busy
        viewModelScope.launch {
            val work = active.works[active.index]
            try {
                val days = action.days
                val status = action.status
                val edit = when {
                    days != null -> WorkEdit.Snooze(days)
                    status != null -> WorkEdit.Flag(status, true)
                    else -> WorkEdit.Dismiss
                }
                val undo = library.edit(listOf(work), edit)
                val message = (work.number ?: work.title) + " · " + action.label
                if (queue.value === busy) queue.value = active.copy(index = active.index + 1, issue = null,
                    message = message, undoId = undo)
                else if (undo != null) notify(Notice(message, undo))
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (queue.value === busy) queue.value = active.copy(issue = operationError(error, "处理失败，请重试。"))
            }
        }
    }

    private fun undoQueue() {
        val active = queue.value ?: return
        val id = active.undoId ?: return
        if (active.loading) return
        val busy = active.copy(loading = true, issue = null)
        queue.value = busy
        viewModelScope.launch {
            try {
                library.undo(id)
                if (queue.value === busy) queue.value = active.copy(index = active.index - 1,
                    undoId = null, issue = null, message = "已撤销")
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                val message = operationError(error, "撤销失败，请重试。")
                if (queue.value === busy) queue.value = active.copy(issue = message)
                else notify(Notice(message))
            }
        }
    }
}
