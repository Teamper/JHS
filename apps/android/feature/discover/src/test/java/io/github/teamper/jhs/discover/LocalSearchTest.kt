package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.*
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LocalSearchTest {
    private val dispatcher = StandardTestDispatcher()
    private val saved = SavedStateHandle()
    private val followed = MutableStateFlow(emptyList<Actor>())
    private val requests = mutableListOf<CatalogQuery>()
    private val queries = mutableListOf<LibraryQuery>()
    private val models = mutableListOf<SearchViewModel>()
    private val catalog = object : CatalogRepository by unused<CatalogRepository>() {
        override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        override suspend fun cachedList(query: CatalogQuery, advanced: Boolean): CatalogPage? = null
        override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
            requests += query
            return CatalogPage(listOf(Work("other", Source.JAVDB, "ABC-012", "其他"),
                Work("match", Source.JAVDB, query.text, "匹配")))
        }
        override fun observeCards(works: List<Work>, hideBlocked: Boolean) = flowOf(works)
    }
    private val library = object : LibraryRepository by unused<LibraryRepository>() {
        override val javDbLinks: JavDbLinkStore? = null
        override val recent = MutableStateFlow(emptyList<Work>())
        override val collections = MutableStateFlow(mapOf("c1" to "Alice", "c2" to "ＡＬＩＣＥ"))
        override fun observeWorks(query: LibraryQuery, limits: Flow<Int>): Flow<List<Work>> {
            queries += query
            return flowOf(emptyList())
        }
    }
    private val preferences = object : PreferencesRepository by unused<PreferencesRepository>() {
        override val values = flowOf(Preferences())
        override val searches = MutableStateFlow(emptyList<String>())
        override suspend fun rememberSearch(query: String) { searches.value += query }
    }

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() {
        models.forEach { it.viewModelScope.cancel() }
        Dispatchers.resetMain()
    }

    private fun create(number: String? = null) =
        SearchViewModel(saved, catalog, library, preferences, {}, followed, number).also { models += it }

    @Test fun typingUsesOnlyLocalIdentitiesAndTracksEditsWithoutSubmittingTheDraft() = runTest(dispatcher) {
        val first = Actor("a", "Alice", Source.JAVDB)
        val second = first.copy(source = Source.JAVBUS)
        followed.value = listOf(first, second, first, first.copy(id = "b"))
        val model = create()
        model.onEvent(SearchUiEvent.Input("  Ａli "))
        advanceUntilIdle()
        val matches = model.state.value.matches
        assertEquals(listOf("c1", "c2"), matches.collections.map { it.id })
        assertTrue(matches.collections.all { it.sameName })
        assertEquals(listOf("a", "javbus:a", "b"), matches.actors.map { it.key })
        followed.value = listOf(second)
        library.collections.value = mapOf("c2" to "其他")
        advanceUntilIdle()
        assertEquals(LocalMatches(actors = listOf(second)), model.state.value.matches)
        assertTrue(requests.isEmpty() && queries.isEmpty() && preferences.searches.value.isEmpty())

        model.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        assertEquals(setOf(false, true), requests.map { it.actorSearch }.toSet())
        assertTrue(model.state.value.submitted)
        model.onEvent(SearchUiEvent.Input("私密草稿"))
        model.onEvent(SearchUiEvent.ToggleExact)
        advanceUntilIdle()
        assertFalse(model.state.value.submitted)
        assertEquals(2, requests.size)
        assertEquals(listOf("Ａli"), preferences.searches.value)
        assertNull(saved.get<String>("submittedQuery"))
    }

    @Test fun exactRouteIsSeededOnceAndDoesNotSubmitAgainAfterClearingOrEditing() = runTest(dispatcher) {
        val model = create("fc2_1234567")
        assertTrue(model.state.value.submitted)
        advanceUntilIdle()
        assertEquals("FC2-PPV-1234567", requests.single().text)
        assertEquals(Source.FC2, requests.single().source)
        assertFalse(requests.single().actorSearch)
        assertTrue(queries.single().exactNumber)
        assertEquals("match", model.state.value.results.online.works.single().id)
        model.visible(false)
        model.visible(true)
        advanceUntilIdle()
        assertEquals(1, requests.size)
        model.onEvent(SearchUiEvent.Input(""))
        model.viewModelScope.cancel()
        val restored = create("fc2_1234567")
        advanceUntilIdle()
        assertFalse(restored.state.value.submitted)
        assertEquals("", restored.state.value.input.text)
        assertEquals(1, requests.size)
        assertTrue(preferences.searches.value.isEmpty())
    }

    @Test fun webOnlyCodeStillUsesAnExactNumberSearchAndNoActorRequest() = runTest(dispatcher) {
        val model = create("T28-789")
        advanceUntilIdle()
        assertEquals("T28-789", requests.single().text)
        assertFalse(requests.single().actorSearch)
        assertTrue(queries.single().exactNumber)
        assertEquals("match", model.state.value.results.online.works.single().id)
    }

    @Test fun continueBrowsingTracksRemovalAndClearingWithoutCreatingSearches() = runTest(dispatcher) {
        val first = Work("1", Source.JAVDB, "ABC-100", "一")
        val second = first.copy(id = "2", number = "ABC-200")
        library.recent.value = listOf(first, second)
        val model = create()
        advanceUntilIdle()
        assertEquals(listOf(first, second), model.state.value.visibleWorks)
        library.recent.value = listOf(second)
        advanceUntilIdle()
        assertEquals(listOf(second), model.state.value.visibleWorks)
        library.recent.value = emptyList()
        advanceUntilIdle()
        assertTrue(model.state.value.recent.isEmpty())
        assertTrue(requests.isEmpty() && preferences.searches.value.isEmpty())
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> error("Unexpected call $method")
    } as T
}
