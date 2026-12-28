package io.github.teamper.jhs.feature.common

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.ConnectionSettings
import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Only visible cards subscribe. Keep retries scoped to their current title and service revision. */
class CardTitlesViewModel(private val connections: ConnectionSettings) : ViewModel() {
    val version = connections.translationVersion
    private val problem = MutableStateFlow<TranslationFailure?>(null)
    val failure = problem.asStateFlow()

    private class Reader(val show: (String) -> Unit)
    private class Binding(val title: String, val revision: Int) {
        val readers = mutableSetOf<Reader>()
        var job: Job? = null
        var result: String? = null
        var error: TranslationFailure? = null
    }

    private val bindings = mutableMapOf<Pair<String, Int>, Binding>()

    fun bind(title: String, revision: Int, show: (String) -> Unit): AutoCloseable {
        if (revision != version.value) return AutoCloseable {}
        val key = title to revision
        val binding = bindings.getOrPut(key) { Binding(title, revision) }
        val reader = Reader(show)
        binding.readers += reader
        if (binding.job == null) request(binding, retry = false) else binding.result?.let(show)
        return AutoCloseable {
            if (binding.readers.remove(reader) && binding.readers.isEmpty()) {
                bindings.remove(key)
                binding.job?.cancel()
                publishFailure()
            }
        }
    }

    fun retry() {
        bindings.values.filter { it.error != null && it.revision == version.value }
            .forEach { request(it, retry = true) }
        publishFailure()
    }

    private fun request(binding: Binding, retry: Boolean) {
        binding.error = null
        binding.job = viewModelScope.launch {
            val text = try {
                connections.translate(binding.title, binding.revision, retry)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                ensureActive()
                if (binding.revision == version.value) {
                    binding.error = error as? TranslationFailure ?: TranslationFailure(TranslationProblem.UNAVAILABLE)
                    publishFailure()
                }
                return@launch
            }
            ensureActive()
            if (binding.revision == version.value) {
                binding.result = text
                binding.readers.toList().forEach { it.show(text) }
            }
        }
    }

    private fun publishFailure() {
        problem.value = bindings.values.firstOrNull { it.revision == version.value && it.error != null }?.error
    }
}
