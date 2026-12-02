package io.github.teamper.jhs.feature.common

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.ConnectionSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

class CardTitlesViewModel(private val connections: ConnectionSettings) : ViewModel() {
    val version = connections.translationVersion

    fun bind(title: String, revision: Int, show: (String) -> Unit): AutoCloseable {
        val job = viewModelScope.launch {
            try {
                val translated = connections.translate(title, revision, retry = false)
                currentCoroutineContext().ensureActive()
                show(translated)
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { /* Keep the original title when its translation is unavailable. */ }
        }
        return AutoCloseable { job.cancel() }
    }
}
