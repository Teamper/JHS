package io.github.teamper.jhs.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbListMembershipRequired
import io.github.teamper.jhs.parsers.SheetSource
import io.github.teamper.jhs.session.HttpStatusException
import java.io.IOException
import java.io.InterruptedIOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class PageState<T>(
    val items: List<T> = emptyList(), val next: Int? = 1,
    val loading: Boolean = false, val issue: DetailIssue? = null,
    val sourceEmpty: Boolean = false,
)

data class DetailFeed(
    val sheet: SheetState = SheetState(),
    val reviews: PageState<Comment> = PageState(next = null),
    val hidden: List<Comment> = emptyList(),
    val lists: PageState<RemoteList> = PageState(next = null),
    val downloads: List<DownloadReceipt> = emptyList(),
    val hints: List<LinkHint> = emptyList(),
    val sessions: Map<String, Int> = emptyMap(),
)

internal fun listIssue(error: Exception): DetailIssue = when (error) {
    is JavDbListMembershipRequired -> DetailIssue("查看清单需要 JavDB 会员权限。", "javdb")
    is CatalogAccessRequired -> DetailIssue("请先登录 JavDB 或完成验证。", error.site)
    is HttpStatusException -> DetailIssue("清单请求失败（HTTP " + error.code + "）。", null)
    is InterruptedIOException -> DetailIssue("清单请求超时，请重试。", null)
    is IOException -> DetailIssue("清单请求失败，请检查网络。", null)
    is IllegalArgumentException -> DetailIssue("未能识别 JavDB 清单页面。", null)
    else -> issue(error, "清单读取失败，请重试。")
}

