package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.*
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DiscoveryReloadTest {
    private val dispatcher = StandardTestDispatcher()
    private val saved = SavedStateHandle()
    private val watched = Work("watched", Source.JAVDB, "ABC-100", "已看样本", subtitle = true)
    private val other = watched.copy(id = "second", number = "ABC-101")
    private val flags = MutableStateFlow(mapOf(watched.key to Status.WATCHED.bit))
    private val pages = mutableListOf<Int>()
    private val catalog = object : CatalogRepository by unused<CatalogRepository>() {
        override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        override suspend fun cachedList(query: CatalogQuery, advanced: Boolean): CatalogPage? = null
        override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
            kotlinx.coroutines.delay(1)
            pages += query.page
            return if (query.page == 1) CatalogPage(listOf(watched, other.copy(id = "silent", subtitle = false)), nextPage = 2)
                else CatalogPage(listOf(other), nextPage = 2)
        }
        override fun observeCards(works: List<Work>, hideBlocked: Boolean) = flags.map { local ->
            works.map { it.copy(flags = local[it.key] ?: 0) }
        }
    }
    private val library = object : LibraryRepository by unused<LibraryRepository>() {
        override val javDbLinks: JavDbLinkStore? = null
    }
    private val follow = object : FollowRepository by unused<FollowRepository>() {
        override val scanProgress = MutableStateFlow(ScanProgress())
    }
    private val preferences = object : PreferencesRepository by unused<PreferencesRepository>() {
        override val values = flowOf(Preferences(autoPage = false))
    }
    private lateinit var model: DiscoverViewModel
    private fun create() = DiscoverViewModel(saved, catalog, library, follow, preferences, {})

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        model = create()
    }

    @After fun tearDown() {
        model.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    @Test fun filtersRetainLoadedPagesAndUseTheLatestOverlayThroughRefreshAndRecreation() = runTest(dispatcher) {
        advanceUntilIdle()
        for (filter in listOf(CatalogFilter.HIDE_WATCHED, CatalogFilter.SUBTITLED)) {
            model.onEvent(DiscoverUiEvent.FilterChanged(filter))
        }
        advanceUntilIdle()
        assertTrue(model.state.value.works.isEmpty())
        assertEquals(2, model.state.value.feed.nextPage)
        assertEquals(listOf(1), pages)
        model.onEvent(DiscoverUiEvent.NextPage)
        advanceUntilIdle()
        assertEquals(listOf(other), model.state.value.works)
        assertNull(model.state.value.feed.nextPage)
        flags.value = emptyMap()
        advanceUntilIdle()
        assertEquals(listOf(watched, other), model.state.value.works)
        assertEquals(listOf(1, 2), pages)
        model.onEvent(DiscoverUiEvent.Refresh)
        runCurrent()
        assertTrue(model.state.value.feed.refreshing)
        flags.value = mapOf(watched.key to Status.DOWNLOADED.bit)
        model.onEvent(DiscoverUiEvent.FilterChanged(CatalogFilter.HIDE_DOWNLOADED))
        advanceUntilIdle()
        assertTrue(model.state.value.works.isEmpty())
        assertEquals(2, model.state.value.feed.nextPage)
        val filters = model.state.value.options.filters
        model.viewModelScope.cancel()
        model = create()
        advanceUntilIdle()
        assertEquals(filters, model.state.value.options.filters)
        assertTrue(model.state.value.works.isEmpty())
        model.onEvent(DiscoverUiEvent.ClearLocalFilters)
        advanceUntilIdle()
        assertEquals(2, model.state.value.works.size)
        assertEquals(listOf(1, 2, 1, 1), pages)
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> error("Unexpected call $method")
    } as T
}
