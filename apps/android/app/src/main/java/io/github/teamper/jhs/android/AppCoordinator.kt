package io.github.teamper.jhs.android

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.session.LoginInput
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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

    init { initialize() }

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
        return graph.http.beginLogin(site, privacy, target).also { saved[SESSION] = site }
    }

    fun closeLogin(completed: Boolean, token: String? = null) {
        val site = saved.remove<String>(SESSION) ?: return
        graph.http.finishLogin(site)
        graph.catalog.invalidateSession(site)
        if (!completed) return
        action {
            if (site == "pan123" && token != null) withContext(Dispatchers.IO) { graph.cloud.saveToken(token) }
            graph.notify(Notice("已返回 JHS，可核对连接状态"))
        }
    }

    fun undo(id: String) = action {
        graph.library.undo(id)
        graph.notify(Notice("已撤销"))
    }

    private fun action(block: suspend () -> Unit) {
        viewModelScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { graph.notify(Notice(operationError(error))) }
        }
    }

    private companion object { const val SESSION = "activeLoginSite" }
}
