package io.github.teamper.jhs.follow

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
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
)

data class FollowRows(val actors: List<Actor> = emptyList(), val updates: List<FollowWork> = emptyList())

data class FollowQueueState(
    val works: List<Work>,
    val index: Int = 0,
    val loading: Boolean = false,
    val issue: String? = null,
    val message: String? = null,
)

data class FollowUiState(
    val rows: FollowRows = FollowRows(),
    val filters: FollowFilters = FollowFilters(),
    val progress: ScanProgress = ScanProgress(),
    val compact: Boolean = false,
    val queue: FollowQueueState? = null,
) {
    val actors get() = rows.actors.filter {
        (filters.classification == null || it.classification == filters.classification) &&
            (filters.height.range?.let { range -> it.heightCm?.let(range::contains) == true } ?: true) &&
            (filters.cups.isEmpty() || it.cup?.uppercase(Locale.ROOT)?.take(1)?.let(filters.cups::contains) == true)
    }
    val scoped get() = actors.map(Actor::key).toSet().let { keys -> rows.updates.filter { it.actor.key in keys } }
    val updates get() = scoped.filter { filters.disposition == null || it.disposition == filters.disposition }
    val pending get() = scoped.filter { it.disposition == FollowDisposition.PENDING && it.work.eligible }
        .map(FollowWork::work).distinctBy(Work::number)
}

sealed interface FollowUiEvent {
    data class Filters(val value: FollowFilters) : FollowUiEvent
    data class RetryActor(val actor: Actor) : FollowUiEvent
    data class Process(val action: FollowAction) : FollowUiEvent
    data object StartScan : FollowUiEvent
    data object CancelScan : FollowUiEvent
    data object OpenQueue : FollowUiEvent
    data object CloseQueue : FollowUiEvent
}

class FollowViewModel(
    private val saved: SavedStateHandle,
    private val repository: FollowRepository,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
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
    val state = combine(combine(repository.actors, repository.updates, ::FollowRows),
        filters, repository.scanProgress, preferences.values, queue) { rows, filters, progress, prefs, queue ->
        FollowUiState(rows, filters, progress, prefs.compact, queue)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, FollowUiState(filters = filters.value))

    fun onEvent(event: FollowUiEvent) {
        when (event) {
            is FollowUiEvent.Filters -> store(event.value)
            is FollowUiEvent.RetryActor -> repository.scan(event.actor)
            is FollowUiEvent.Process -> process(event.action)
            FollowUiEvent.StartScan -> repository.scan()
            FollowUiEvent.CancelScan -> repository.cancelScan()
            FollowUiEvent.OpenQueue -> if (state.value.pending.isNotEmpty()) queue.value = FollowQueueState(state.value.pending)
            FollowUiEvent.CloseQueue -> queue.value = null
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
                actions.apply(listOf(work), edit)
                if (queue.value === busy) queue.value = active.copy(index = active.index + 1, issue = null,
                    message = (work.number ?: work.title) + " · " + action.label)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (queue.value === busy) queue.value = active.copy(issue = operationError(error, "处理失败，请重试。"))
            }
        }
    }
}
