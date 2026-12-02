package io.github.teamper.jhs.feature.common

import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class Notice(val message: String, val undo: String? = null)

class WorkActions(
    private val scope: CoroutineScope,
    private val library: LibraryRepository,
    private val notify: (Notice) -> Unit,
) {
    private val current = MutableStateFlow(emptyMap<String, Work>())
    val selection = current.asStateFlow()

    fun toggle(work: Work) {
        current.value = if (work.key in current.value) current.value - work.key
            else current.value + (work.key to work)
    }

    fun selectAll(works: List<Work>) { current.value = works.associateBy(Work::key) }
    fun clear() { current.value = emptyMap() }

    fun edit(works: List<Work>, edit: WorkEdit) {
        scope.launch {
            try { apply(works, edit) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error))) }
        }
    }

    suspend fun apply(works: List<Work>, edit: WorkEdit) {
        library.edit(works, edit)?.let { notify(Notice("已更新", it)) }
    }
}