internal class DetailPager<T>(
    private val scope: CoroutineScope,
    private val key: (T) -> String,
    private val failure: (Exception) -> DetailIssue = { issue(it, "读取失败，请重试。") },
    private val request: suspend (Int) -> DetailBatch<T>,
) {
    val state = MutableStateFlow(PageState<T>(next = null))
    private var task: Job? = null
    private var interrupted = false

    fun reset(enabled: Boolean, initial: List<T> = emptyList()) {
        pause()
        interrupted = enabled
        state.value = PageState(initial.distinctBy(key), if (enabled) 1 else null)
    }

    fun pause() {
        if (state.value.loading) interrupted = true
        task?.cancel()
        state.update { it.copy(loading = false) }
    }

    fun resume() { if (interrupted) next() }

    fun next() {
        val before = state.value
        val page = before.next ?: return
        if (before.loading) return
        interrupted = false
        val pending = before.copy(loading = true, issue = null)
        state.value = pending
        task = scope.launch {
            try {
                val batch = request(page)
                ensureActive()
                // Page one may be empty even when the detail HTML already supplied public reviews.
                val merged = if (page == 1) batch.items.ifEmpty { before.items } else before.items + batch.items
                val next = batch.nextPage?.takeIf { it == page + 1 }
                state.value = PageState(merged.distinctBy(key), next, sourceEmpty = merged.isEmpty() && next == null)
            } catch (cancel: CancellationException) {
                // Session requests may be cancelled independently of the page lifecycle.
                if (state.value === pending) {
                    interrupted = true
                    state.value = before
                }
                throw cancel
            } catch (error: Exception) {
                ensureActive()
                state.value = before.copy(issue = failure(error))
            }
        }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ListWorksViewModel(
    id: String, private val catalog: CatalogRepository, library: LibraryRepository, preferences: PreferencesRepository,
    notify: (Notice) -> Unit,
) : ViewModel() {
    val actions = WorkActions(viewModelScope, library, notify)
    private val pager = DetailPager(viewModelScope, Work::key, ::listIssue) { page ->
        val batch = catalog.listWorks(id, page)
        DetailBatch(batch.works, batch.nextPage)
    }
    private var visible = false
    val state = pager.state.flatMapLatest { data ->
        combine(catalog.observeCards(data.items), preferences.values) { works, prefs -> data.copy(items = works) to prefs.compact }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), PageState<Work>() to false)

    init {
        pager.reset(true)
        viewModelScope.launch {
            catalog.sessionVersions.map { it["javdb"] }.distinctUntilChanged().drop(1).collect {
                pager.reset(true)
                if (visible) pager.resume()
            }
        }
    }
    fun visible(value: Boolean) {
        visible = value
        if (value) pager.resume() else pager.pause()
    }
    fun next() { if (visible) pager.next() }
}

internal class DetailSheet(
    private val scope: CoroutineScope,
    initiallyNearby: Boolean = false,
    private val load: suspend (String, SheetSource, Boolean) -> SheetImage?,
) {
    data class Target(val number: String?, val allowed: List<SheetSource>, val manual: Boolean)
    val state = MutableStateFlow(SheetState())
    private var target: Target? = null
    private var task: Job? = null
    private var visible = false
    private var nearby = initiallyNearby
    private var automatic = true
    private var fallback: SheetFallback? = null

    fun configure(value: Target, visible: Boolean) {
        if (target != value) {
            val previous = state.value
            if (target?.number == value.number && previous.selected in value.allowed) {
                val restart = automatic && (value.manual || value.allowed != target?.allowed)
                if (restart) cancelRequest()
                state.update {
                    if (restart && it.image == null) SheetState(value.allowed, value.allowed.firstOrNull(), manual = value.manual)
                    else it.copy(sources = value.allowed, manual = value.manual)
                }
            } else {
                cancelRequest()
                fallback = null
                automatic = true
                previous.image?.release()
                state.value = SheetState(value.allowed, value.allowed.firstOrNull(), manual = value.manual)
            }
            target = value
        }
        if (visible) resume() else pause()
    }

    fun resume() {
        visible = true
        loadIfNeeded()
    }

    fun viewport(value: Boolean) {
        nearby = value
        // Scrolling past the header may toggle proximity several times during a single fling.
        if (value) loadIfNeeded()
    }

    private fun loadIfNeeded() {
        val current = state.value
        if (visible && nearby && !current.manual && !current.loading && current.selected != null) {
            // A paused explicit source selection must not turn into a search of all providers.
            request(current.selected, false, automatic = automatic)
        }
    }

    fun request(source: SheetSource, refresh: Boolean, automatic: Boolean = false) {
        val number = target?.number ?: return
        val current = state.value
        if (!visible || source !in current.sources || automatic && current.manual) return
        if (source == current.selected && (current.loading || !refresh && (current.image != null || current.error != null))) return
        cancelRequest()
        this.automatic = automatic
        current.image?.release()
        val queue = SheetFallback()
        for (provider in if (automatic) current.sources else listOf(source)) {
            queue.provider(provider) { load(number, provider, refresh) }
        }
        state.value = SheetState(current.sources, source, manual = current.manual)
        start(queue)
    }

    private fun start(queue: SheetFallback, tileFailed: Boolean = false) {
        fallback = queue
        state.update { it.copy(loading = true, image = null, confidence = null, error = null) }
        task = scope.launch(queue) {
            try {
                val image = queue.next(state.value.sources) { source ->
                    state.update { it.copy(selected = source, attemptedSources = (it.attemptedSources + source).distinct()) }
                }
                if (!isActive) {
                    image?.release()
                    return@launch
                }
                state.update {
                    it.copy(image = image, confidence = image?.confidence, loading = false,
                        selected = if (image == null && automatic) it.sources.firstOrNull() else it.selected,
                        error = when {
                            image != null -> null
                            tileFailed -> "长图暂时无法显示"
                            else -> "未找到匹配长图"
                        })
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) {
                ensureActive()
                state.update {
                    it.copy(loading = false, error = "暂时无法加载长图",
                        selected = if (automatic) it.sources.firstOrNull() else it.selected)
                }
            }
        }
    }

    fun failed(image: SheetImage) {
        if (state.value.image !== image) return
        image.invalid?.invoke()
        image.release()
        val queue = fallback
        if (visible && queue != null && !(automatic && state.value.manual)) start(queue, tileFailed = true)
        else state.update { it.copy(image = null, confidence = null, error = "长图暂时无法显示") }
    }

    fun pause() {
        visible = false
        cancelRequest()
    }

    private fun cancelRequest() {
        task?.cancel()
        task = null
        if (state.value.image == null) fallback = null
        state.update { it.copy(loading = false) }
    }

    fun close() {
        pause()
        target = null
        fallback = null
        state.value.image?.release()
        state.value = SheetState()
    }
}
