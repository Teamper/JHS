package io.github.teamper.jhs.android

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.SharedLibrary
import io.github.teamper.jhs.discover.ShareDestination
import io.github.teamper.jhs.discover.ShareInput
import io.github.teamper.jhs.discover.SharedTextReview
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.session.LoginInput
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class StartupState(val ready: Boolean = false, val error: String? = null)

internal class AppCoordinator(private val graph: AppGraph, private val saved: SavedStateHandle) : ViewModel() {
    private val startup = MutableStateFlow(StartupState())
    val state = startup.asStateFlow()
    val notices = graph.notices
    val sessionVersions = graph.catalog.sessionVersions
    private var job: Job? = null

    val loginSite = saved.getStateFlow<String?>(SESSION, null)
    private val destination = MutableStateFlow<ShareDestination?>(null)
    val shareDestination = destination.asStateFlow()
    val shares = SharedTextReview(viewModelScope, saved, SharedLibrary(graph.store, graph.library, graph::initialize)) {
        saved[SHARE_ONLY] = false
        destination.value = it
        initialize()
    }
    val shareOnly get() = saved.get<Boolean>(SHARE_ONLY) == true

    fun start(input: ShareInput?) {
        if (input != null) {
            saved[SHARE_ONLY] = true
            receiveShare(input)
        }
        // A cold share has no underlying discovery page or foreground sync until navigation.
        if (shareOnly && shares.state.value != null) return
        saved[SHARE_ONLY] = false
        initialize()
    }

    fun receiveShare(input: ShareInput) {
        destination.value = null
        shares.receive(input)
    }

    fun consumeShare(target: ShareDestination) = destination.compareAndSet(target, null)

    override fun onCleared() { ShareTask.unbind(this) }

    fun initialize() {
        if (startup.value.ready || job?.isActive == true) return
        startup.value = StartupState()
        job = viewModelScope.launch {
            try {
                graph.initialize()
                startup.value = StartupState(ready = true)
                if (graph.preferences.values.first().autoScan) graph.follow.scan()
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { startup.value = StartupState(error = operationError(error, "片库初始化失败。")) }
        }
    }

    fun openLogin(site: String, target: String?, privacy: Boolean): LoginInput {
        check(saved.get<String>(SESSION) == null) { "已有会话页面打开。" }
        return graph.http.beginLogin(site, privacy, target).also {
            saved[SESSION] = site
            // The account may change from here on, even if the process ends before the login page returns.
            viewModelScope.launch { graph.catalog.clearCache(site) }
        }
    }

    fun closeLogin(completed: Boolean, token: String? = null) {
        val site = loginSite.value ?: return
        action {
            try {
                if (completed && site == "pan123" && token != null) {
                    // Keep admission paused until the encrypted SharedPreferences commit has finished.
                    withContext(NonCancellable + Dispatchers.IO) { graph.cloud.saveToken(token) }
                }
            } finally {
                graph.http.finishLogin(site)
                graph.catalog.invalidateSession(site)
                saved[SESSION] = null
            }
            if (site == "javdb") {
                graph.links.detach()
                if (completed) graph.links.bind(graph.javdb.account().identity)
            }
            if (site == "one115" && graph.one115Sync.status.first().enabled) {
                graph.one115Sync.onAccountChanged()
            }
            if (completed) graph.notify(Notice("已返回 JHS，可核对连接状态"))
        }
    }

    fun finishNotice(notice: Notice, undone: Boolean) {
        val (ticket, work) = notice.link ?: return
        action {
            try {
                val latest = if (undone) null else graph.library.observeOverlay(listOf(work), hideBlocked = false).first().singleOrNull()
                graph.links.deliver(ticket, latest)
            } catch (_: io.github.teamper.jhs.parsers.ProtectedReview) {
                graph.notify(Notice("已保留原站短评，请到 JavDB 手动取消标记。"))
            } finally { graph.links.release(ticket) }
        }
    }

    fun undo(id: String) = action {
        graph.library.undo(id)
        graph.links.discard(id)
        graph.notify(Notice("已撤销"))
    }

    private fun action(block: suspend () -> Unit) {
        viewModelScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { graph.notify(Notice(operationError(error))) }
        }
    }

    private companion object {
        const val SESSION = "activeLoginSite"
        const val SHARE_ONLY = "shareOnly"
    }
}
