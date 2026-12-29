package io.github.teamper.jhs.mine

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.One115SyncRepository
import io.github.teamper.jhs.data.One115SyncStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch

class One115SyncViewModel(private val repository: One115SyncRepository) : ViewModel() {
    private val error = MutableStateFlow("")
    val status = combine(repository.status, error) { current, problem ->
        if (problem.isBlank()) current else current.copy(message = problem)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), One115SyncStatus())

    fun setEnabled(enabled: Boolean) = run { if (enabled) repository.enable() else repository.disable() }
    fun syncNow() = run { repository.syncNow() }

    private fun run(action: suspend () -> Unit) = viewModelScope.launch {
        error.value = ""
        try { action() }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { error.value = "无法确认 115 账号，请先登录并检查网络。" }
    }
}
