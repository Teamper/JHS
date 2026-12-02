package io.github.teamper.jhs.library

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.PreferencesRepository
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update

data class LibraryPageResult(val works: List<Work> = emptyList(), val loading: Boolean = true, val error: String? = null)

data class LibraryUiState(
    val query: LibraryQuery = LibraryQuery(),
    val result: LibraryPageResult = LibraryPageResult(),
    val collections: Map<String, String> = emptyMap(),
    val compact: Boolean = false,
)

sealed interface LibraryUiEvent {
    data class Search(val value: String) : LibraryUiEvent
    data class ToggleStatus(val flag: Int) : LibraryUiEvent
    data class Collection(val id: String?) : LibraryUiEvent
    data class Rating(val rated: Boolean?) : LibraryUiEvent
    data class Sort(val value: LibrarySort) : LibraryUiEvent
    data object Reset : LibraryUiEvent
    data object More : LibraryUiEvent
    data object Refresh : LibraryUiEvent
}

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryViewModel(
    private val saved: SavedStateHandle,
    library: LibraryRepository,
    preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val query = MutableStateFlow(LibraryQuery(
        text = saved["search"] ?: "", flags = saved["flags"] ?: 0, collection = saved["collection"],
        unrated = saved["unrated"] ?: false, rated = saved["rated"] ?: false,
        sort = saved.get<String>("sort")?.let(LibrarySort::valueOf) ?: LibrarySort.RECENT,
        limit = saved["limit"] ?: 60,
    ))
    private val revision = MutableStateFlow(0)
    private val result = combine(query, revision) { current, _ -> current }.flatMapLatest { current ->
        flow {
            if (current.text.isNotBlank()) delay(120)
            library.observeWorks(current).collect { emit(LibraryPageResult(it, loading = false)) }
        }.catch { emit(LibraryPageResult(loading = false, error = operationError(it, "片库读取失败。"))) }
    }

    val state = combine(query, result, library.collections, preferences.values) { query, result, collections, prefs ->
        LibraryUiState(query, result, collections, prefs.compact)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, LibraryUiState(query.value))

    fun onEvent(event: LibraryUiEvent) {
        val old = query.value
        val next = when (event) {
            is LibraryUiEvent.Search -> old.copy(text = event.value, limit = 60)
            is LibraryUiEvent.ToggleStatus -> old.copy(flags = old.flags xor event.flag, limit = 60)
            is LibraryUiEvent.Collection -> old.copy(collection = event.id, limit = 60)
            is LibraryUiEvent.Rating -> old.copy(rated = event.rated == true, unrated = event.rated == false, limit = 60)
            is LibraryUiEvent.Sort -> old.copy(sort = event.value, limit = 60)
            LibraryUiEvent.Reset -> LibraryQuery(text = old.text)
            LibraryUiEvent.More -> old.copy(limit = (old.limit + 60).coerceAtMost(1_000))
            LibraryUiEvent.Refresh -> { revision.update { it + 1 }; return }
        }
        if (next == old) return
        saved["search"] = next.text
        saved["flags"] = next.flags
        saved["collection"] = next.collection
        saved["unrated"] = next.unrated
        saved["rated"] = next.rated
        saved["sort"] = next.sort.name
        saved["limit"] = next.limit
        query.value = next
    }
}
