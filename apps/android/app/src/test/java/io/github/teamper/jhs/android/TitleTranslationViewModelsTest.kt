package io.github.teamper.jhs.android

import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.detail.DetailUiEvent
import io.github.teamper.jhs.detail.DetailViewModel
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import java.lang.reflect.Proxy
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TitleTranslationViewModelsTest {
    private val dispatcher = StandardTestDispatcher()
    private val version = MutableStateFlow(0)
    private val calls = mutableListOf<Pair<String, Boolean>>()
    private var answer: suspend (String, Boolean) -> String = { _, _ -> "天气很好" }
    private val connections = object : ConnectionSettings by unused<ConnectionSettings>() {
        override val translationVersion = version
        override suspend fun translate(title: String, version: Int, retry: Boolean): String {
            calls += title to retry
            return answer(title, retry)
        }
    }
    private lateinit var cards: CardTitlesViewModel

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        cards = CardTitlesViewModel(connections)
    }

    @After fun tearDown() {
        cards.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    @Test fun retryOnlyRunsOncePerStillVisibleFailedTitle() = runTest(dispatcher) {
        answer = { title, retry ->
            if (title != "晴れ" && !retry) throw TranslationFailure(TranslationProblem.NETWORK)
            if (title == "晴れ") "晴" else "下雨"
        }
        val results = mutableListOf<String>()
        cards.bind("晴れ", 0, results::add)
        cards.bind("雨", 0, results::add)
        cards.bind("雨", 0, results::add)
        val hidden = cards.bind("雪", 0, results::add)
        runCurrent()
        assertEquals(TranslationProblem.NETWORK, cards.failure.value?.problem)
        hidden.close()
        repeat(2) { cards.retry() }
        runCurrent()
        assertEquals(listOf("晴れ" to false, "雨" to false, "雪" to false, "雨" to true), calls)
        assertEquals(listOf("晴", "下雨", "下雨"), results)
        assertNull(cards.failure.value)
    }

    @Test fun closingOrReconfiguringDropsLateResponsesAndErrors() = runTest(dispatcher) {
        val reply = CompletableDeferred<Unit>()
        answer = { title, _ ->
            withContext(NonCancellable) { reply.await() }
            if (title == "雨") error("private fixture")
            "过期结果"
        }
        val results = mutableListOf<String>()
        val closed = cards.bind("晴れ", 0, results::add)
        cards.bind("雪", 0, results::add)
        cards.bind("雨", 0, results::add)
        runCurrent()
        closed.close()
        version.value++
        cards.bind("不应请求", 0, results::add)
        reply.complete(Unit)
        runCurrent()
        assertEquals(3, calls.size)
        assertTrue(results.isEmpty())
        assertNull(cards.failure.value)
        val current = cards.bind("雨", 1, results::add)
        runCurrent()
        assertEquals(TranslationProblem.UNAVAILABLE, cards.failure.value?.problem)
        assertFalse(cards.failure.value.toString().contains("private"))
        current.close()
        assertNull(cards.failure.value)
    }

    @Test fun detailsShareTheBareTitleAndAnExplicitRetryIsNotReplayedOnResume() = runTest(dispatcher) {
        val preferences = object : PreferencesRepository by unused<PreferencesRepository>() {
            override val values = MutableStateFlow(Preferences())
        }
        val library = object : LibraryRepository by unused<LibraryRepository>() {
            override val javDbLinks = null
            override val sheetPolicy = flowOf(SheetPolicy())
            override val defaultCloud = flowOf(null)
            override val rules = flowOf(RuleDraft(emptyList(), emptyList(), emptyList(), emptyList()))
            override suspend fun recordVisit(work: Work) {}
        }
        val catalog = object : CatalogRepository by unused<CatalogRepository>() {
            override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
            override fun observeCards(works: List<Work>, hideBlocked: Boolean) = flowOf(works)
        }
        val work = Work("fixture", Source.JAVBUS, "ABC-123", "ABC-123 いい天気です")
        val model = DetailViewModel(work, catalog, library, preferences, connections, {},
            findMagnets = { _, _ -> error("unused") }, submitMagnet = { _, _, _, _ -> error("unused") })
        try {
            model.onEvent(DetailUiEvent.Visible(true))
            runCurrent()
            assertTrue(calls.isEmpty())
            answer = { _, _ -> throw TranslationFailure(TranslationProblem.DISABLED) }
            preferences.values.value = Preferences(translate = true)
            runCurrent()
            assertTrue(model.state.value.title?.configure == true)
            answer = { _, _ -> "天气很好" }
            model.onEvent(DetailUiEvent.RetryTranslation)
            runCurrent()
            assertEquals("天气很好", model.state.value.title?.text)
            preferences.values.value = preferences.values.value.copy(showOriginalTitle = false)
            runCurrent()
            assertFalse(model.state.value.showOriginalTitle)
            model.onEvent(DetailUiEvent.Visible(false))
            runCurrent()
            assertNull(model.state.value.title)
            model.onEvent(DetailUiEvent.Visible(true))
            runCurrent()
            assertEquals(listOf(false, true, false), calls.map { it.second })
            assertTrue(calls.all { it.first == "いい天気です" })
            preferences.values.value = Preferences(translate = false)
            runCurrent()
            assertNull(model.state.value.title)
        } finally {
            model.viewModelScope.cancel()
        }
    }

    private inline fun <reified T> unused(): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, _ ->
            throw AssertionError("Unexpected call to " + method.name)
        } as T
}
