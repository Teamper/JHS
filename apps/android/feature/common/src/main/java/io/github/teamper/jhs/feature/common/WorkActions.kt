package io.github.teamper.jhs.feature.common

import io.github.teamper.jhs.data.LibraryRepository
import io.github.teamper.jhs.data.BatchChange
import io.github.teamper.jhs.data.WorkBatch
import io.github.teamper.jhs.data.JavDbLinkStore
import io.github.teamper.jhs.data.LinkTicket
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.parsers.ReviewChange
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class Notice(val message: String, val undo: String? = null, val link: Pair<LinkTicket, Work>? = null)

class WorkActions(
    private val scope: CoroutineScope,
    private val library: LibraryRepository,
    private val notify: (Notice) -> Unit,
    private val links: JavDbLinkStore? = library.javDbLinks,
) {
    private val current = MutableStateFlow(WorkSelection())
    val selection = current.asStateFlow()
    private val committing = MutableStateFlow(false)
    val busy = committing.asStateFlow()
    private var revision = 0

    fun showPage(query: LibraryQuery?, visible: List<Work>) {
        val old = current.value
        val next = old.page(query?.selectionQuery(), visible)
        if (old.active && !next.active) revision++
        current.value = next
    }

    suspend fun observeSelection(query: LibraryQuery) {
        val target = query.selectionQuery()
        try {
            library.observeMatchingNumbers(target).collect { numbers ->
                currentCoroutineContext().ensureActive()
                val old = current.value
                if (old.query == target && old.active) current.value = old.refreshed(numbers)
            }
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { notify(Notice(operationError(error, "片库读取失败，请重新选择。"))) }
    }

    fun toggle(work: Work) {
        if (committing.value) return
        revision++
        current.value = current.value.toggle(work)
    }

    fun selectAll(works: List<Work>) {
        if (committing.value) return
        revision++
        current.value = current.value.loaded(works)
    }

    fun selectMatching() {
        if (committing.value) return
        revision++
        current.value = current.value.all()
    }

    fun clear() {
        revision++
        current.value = WorkSelection(current.value.query)
    }

    fun copyNumbers(copy: (String) -> Unit) {
        val snapshot = current.value
        if (!snapshot.active || !snapshot.ready) return
        try { copy(snapshot.freeze().numbers.joinToString("\n")) }
        catch (_: Exception) { notify(Notice("复制失败，请缩小选择范围后重试。")) }
    }

    fun commit(batch: WorkBatch, change: BatchChange) {
        if (!committing.compareAndSet(false, true)) return
        val version = revision
        scope.launch {
            try {
                check(current.value.includes(batch)) { "作品已有更新，请先检查最新状态。" }
                // Even a one-item batch must never stage a JavDB ticket or submit an offline task.
                val undo = library.commitBatch(batch, change)
                if (undo == null) notify(Notice("所选作品没有变更。"))
                else {
                    if (revision == version) clear()
                    notify(Notice("已更新", undo))
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error))) }
            finally { committing.value = false }
        }
    }

    fun createAndJoin(works: List<Work>, name: String) {
        scope.launch {
            try {
                val undo = library.createCollection(name, works)
                notify(Notice("已加入「" + name.trim() + "」", undo))
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error))) }
        }
    }

    fun edit(works: List<Work>, edit: WorkEdit, bulk: Boolean = false) =
        scope.launch {
            try { apply(works, edit, bulk) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(Notice(operationError(error))) }
        }

    suspend fun apply(works: List<Work>, edit: WorkEdit, bulk: Boolean = false) {
        // Only an explicit single-work gesture can opt into a remote change. Imports, sync,
        // bulk actions and background writes use the repository without creating a ticket.
        val work = works.singleOrNull()?.takeUnless { bulk }
        val change = when {
            work == null || links == null -> null
            edit is WorkEdit.Flag && edit.status in setOf(Status.FAVORITE, Status.WATCHED) ->
                edit.status to if (edit.enabled) ReviewChange.MARK else ReviewChange.REMOVE
            edit is WorkEdit.Rating && edit.score != work.personalRating && work.flags and Status.WATCHED.bit != 0 ->
                Status.WATCHED to ReviewChange.RATE
            else -> null
        }
        val session = try { if (change != null) links?.session() else null }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { null }
        val id = library.edit(works, edit) ?: return
        val item = work?.copy(previewRequest = null, personalRating = if (edit is WorkEdit.Rating) edit.score else work.personalRating)
        val ticket = try {
            if (item != null && session != null && change != null)
                links?.stage(item, change.first, change.second, id, session)
            else null
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) {
            notify(Notice("本地已更新，原站联动记录失败", id))
            return
        }
        notify(Notice(if (ticket == null) "已更新" else "已更新，稍后同步 JavDB", id,
            ticket?.let { it to requireNotNull(item) }))
    }
}
