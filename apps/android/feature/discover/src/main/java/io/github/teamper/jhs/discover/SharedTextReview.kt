package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class ShareInput(val text: String = "", val error: String? = null)

sealed interface ShareDestination {
    data class Search(val number: String) : ShareDestination
    data class Detail(val work: Work) : ShareDestination
}

data class ShareReviewState(
    val request: Long,
    val text: String,
    val parsed: SharedText,
    val preview: SharedPreview? = null,
    val selected: Set<String> = emptySet(),
    val confirmation: SharedAction? = null,
    val busy: Boolean = false,
    val result: SharedResult? = null,
    val undone: Boolean = false,
    val error: String? = null,
) {
    val selection get() = preview?.items.orEmpty().filter { it.selectable && it.number in selected }
    val editable get() = !busy && confirmation == null && result == null
}

sealed interface ShareEvent {
    data class Edit(val text: String) : ShareEvent
    data class Select(val numbers: Set<String>) : ShareEvent
    data class Review(val action: SharedAction) : ShareEvent
    data object Retry : ShareEvent
    data object Back : ShareEvent
    data object Confirm : ShareEvent
    data object Undo : ShareEvent
    data object Open : ShareEvent
}

/** Owned by the activity's coordinator. Only an editable draft, never a command, can be restored. */
class SharedTextReview(
    private val scope: CoroutineScope,
    private val saved: SavedStateHandle,
    private val repository: ShareRepository,
    private val open: (ShareDestination) -> Unit,
) {
    private val current = MutableStateFlow<ShareReviewState?>(null)
    val state = current.asStateFlow()
    private var request = 0L
    private var reading: Job? = null
    private var next: ShareInput? = null

    init {
        saved.get<String>(TEXT)?.let {
            request++
            preview(ShareInput(it, saved[ISSUE]), saved.get<ArrayList<String>>(SELECTION)?.toSet())
        }
    }

    fun receive(input: ShareInput) {
        val bounded = if (input.text.length > SHARE_TEXT_LIMIT)
            ShareInput(error = "分享文本不能超过 $SHARE_TEXT_LIMIT 个字符。") else input
        val active = current.value
        if (active?.busy == true) {
            if (active.text != bounded.text) {
                next = bounded
                remember(bounded, null)
            }
            return
        }
        next = null
        request++
        preview(bounded)
    }

    private fun remember(input: ShareInput?, selected: Set<String>?) {
        saved[TEXT] = input?.text
        saved[ISSUE] = input?.error
        saved[SELECTION] = selected?.let { ArrayList(it) }
    }

    private fun preview(input: ShareInput, keep: Set<String>? = null, editing: Boolean = false, error: String? = null) {
        reading?.cancel()
        remember(input, keep)
        val parsed = input.error?.let { SharedText(error = it) } ?: parseSharedText(input.text)
        val draft = ShareReviewState(request, input.text, parsed, error = error)
        current.value = draft
        if (parsed.numbers.isEmpty()) return
        reading = scope.launch {
            if (editing) delay(180)
            try {
                val preview = repository.preview(parsed.numbers)
                if (current.value !== draft) return@launch
                val selected = preview.items.filter { it.selectable && (keep == null || it.number in keep) }
                    .map { it.number }.toSet()
                current.value = draft.copy(preview = preview, selected = selected)
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) {
                if (current.value === draft) current.value = draft.copy(error = "读取现有记录失败，请重试。")
            }
        }
    }

    private fun clear() {
        reading?.cancel()
        remember(null, null)
        current.value = null
    }

    fun onEvent(shown: ShareReviewState, event: ShareEvent) {
        val active = current.value ?: return
        if (active.busy || active.request != shown.request) return
        // IMEs may produce several edits in a frame. Every action on a preview, in contrast,
        // must still point at the very snapshot the user saw (including its selection).
        if (event is ShareEvent.Edit && active.editable && shown.editable) {
            if (event.text.length > SHARE_TEXT_LIMIT) receive(ShareInput(event.text))
            else if (active.text != event.text) preview(ShareInput(event.text), editing = true)
            return
        }
        if (active !== shown) return
        when (event) {
            ShareEvent.Back -> when {
                active.confirmation != null && active.result == null -> current.value = active.copy(confirmation = null)
                next != null -> receive(requireNotNull(next))
                else -> clear()
            }
            ShareEvent.Confirm -> if (active.confirmation != null && active.result == null) commit(active)
            ShareEvent.Undo -> active.result?.undo?.takeUnless { active.undone }?.let { undo(active, it) }
            else -> if (active.editable) edit(active, event)
        }
    }

    private fun edit(active: ShareReviewState, event: ShareEvent) {
        when (event) {
            ShareEvent.Retry -> preview(ShareInput(active.text), saved.get<ArrayList<String>>(SELECTION)?.toSet())
            ShareEvent.Open -> {
                val target = active.parsed.detail?.let(ShareDestination::Detail)
                    ?: active.parsed.numbers.singleOrNull()?.let(ShareDestination::Search) ?: return
                clear()
                open(target)
            }
            is ShareEvent.Select -> {
                val items = active.preview?.items ?: return
                val selected = items.filter { it.selectable && it.number in event.numbers }.map { it.number }.toSet()
                if (selected == active.selected) return
                saved[SELECTION] = ArrayList(selected)
                current.value = active.copy(selected = selected)
            }
            is ShareEvent.Review -> {
                if (active.selection.isEmpty()) return
                when (val action = event.action) {
                    is SharedAction.Create -> if (action.name.trim().length !in 1..80) return
                    is SharedAction.Join -> if (active.preview?.collections?.get(action.id) != action.name) return
                    is SharedAction.Mark -> Unit
                }
                current.value = active.copy(confirmation = event.action, error = null)
            }
            else -> Unit
        }
    }

    private fun commit(active: ShareReviewState) {
        val action = requireNotNull(active.confirmation)
        val selection = active.selection
        if (selection.isEmpty()) return
        current.value = active.copy(busy = true)
        remember(null, null)
        scope.launch {
            try {
                val result = repository.apply(selection, action)
                current.value = active.copy(result = result)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                val pending = next
                if (pending != null) {
                    next = null
                    request++
                    preview(pending, error = "上一批 ${selection.size} 项保存失败，未写入。请核对新分享。")
                } else preview(ShareInput(active.text), active.selected,
                    error = operationError(error, "${selection.size} 项保存失败，本次未写入。请重新确认。"))
            }
        }
    }

    private fun undo(active: ShareReviewState, id: String) {
        current.value = active.copy(busy = true)
        scope.launch {
            try {
                repository.undo(id)
                current.value = active.copy(undone = true, error = null)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { current.value = active.copy(error = operationError(error, "撤销失败，请重试。")) }
        }
    }

    private companion object {
        const val TEXT = "share.text"
        const val ISSUE = "share.issue"
        const val SELECTION = "share.selection"
    }
}
