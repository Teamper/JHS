package io.github.teamper.jhs.android

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import androidx.lifecycle.SavedStateHandle
import java.io.File
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.SubmissionResult
import io.github.teamper.jhs.parsers.SheetSource
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.follow.*
import io.github.teamper.jhs.library.*
import io.github.teamper.jhs.mine.CloudTasksViewModel
import io.github.teamper.jhs.mine.MineViewModel
import io.github.teamper.jhs.mine.PanelStatus
import io.github.teamper.jhs.mine.WebDavViewModel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.sync.SyncModel
import io.github.teamper.jhs.sync.WebDavProfile
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.HttpUrl
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FeatureViewModelsTest {
    private val dispatcher = StandardTestDispatcher()
    private val models = mutableListOf<ViewModel>()
    private val library = FakeLibrary()
    private val catalog = FakeCatalog(library)
    private val preferences = FakePreferences()
    private val following = FakeFollow()
    private val messages = mutableListOf<Notice>()
    private val first = Work("one", Source.JAVDB, "ABC-123", "第一部")
    private val second = Work("two", Source.JAVDB, "ABC-124", "第二部")
    private val actor = Actor("person", "样本演员", Source.JAVDB, heightCm = 153, cup = "A")

    @Before fun setMain() { Dispatchers.setMain(dispatcher) }

    @After fun resetMain() {
        models.forEach { it.viewModelScope.cancel() }
        Dispatchers.resetMain()
    }

    private fun unusedSync(): SyncRepository {
        val type = SyncRepository::class.java
        return Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, _ ->
            throw AssertionError("Unexpected sync call: " + method.name)
        } as SyncRepository
    }

    @Test fun themeDraftStartsFromLoadedPreferencesAndOnlyAppliesOnSave() = runTest(dispatcher) {
        val sync = object : SyncRepository by unusedSync() {
            override val status = MutableStateFlow(DavSyncStatus())
        }
        preferences.values.value = Preferences(theme = ThemeMode.LIGHT)
        val model = track(MineViewModel(preferences, library, following, sync))
        model.update { it.copy(compact = true) }
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        assertFalse(model.state.value!!.dirty)
        assertEquals(ThemeMode.LIGHT, model.state.value!!.preferences.theme)
        model.update { it.copy(compact = true) }
        model.save()
        runCurrent()
        assertTrue(preferences.values.value.compact)
        assertEquals(ThemeMode.LIGHT, preferences.values.value.theme)

        model.update { it.copy(theme = ThemeMode.SYSTEM) }
        sync.status.value = DavSyncStatus(phase = DavPhase.RUNNING)
        runCurrent()
        assertTrue(model.state.value!!.dirty)
        assertEquals(ThemeMode.SYSTEM, model.state.value!!.preferences.theme)
        assertEquals(ThemeMode.LIGHT, preferences.values.value.theme)
        model.save()
        runCurrent()
        assertEquals(ThemeMode.SYSTEM, preferences.values.value.theme)
        assertFalse(model.state.value!!.dirty)
        assertEquals(PanelStatus(), model.status.value)
    }

    @Test fun failedSettingsSaveKeepsTheDraftAndRetryDismissesOnlyTheSaveFeedback() = runTest(dispatcher) {
        var fail = true
        val storage = object : PreferencesRepository by preferences {
            override suspend fun update(transform: (Preferences) -> Preferences) {
                if (fail) throw IOException()
                preferences.update(transform)
            }
        }
        val sync = object : SyncRepository by unusedSync() {
            override val status = MutableStateFlow(DavSyncStatus())
            override suspend fun profile() = WebDavProfile.from("https://dav.invalid/", "", "")
            override suspend fun sync(profile: WebDavProfile) = 2
        }
        val model = track(MineViewModel(storage, library, following, sync))
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        model.update { it.copy(compact = true) }
        model.save()
        runCurrent()
        assertTrue(model.state.value!!.dirty)
        assertTrue(model.state.value!!.preferences.compact)
        assertFalse(preferences.values.value.compact)
        assertFalse(model.status.value.busy)
        assertFalse(model.status.value.message.isNullOrBlank())

        fail = false
        model.save()
        runCurrent()
        assertTrue(preferences.values.value.compact)
        assertFalse(model.state.value!!.dirty)
        assertEquals(PanelStatus(), model.status.value)
        model.syncNow()
        runCurrent()
        assertEquals("同步完成，合入 2 个远端快照", model.status.value.message)
    }

    @Test fun directoryTestsKeepTheLastSyncIndependentAndScopedToItsAccountAndFolder() = runTest(dispatcher) {
        val saved = WebDavProfile.from("https://dav.invalid/files", "fixture", "")
        val previous = DavSyncStatus(DavPhase.FAILED, 1234L, error = "HTTP 302", binding = saved.binding)
        var failure: Exception? = null
        val sync = object : SyncRepository by unusedSync() {
            override val status = MutableStateFlow(previous)
            override suspend fun profile() = saved
            override suspend fun test(profile: WebDavProfile) {
                assertEquals(saved, profile)
                failure?.let { throw it }
            }
        }
        val model = track(WebDavViewModel(sync, preferences) {})
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        val form = model.state.value.form
        model.test()
        runCurrent()
        val check = requireNotNull(model.state.value.directoryTest)
        assertTrue(requireNotNull(check.at) > previous.at)
        assertNull(check.error)
        assertEquals(previous, model.state.value.sync)
        assertEquals(PanelStatus(), model.status.value)

        failure = HttpStatusException(503)
        model.test()
        runCurrent()
        assertTrue(model.state.value.directoryTest!!.error!!.contains("503"))
        assertEquals(previous, model.state.value.sync)
        assertEquals(PanelStatus(), model.status.value)
        for (other in listOf(form.copy(user = "another"), form.copy(url = "https://dav.invalid/other"))) {
            model.edit(other)
            runCurrent()
            assertNull(model.state.value.directoryTest)
            assertEquals(DavSyncStatus(), model.state.value.sync)
        }
        model.edit(form)
        runCurrent()
        assertEquals(previous, model.state.value.sync)
        assertNull(model.state.value.directoryTest)
        sync.status.value = DavSyncStatus(DavPhase.SUCCEEDED, 2345L, 3, binding = saved.binding)
        runCurrent()
        assertEquals(sync.status.value, model.state.value.sync)
    }

    @Test fun editingTheDavFormRetiresLateTestResultsEvenWhenTheUserChangesItBack() = runTest(dispatcher) {
        var gate = CompletableDeferred<Unit>()
        val sync = object : SyncRepository by unusedSync() {
            override val status = MutableStateFlow(DavSyncStatus())
            override suspend fun profile() = WebDavProfile.from("https://dav.invalid/", "", "")
            override suspend fun test(profile: WebDavProfile) = gate.await()
            override suspend fun save(profile: WebDavProfile) = Unit
        }
        val model = track(WebDavViewModel(sync, preferences) {})
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        val form = model.state.value.form
        for (fail in listOf(false, true)) {
            gate = CompletableDeferred()
            model.test()
            runCurrent()
            assertTrue(model.status.value.busy)
            assertNull(requireNotNull(model.state.value.directoryTest).at)
            model.edit(form.copy(password = "fixture"))
            model.edit(form)
            if (fail) gate.completeExceptionally(HttpStatusException(503)) else gate.complete(Unit)
            runCurrent()
            assertNull(model.state.value.directoryTest)
            assertEquals(PanelStatus(), model.status.value)
        }
        gate = CompletableDeferred(Unit)
        model.edit(form.copy(password = "fixture"))
        model.test()
        runCurrent()
        val tested = requireNotNull(model.state.value.directoryTest)
        assertNotNull(tested.at)
        assertNull(tested.error)
        model.save()
        runCurrent()
        assertEquals("", model.state.value.form.password)
        assertEquals(tested, model.state.value.directoryTest)
        assertEquals("连接已保存", model.status.value.message)
        model.edit(form.copy(user = "other"))
        runCurrent()
        assertNull(model.state.value.directoryTest)
        assertEquals(PanelStatus(), model.status.value)
    }

    @Test fun discoveryLoadsPaginatesRetriesAndFiltersObservedState() = runTest(dispatcher) {
        var attempts = 0
        catalog.listAnswer = { query, _ ->
            if (query.page == 1) CatalogPage(listOf(first), nextPage = 2)
            else if (attempts++ == 0) throw IOException()
            else CatalogPage(listOf(second))
        }
        val response = CompletableDeferred<Unit>().also { catalog.gate = it }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        runCurrent()
        assertTrue(model.state.value.feed.loading)
        response.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf(first), model.state.value.works)
        model.onEvent(DiscoverUiEvent.NextPage)
        advanceUntilIdle()
        assertNotNull(model.state.value.feed.issue)
        assertEquals(listOf(first), model.state.value.works)
        model.onEvent(DiscoverUiEvent.Retry)
        advanceUntilIdle()
        assertEquals(listOf(first, second), model.state.value.works)
        model.actions.edit(listOf(second), WorkEdit.Flag(Status.FAVORITE, true))
        model.onEvent(DiscoverUiEvent.FilterChanged(CatalogFilter.FAVORITE))
        advanceUntilIdle()
        assertEquals(listOf(second.key), model.state.value.works.map(Work::key))
        assertEquals(listOf(1, 2, 2), catalog.queries.map(CatalogQuery::page))
    }

    @Test fun discoveryShowsStoredPageAtOnceThenReplacesIt() = runTest(dispatcher) {
        library.works.value = listOf(first.copy(flags = Status.FAVORITE.bit))
        catalog.savedList = { CatalogPage(listOf(first), nextPage = 2) }
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(second, first), nextPage = 2) }
        val refresh = CompletableDeferred<Unit>().also { catalog.gate = it }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        runCurrent()
        assertEquals(1, catalog.queries.size)
        assertTrue(model.state.value.feed.loading)
        assertEquals(Status.FAVORITE.bit, model.state.value.works.single().flags)
        assertNull(model.state.value.feed.nextPage)
        model.onEvent(DiscoverUiEvent.NextPage)
        refresh.complete(Unit)
        runCurrent()
        assertEquals(listOf(second.key, first.key), model.state.value.works.map(Work::key))
        assertEquals(2, model.state.value.feed.nextPage)
        assertFalse(model.state.value.feed.loading)
        assertEquals(listOf(1), catalog.queries.map(CatalogQuery::page))
    }

    @Test fun failedOrInterruptedRefreshKeepsStoredPageUntilTheSessionChanges() = runTest(dispatcher) {
        catalog.savedList = { CatalogPage(listOf(first), nextPage = 2) }
        catalog.listAnswer = { _, _ -> throw IOException() }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        advanceUntilIdle()
        assertNotNull(model.state.value.feed.issue)
        assertEquals(listOf(first), model.state.value.works)
        assertNull(model.state.value.feed.nextPage)
        catalog.listAnswer = { _, _ -> throw CancellationException() }
        model.onEvent(DiscoverUiEvent.Retry)
        advanceUntilIdle()
        assertNotNull(model.state.value.feed.issue)
        assertFalse(model.state.value.feed.loading)
        catalog.savedList = { null }
        catalog.gate = CompletableDeferred()
        catalog.invalidateSession("javdb")
        runCurrent()
        assertTrue(model.state.value.works.isEmpty())
        assertTrue(model.state.value.feed.loading)
    }

    @Test fun onlySuccessiveOptionChangesAreDebounced() = runTest(dispatcher) {
        catalog.savedList = { query -> CatalogPage(listOf(second)).takeIf { query.category == "western" } }
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(first)) }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        runCurrent()
        assertEquals(1, catalog.queries.size)
        model.onEvent(DiscoverUiEvent.CategoryChanged("censored"))
        advanceTimeBy(100)
        model.onEvent(DiscoverUiEvent.CategoryChanged("western"))
        advanceTimeBy(100)
        assertEquals(1, catalog.queries.size)
        assertEquals(listOf(second), model.state.value.works)
        advanceTimeBy(100)
        assertEquals(listOf("all", "western"), catalog.queries.map(CatalogQuery::category))
        model.onEvent(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        runCurrent()
        assertEquals(3, catalog.queries.size)
    }

    @Test fun storedDetailIsVisibleButCannotSubmitBeforeAFreshLoad() = runTest(dispatcher) {
        val magnet = Magnet("magnet:?xt=urn:btih:" + "0".repeat(40), "样本")
        val submitted = mutableListOf<Work>()
        catalog.savedDetail = first.copy(title = "缓存详情", magnets = listOf(magnet))
        catalog.detailAnswer = { _, _ -> throw IOException() }
        val refresh = CompletableDeferred<Unit>().also { catalog.gate = it }
        val model = track(DetailViewModel(first, catalog, library, preferences, FakeConnections(), messages::add,
            findMagnets = { _, _ -> emptyList() }, submitMagnet = { _, work, _, _ -> submitted += work; SubmissionResult("已投递") }))
        model.onEvent(DetailUiEvent.Visible(true))
        runCurrent()
        assertEquals("缓存详情", model.state.value.work.title)
        assertTrue(model.state.value.cached && model.state.value.loading)
        model.onEvent(DetailUiEvent.SubmitMagnet("one115", magnet))
        refresh.complete(Unit)
        advanceUntilIdle()
        assertEquals("缓存详情", model.state.value.work.title)
        assertNotNull(model.state.value.issue)
        model.onEvent(DetailUiEvent.SubmitMagnet("one115", magnet))
        catalog.detailAnswer = { _, _ -> throw CancellationException() }
        model.onEvent(DetailUiEvent.RetryDetail)
        advanceUntilIdle()
        assertFalse(model.state.value.ready)
        assertTrue(submitted.isEmpty())

        catalog.detailAnswer = { seed, _ -> seed.copy(title = "最新详情", magnets = listOf(magnet)) }
        model.onEvent(DetailUiEvent.RetryDetail)
        advanceUntilIdle()
        assertTrue(model.state.value.ready)
        assertFalse(model.state.value.cached)
        model.onEvent(DetailUiEvent.SubmitMagnet("one115", magnet))
        advanceUntilIdle()
        assertEquals("最新详情", submitted.single().title)
    }

    @Test fun sessionChangeDropsStoredDetail() = runTest(dispatcher) {
        catalog.savedDetail = first.copy(title = "缓存详情")
        catalog.gate = CompletableDeferred()
        val model = track(DetailViewModel(first, catalog, library, preferences, FakeConnections(), messages::add,
            findMagnets = { _, _ -> emptyList() }, submitMagnet = { _, _, _, _ -> SubmissionResult("已投递") }))
        runCurrent()
        assertEquals("缓存详情", model.state.value.work.title)
        catalog.invalidateSession("javdb")
        runCurrent()
        assertEquals(first.title, model.state.value.work.title)
        assertFalse(model.state.value.cached)
        assertTrue(model.state.value.loading)
    }

    @Test fun closingFiltersRetiresLateFacetResultsAndRefreshCannotRestartInitialLoad() = runTest(dispatcher) {
        val loading = CompletableDeferred<CatalogPage>()
        val delayed = CompletableDeferred<CatalogPage>()
        catalog.listAnswer = { query, _ ->
            if (query.facets) withContext(NonCancellable) { delayed.await() } else loading.await()
        }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        advanceUntilIdle()
        model.onEvent(DiscoverUiEvent.Refresh)
        model.onEvent(DiscoverUiEvent.ReadFacets)
        advanceUntilIdle()
        assertTrue(model.state.value.facets.loading)
        model.onEvent(DiscoverUiEvent.CloseFacets)
        delayed.complete(CatalogPage(facets = listOf(Facet("key", "item", "旧标签"))))
        loading.complete(CatalogPage(listOf(first)))
        advanceUntilIdle()
        assertEquals(CatalogFacets(), model.state.value.facets)
        assertEquals(listOf(first), model.state.value.works)
        assertEquals(1, catalog.queries.count { !it.facets })
    }

    @Test fun cardsDoNotFlashEmptyBetweenCatalogResponseAndLocalProjection() = runTest(dispatcher) {
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(first), nextPage = 2) }
        val localReady = CompletableDeferred<Unit>()
        catalog.beforeProjection = { localReady.await() }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        advanceUntilIdle()
        assertTrue(model.state.value.feed.loading)
        assertNull(model.state.value.feed.nextPage)
        model.visible(false)
        model.visible(true)
        localReady.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, catalog.queries.size)
        assertEquals(listOf(first), model.state.value.works)
        assertFalse(model.state.value.feed.loading)
        assertEquals(2, model.state.value.feed.nextPage)
    }

    @Test fun pausedCatalogIgnoresLateResultsAndResumesOnlyTheCurrentRequest() = runTest(dispatcher) {
        val delayed = CompletableDeferred<CatalogPage>()
        var attempts = 0
        catalog.listAnswer = { _, _ ->
            if (attempts++ == 0) withContext(NonCancellable) { delayed.await() } else CatalogPage(listOf(second))
        }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, following, preferences, messages::add))
        advanceUntilIdle()
        model.visible(false)
        model.onEvent(DiscoverUiEvent.ChangeChannel(Channel.POPULAR))
        delayed.complete(CatalogPage(listOf(first)))
        advanceUntilIdle()
        assertTrue(model.state.value.works.isEmpty())
        assertEquals(1, attempts)
        model.visible(true)
        advanceUntilIdle()
        assertEquals(listOf(second), model.state.value.works)
        model.visible(false)
        model.visible(true)
        advanceUntilIdle()
        assertEquals(2, attempts)
    }

    @Test fun searchKeepsLocalAndOnlineResultsWhenActorSearchNeedsLogin() = runTest(dispatcher) {
        var attempts = 0
        library.works.value = listOf(first.copy(title = actor.name))
        catalog.listAnswer = { query, advanced ->
            assertFalse(advanced)
            assertEquals(actor.name, query.text)
            if (!query.actorSearch) CatalogPage(listOf(second))
            else if (attempts++ == 0) throw CatalogAccessRequired("javdb")
            else CatalogPage(actors = listOf(actor))
        }
        val model = track(SearchViewModel(SavedStateHandle(), catalog, library, preferences, messages::add))
        model.onEvent(SearchUiEvent.Input(actor.name))
        model.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        val results = model.state.value.results
        assertEquals("javdb", results.actors.issue?.loginSite)
        assertEquals(first.key, results.local.works.single().key)
        assertEquals(second, results.online.works.single())
        assertEquals(listOf(actor.name), model.state.value.history)
        catalog.invalidateSession("pan123")
        advanceUntilIdle()
        assertEquals(1, attempts)
        catalog.invalidateSession("javdb")
        advanceUntilIdle()
        assertEquals(listOf(actor), model.state.value.results.actors.actors)
        assertNull(model.state.value.results.actors.issue)
        assertEquals(2, attempts)
        assertEquals(1, catalog.queries.count { !it.actorSearch })
    }

    @Test fun selectAllExcludesTheCollapsedPartOfOnlineSearchResults() = runTest(dispatcher) {
        val works = (1..10).map { first.copy(id = it.toString(), number = "ABC-" + it) }
        catalog.listAnswer = { query, _ -> if (query.actorSearch) CatalogPage(actors = listOf(actor)) else CatalogPage(works) }
        val model = track(SearchViewModel(SavedStateHandle(), catalog, library, preferences, messages::add))
        model.onEvent(SearchUiEvent.Input("样本"))
        model.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        assertEquals(works.take(4), model.state.value.results.works)
        model.onEvent(SearchUiEvent.ExpandOnline)
        advanceUntilIdle()
        assertEquals(works, model.state.value.results.works)
        assertEquals(2, catalog.queries.size)
    }

    @Test fun searchPrioritizesCompleteNumbersAndRestoresExactSearchWithoutActorRequests() = runTest(dispatcher) {
        library.works.value = listOf(first)
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(second, first)) }
        val saved = SavedStateHandle()
        val model = track(SearchViewModel(saved, catalog, library, preferences, messages::add))
        model.onEvent(SearchUiEvent.Input("ａｂｃ１２３"))
        model.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        assertEquals("ABC-123", catalog.queries.single().text)
        assertEquals(first, model.state.value.results.local.works.single())
        assertEquals(listOf(first, second), model.state.value.results.online.works)
        model.onEvent(SearchUiEvent.ToggleExact)
        advanceUntilIdle()
        assertEquals(listOf(first), model.state.value.results.online.works)
        val restored = track(SearchViewModel(saved, catalog, library, preferences, messages::add))
        advanceUntilIdle()
        assertTrue(restored.state.value.input.exact)
        assertEquals(listOf(first), restored.state.value.results.online.works)
        assertEquals(1, preferences.searches.value.size)
        restored.onEvent(SearchUiEvent.Input("FC2 1234567"))
        restored.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        assertEquals(Source.FC2, catalog.queries.last().source)
        assertEquals("FC2-PPV-1234567", catalog.queries.last().text)
        assertFalse(catalog.queries.any { it.actorSearch })
        restored.onEvent(SearchUiEvent.Input(""))
        advanceUntilIdle()
        assertFalse(restored.state.value.submitted)
        assertTrue(restored.state.value.results.works.isEmpty())
    }

    @Test fun followedChannelDeduplicatesByNumberSortsByDateAndKeepsDecisionsOut() = runTest(dispatcher) {
        val other = Actor("two", "第二位", Source.JAVDB)
        val old = first.copy(releaseDate = "2026-01-01")
        val latest = second.copy(releaseDate = "2026/02/01")
        following.updates.value = listOf(FollowWork(old, actor), FollowWork(latest, actor),
            FollowWork(latest.copy(id = "alias", number = "abc124"), other),
            FollowWork(first.copy(id = "legacy", number = "FC2-1234567"), actor),
            FollowWork(first.copy(id = "current", number = "FC2-PPV-1234567"), other, FollowDisposition.IGNORED),
            FollowWork(first.copy(id = "ignored", number = "ABC-200"), other, FollowDisposition.IGNORED),
            FollowWork(first.copy(id = "later", number = "ABC-201"), actor, FollowDisposition.SNOOZED))
        val saved = SavedStateHandle()
        val model = track(DiscoverViewModel(saved, catalog, library, following, preferences, messages::add))
        model.onEvent(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED))
        advanceUntilIdle()
        assertEquals(listOf("ABC-124", "ABC-123"), model.state.value.works.map(Work::number))
        assertEquals(listOf(actor, other), model.state.value.works.first().cast)
        model.onEvent(DiscoverUiEvent.ToggleScan)
        advanceUntilIdle()
        assertTrue(model.state.value.scan.running)
        model.onEvent(DiscoverUiEvent.ToggleScan)
        val restored = track(DiscoverViewModel(saved, catalog, library, following, preferences, messages::add))
        advanceUntilIdle()
        assertEquals(Channel.FOLLOWED, restored.state.value.options.channel)
        assertFalse(restored.state.value.scan.running)
        assertTrue(catalog.queries.isEmpty())
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(second)) }
        restored.onEvent(DiscoverUiEvent.ChangeChannel(Channel.POPULAR))
        advanceUntilIdle()
        assertEquals("movies", catalog.queries.single().ranking)
        restored.onEvent(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        advanceUntilIdle()
        assertEquals(Source.FC2, catalog.queries.last().source)
    }

    @Test fun newSearchCannotSelectThePreviousLocalPageWhileItsReaderIsClosing() = runTest(dispatcher) {
        library.works.value = listOf(first, second)
        catalog.listAnswer = { _, _ -> CatalogPage() }
        val closing = CompletableDeferred<Unit>()
        val delayed = object : LibraryRepository by library {
            override fun observeWorks(query: LibraryQuery, limits: Flow<Int>) =
                library.observeWorks(query, limits).onCompletion {
                    if (query.text == first.number) withContext(NonCancellable) { closing.await() }
                }
        }
        val model = track(SearchViewModel(SavedStateHandle(), catalog, delayed, preferences, messages::add))
        model.onEvent(SearchUiEvent.HistoryItem(requireNotNull(first.number)))
        advanceUntilIdle()
        model.actions.selectAll(model.state.value.visibleWorks)
        val old = model.actions.selection.value.freeze()
        model.onEvent(SearchUiEvent.Input(requireNotNull(second.number)))
        model.onEvent(SearchUiEvent.Submit)
        runCurrent()
        val pending = model.state.value
        model.actions.showPage(null, pending.visibleWorks)
        model.actions.commit(old, BatchChange.Edit(WorkEdit.Remove))
        runCurrent()
        closing.complete(Unit)
        advanceUntilIdle()
        assertEquals(second.number, pending.results.query?.number)
        assertTrue(pending.visibleWorks.isEmpty())
        assertTrue(library.edits.isEmpty())
        assertEquals(listOf(second), model.state.value.visibleWorks)
    }

    @Test fun shareAndHistoryUseTheSameExactSearchForShortAndLongFc2Aliases() = runTest(dispatcher) {
        val code = "FC2-123"
        val item = first.copy(source = Source.FC2, number = code)
        val routed = mutableListOf<ShareDestination>()
        val local = object : ShareRepository {
            override suspend fun preview(numbers: List<String>) = SharedPreview(numbers.map { SharedItem(it) }, emptyMap())
            override suspend fun apply(items: List<SharedItem>, action: SharedAction): SharedResult = error("Unexpected write")
            override suspend fun undo(id: String): Unit = error("Unexpected undo")
        }
        val review = SharedTextReview(this, SavedStateHandle(), local, routed::add)
        review.receive(ShareInput("ABC-123"))
        review.onEvent(requireNotNull(review.state.value), ShareEvent.Edit("ＦＣ２＿１２３"))
        advanceUntilIdle()
        val shown = requireNotNull(review.state.value)
        assertTrue(routed.isEmpty())
        assertTrue(catalog.queries.isEmpty())
        repeat(2) { review.onEvent(shown, ShareEvent.Open) }
        val fromShare = (routed.single() as ShareDestination.Search).number
        assertEquals("FC2-PPV-123", fromShare)
        catalog.listAnswer = { _, _ -> CatalogPage(listOf(second, item)) }
        for (number in listOf(fromShare, historyNumber(code))) {
            val model = track(SearchViewModel(SavedStateHandle(), catalog, library, preferences, messages::add,
                initialNumber = number))
            advanceUntilIdle()
            assertEquals(listOf(item), model.state.value.visibleWorks)
        }
        assertEquals(List(2) { CatalogQuery(Source.FC2, fromShare) }, catalog.queries)
        assertTrue(preferences.searches.value.isEmpty())
        assertTrue(library.edits.isEmpty())
    }

    @Test fun libraryOnlyEnrichesTheViewportWithoutChangingTheWebDavProjection() = runTest(dispatcher) {
        val numbers = listOf("ZOZO-193", "ZEX-363", "YMDD-505") + (1..2000).map { "TEST-$it" }
        val original = numbers.map { number ->
            savedWork(buildJsonObject {
                put("carNum", number)
                put("url", "https://javdb.com/search?q=$number")
            })
        }
        library.works.value = original
        fun portable(rows: List<Work>) = PortableData.export(mapOf("car_list" to JsonArray(rows.map(Work::portableFields))))
        val before = portable(original)
        val shadow = SyncModel.project(before)
        fun card(number: String) = Work("id-$number", Source.JAVDB, number, "标题 $number",
            "https://javdb.com/v/id-$number", "https://javdb.com/cover.jpg", "2026-04-30")
        catalog.savedList = { if (it.text == numbers.first()) CatalogPage(listOf(card(it.text))) else null }
        catalog.listAnswer = { query, _ -> CatalogPage(listOf(card(query.text))) }
        val model = track(LibraryViewModel(SavedStateHandle(), library, preferences, {},
            metadata = LibraryMetadataEnricher(catalog, backgroundScope)))
        runCurrent()
        val rows = model.state.value.result.works
        assertEquals(rows.size, rows.distinctBy(Work::key).size)
        assertTrue(catalog.queries.isEmpty())
        model.onEvent(LibraryUiEvent.Viewport(rows.take(3)))
        runCurrent()
        assertEquals(card(numbers.first()), model.state.value.result.cards[rows.first()])
        model.onEvent(LibraryUiEvent.Viewport(rows.take(2)))
        advanceTimeBy(150)
        runCurrent()
        assertEquals(listOf(CatalogQuery(text = "ZEX-363")), catalog.queries)
        val page = model.state.value.result
        assertEquals(card("ZEX-363"), page.cards[rows[1]])
        assertEquals(rows, page.works)
        assertEquals(before, portable(page.works + library.works.value.drop(rows.size)))
        assertEquals(shadow, SyncModel.project(portable(library.works.value)))
        assertTrue(library.edits.isEmpty())
        assertTrue(library.recent.value.isEmpty())
        model.onEvent(LibraryUiEvent.Viewport(emptyList()))
        runCurrent()
        assertTrue(model.state.value.result.cards.isEmpty())
    }

    @Test fun artworkRefererCoversBareAndChildDomainsOnly() {
        for (host in listOf("javdb.com", "img.javdb.com", "jdbstatic.com", "c0.jdbstatic.com")) {
            assertEquals("https://javdb.com/", imageReferer(host))
        }
        for (host in listOf("123av.com", "img.123av.com", "123av.me", "cdn.123av.me")) {
            assertEquals("https://123av.com/", imageReferer(host))
        }
        for (host in listOf("javbus.com", "fakejavdb.com", "jdbstatic.com.example")) assertNull(imageReferer(host))
    }

    @Test fun libraryRefreshRetriesFailedJavBusCardsWithoutChangingNavigationOrPortableData() = runTest(dispatcher) {
        val bus = Work("ZEX-421", Source.JAVBUS, "ZEX-421", "ZEX-421", "https://www.javbus.com/ZEX-421",
            note = "私有备注", flags = Status.FAVORITE.bit)
        library.works.value = listOf(bus)
        fun portable() = PortableData.export(mapOf("car_list" to JsonArray(library.works.value.map(Work::portableFields))))
        val before = portable()
        val shadow = SyncModel.project(before)
        val remote = Work("new", Source.JAVDB, bus.number, "补全标题", "https://javdb.com/v/new",
            "https://c0.jdbstatic.com/covers/421.jpg")
        catalog.listAnswer = { _, _ -> if (catalog.queries.size == 1) throw IOException() else CatalogPage(listOf(remote)) }
        val model = track(LibraryViewModel(SavedStateHandle(), library, preferences, {},
            metadata = LibraryMetadataEnricher(catalog, backgroundScope)))
        runCurrent()
        val viewport = LibraryUiEvent.Viewport(listOf(bus))
        model.onEvent(viewport)
        advanceTimeBy(150)
        runCurrent()
        assertTrue(model.state.value.result.cards.isEmpty())
        model.onEvent(viewport)
        advanceTimeBy(150)
        runCurrent()
        assertEquals(1, catalog.queries.size)
        model.onEvent(LibraryUiEvent.Refresh)
        advanceTimeBy(150)
        runCurrent()
        assertEquals(List(2) { CatalogQuery(text = "ZEX-421") }, catalog.queries)
        val page = model.state.value.result
        assertEquals(bus.copy(title = remote.title, cover = remote.cover), page.cards[bus])
        assertSame(bus, libraryDetailTarget(bus, page.cards))
        assertEquals(listOf(bus), page.works)
        assertEquals(before, portable())
        assertEquals(shadow, SyncModel.project(portable()))
        assertTrue(library.edits.isEmpty())
        assertTrue(library.recent.value.isEmpty())
    }

    @Test fun libraryRepeatedViewportAfterCooldownRetriesPartialTitleAndStopsWhenComplete() = runTest(dispatcher) {
        val item = Work("YMDD-505", Source.JAVDB, "YMDD-505", "YMDD-505")
        library.works.value = listOf(item)
        var time = 0L
        val partial = item.copy(title = "已有标题")
        catalog.savedList = { CatalogPage(listOf(partial)) }
        catalog.listAnswer = { _, _ -> if (catalog.queries.size == 1) CatalogPage()
            else CatalogPage(listOf(item.copy(cover = "https://jdbstatic.com/505.jpg"))) }
        val model = track(LibraryViewModel(SavedStateHandle(), library, preferences, {},
            metadata = LibraryMetadataEnricher(catalog, backgroundScope) { time }))
        val viewport = LibraryUiEvent.Viewport(listOf(item))
        fun notifyViewport() {
            model.onEvent(viewport)
            advanceTimeBy(150)
            runCurrent()
        }
        notifyViewport()
        assertEquals(partial, model.state.value.result.cards[item])
        time = 59_999_999_999L
        notifyViewport()
        assertEquals(1, catalog.queries.size)
        time++
        notifyViewport()
        notifyViewport()
        assertEquals(2, catalog.queries.size)
        assertEquals(partial.copy(cover = "https://jdbstatic.com/505.jpg"), model.state.value.result.cards[item])
    }

    @Test fun libraryLoadsPastOneThousandAndAppliesBothSidesOfSmartShelves() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        val model = track(LibraryViewModel(saved, library, preferences, messages::add))
        library.works.value = (1..1021).map { first.copy(id = it.toString(), number = "ABC-" + it) }
        advanceUntilIdle()
        assertEquals(1021, model.state.value.total)
        repeat(17) {
            assertTrue(model.state.value.result.hasMore)
            model.onEvent(LibraryUiEvent.More)
            advanceUntilIdle()
        }
        assertEquals(1021, model.state.value.result.works.size)
        assertFalse(model.state.value.result.hasMore)
        val download = first.copy(flags = Status.DOWNLOADED.bit)
        val favorite = second.copy(flags = Status.FAVORITE.bit)
        library.works.value = listOf(download, favorite, second.copy(id = "both", flags = 7))
        model.onEvent(LibraryUiEvent.Choose(Shelf.TO_WATCH))
        advanceUntilIdle()
        assertEquals(listOf(download), model.state.value.result.works)
        assertEquals(3, model.state.value.total)
        model.onEvent(LibraryUiEvent.Choose(Shelf.TO_DOWNLOAD))
        advanceUntilIdle()
        assertEquals(listOf(favorite), model.state.value.result.works)
        val restored = track(LibraryViewModel(saved, library, preferences, messages::add))
        advanceUntilIdle()
        assertEquals(listOf(favorite), restored.state.value.result.works)
        assertEquals(60, restored.state.value.query.limit)
    }

    @Test fun libraryBatchHonorsPageExclusionsAndRetiresOnMissingCollectionOrNewFilter() = runTest(dispatcher) {
        val lists = MutableStateFlow(mapOf("old" to "周末"))
        val repo = object : LibraryRepository by library { override val collections = lists }
        val rows = (1..81).map { first.copy(id = "item$it", number = "ABC-$it", collections = setOf("old")) }
        library.works.value = rows.take(80)
        val model = track(LibraryViewModel(SavedStateHandle(), repo, preferences, messages::add))
        val actions = model.actions
        fun showPage() = with(model.state.value) { actions.showPage(query, result.works) }
        fun observe() = backgroundScope.launch { actions.observeSelection(model.state.value.query) }
        val change = BatchChange.Edit(WorkEdit.Flag(Status.WATCHED, true))
        model.onEvent(LibraryUiEvent.Collection("old"))
        advanceUntilIdle()
        showPage()
        actions.selectAll(model.state.value.result.works)
        val reader = observe()
        runCurrent()
        assertEquals(60, actions.selection.value.count)
        actions.selectMatching()
        model.onEvent(LibraryUiEvent.More)
        runCurrent()
        showPage()
        actions.toggle(model.state.value.result.works[65])
        reader.cancelAndJoin()
        model.onEvent(LibraryUiEvent.Sort(LibrarySort.NUMBER))
        runCurrent()
        showPage()
        observe()
        runCurrent()
        val batch = actions.selection.value.freeze()
        assertEquals(rows.take(80).map(Work::number) - rows[65].number, batch.numbers)
        library.works.value = rows
        runCurrent()
        actions.commit(batch, change)
        runCurrent()
        assertEquals(batch.numbers, library.edits.map { it.first.number })
        library.undo(requireNotNull(messages.single().undo))
        runCurrent()
        assertEquals(rows, library.works.value)

        actions.toggle(rows.first())
        observe()
        runCurrent()
        actions.selectMatching()
        val prior = actions.selection.value.freeze()
        actions.toggle(rows.last())
        actions.commit(prior, change)
        runCurrent()
        assertEquals(batch.numbers.size, library.edits.size)
        // A deleted list may disappear from the names flow before the page and count readers catch up.
        lists.value = mapOf("new" to "周末")
        runCurrent()
        showPage()
        assertTrue(model.state.value.result.works.isEmpty())
        assertFalse(actions.selection.value.active)

        lists.value = mapOf("old" to "周末")
        runCurrent()
        showPage()
        actions.toggle(rows.first())
        observe()
        runCurrent()
        val previous = actions.selection.value.freeze()
        model.onEvent(LibraryUiEvent.Search("ABC-8"))
        actions.commit(previous, change)
        runCurrent()
        assertTrue(model.state.value.result.works.isEmpty())
        assertFalse(actions.selection.value.active)
        assertEquals(batch.numbers.size, library.edits.size)
    }

    @Test fun localSmartViewsTrackEditsUndoAndCollectionIdentityUntilExplicitRepair() = runTest(dispatcher) {
        val file = File.createTempFile("jhs-shelves-", ".preferences_pb").apply { delete(); deleteOnExit() }
        val job = Job()
        val names = MutableStateFlow(mapOf("old" to "周末", "new" to "工作日"))
        val repository = object : LibraryRepository by library { override val collections = names }
        val match = first.copy(flags = 3, collections = setOf("old"))
        val other = second.copy(flags = 3, collections = setOf("new"))
        library.works.value = listOf(match, other)
        try {
            val store = LibraryShelfStore(PreferenceDataStoreFactory.create(scope = CoroutineScope(coroutineContext + job)) { file })
            fun newModel(saved: SavedStateHandle = SavedStateHandle()) =
                track(LibraryViewModel(saved, repository, preferences, messages::add, store))
            val saved = SavedStateHandle()
            val model = newModel(saved)
            advanceUntilIdle()
            model.onEvent(LibraryUiEvent.Choose(Shelf.TO_WATCH))
            model.onEvent(LibraryUiEvent.ToggleStatus(Status.FAVORITE.bit))
            model.onEvent(LibraryUiEvent.Collection("old"))
            model.onEvent(LibraryUiEvent.Search("第"))
            model.onEvent(LibraryUiEvent.Sort(LibrarySort.NUMBER))
            model.onEvent(LibraryUiEvent.More)
            model.onEvent(ShelfEvent.Create)
            model.onEvent(ShelfEvent.Name("周末片单"))
            model.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            val view = requireNotNull(model.state.value.activeView)
            assertEquals(LibraryQuery("第", flags = 3, collection = "old", sort = LibrarySort.NUMBER, excludedFlags = 4), view.query)
            assertEquals(listOf(match), model.state.value.result.works)
            val restored = newModel(saved)
            val reopened = newModel()
            advanceUntilIdle()
            assertEquals(view, restored.state.value.activeView)
            reopened.onEvent(LibraryUiEvent.Choose(view))
            advanceUntilIdle()
            assertEquals(view.query, reopened.state.value.query)
            reopened.actions.apply(listOf(match), WorkEdit.Flag(Status.WATCHED, true))
            advanceUntilIdle()
            assertTrue(reopened.state.value.result.works.isEmpty())
            library.undo(requireNotNull(messages.last().undo))
            advanceUntilIdle()
            assertEquals(listOf(match), reopened.state.value.result.works)
            names.value = mapOf("old" to "明天", "new" to "周末")
            advanceUntilIdle()
            assertEquals(listOf(match), reopened.state.value.result.works)
            names.value = mapOf("new" to "周末")
            advanceUntilIdle()
            assertEquals("old", reopened.state.value.query.collection)
            assertTrue(reopened.state.value.result.works.isEmpty())
            reopened.onEvent(ShelfEvent.Edit(view.id))
            reopened.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            assertNotNull(reopened.state.value.draft)
            reopened.onEvent(ShelfEvent.Filter(LibraryUiEvent.Collection("new")))
            reopened.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            assertEquals(view.id, reopened.state.value.activeView?.id)
            assertEquals(listOf(other), reopened.state.value.result.works)

            reopened.onEvent(ShelfEvent.Manage)
            reopened.onEvent(ShelfEvent.Move(Shelf.TO_DOWNLOAD.id, 1))
            reopened.onEvent(ShelfEvent.Edit(view.id))
            reopened.onEvent(ShelfEvent.Delete)
            reopened.onEvent(ShelfEvent.Back)
            advanceUntilIdle()
            assertEquals(view.id, reopened.state.value.shelves.tabs[1].id)
            reopened.onEvent(ShelfEvent.Manage)
            reopened.onEvent(ShelfEvent.Move(Shelf.TO_DOWNLOAD.id, 1))
            reopened.onEvent(ShelfEvent.Edit(view.id))
            reopened.onEvent(ShelfEvent.Name("新的周末"))
            reopened.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            assertEquals("周末片单", reopened.state.value.activeView?.label)
            reopened.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            assertEquals("新的周末", reopened.state.value.activeView?.label)
            assertEquals(Shelf.TO_DOWNLOAD, reopened.state.value.shelves.tabs[1])
            reopened.onEvent(ShelfEvent.Manage)
            reopened.onEvent(ShelfEvent.Edit(view.id))
            reopened.onEvent(ShelfEvent.Delete)
            reopened.onEvent(ShelfEvent.Save)
            advanceUntilIdle()
            assertNull(reopened.state.value.activeView)
            assertEquals(Shelf.entries.toSet(), reopened.state.value.shelves.tabs.toSet())
            assertEquals(listOf(other), reopened.state.value.result.works)
        } finally { job.cancelAndJoin() }
    }

    @Test fun collectionRouteStaysScopedOnResetAndDoesNotSelectOtherLists() = runTest(dispatcher) {
        val member = first.copy(collections = setOf("abc"))
        library.works.value = listOf(member, second.copy(collections = setOf("xyz")))
        val model = track(LibraryViewModel(SavedStateHandle(mapOf("listId" to "abc")), library, preferences, {}))
        model.onEvent(LibraryUiEvent.Reset)
        advanceUntilIdle()
        assertEquals(listOf(member), model.state.value.result.works)
        model.actions.selectAll(model.state.value.result.works)
        assertEquals(setOf(first.key), model.actions.selection.value.keys)
    }

    @Test fun followFiltersObservationsAndAdvancesTheQueueWithUndo() = runTest(dispatcher) {
        val other = Actor("other", "其他演员", Source.JAVDB, heightCm = 172, cup = "B")
        following.actors.value = listOf(actor, other)
        following.updates.value = listOf(FollowWork(first, actor), FollowWork(second, other))
        val model = track(FollowViewModel(SavedStateHandle(), following, library, preferences, messages::add))
        advanceUntilIdle()
        model.onEvent(FollowUiEvent.Filters(FollowFilters(height = ActorHeight.UNDER_155, cups = setOf("A"))))
        advanceUntilIdle()
        assertEquals(listOf(actor), model.state.value.catalog.actors)
        assertEquals(listOf(first), model.state.value.catalog.pending)
        val filtered = model.state.value.catalog
        model.onEvent(FollowUiEvent.StartScan)
        advanceUntilIdle()
        assertTrue(model.state.value.progress.running)
        assertSame(filtered, model.state.value.catalog)
        model.onEvent(FollowUiEvent.CancelScan)
        advanceUntilIdle()
        assertFalse(model.state.value.progress.running)
        model.onEvent(FollowUiEvent.OpenQueue)
        model.onEvent(FollowUiEvent.Process(FollowAction.SNOOZE_ONE))
        advanceUntilIdle()
        assertEquals(1, model.state.value.queue?.index)
        assertEquals(first to WorkEdit.Snooze(1), library.edits.single())
        assertNotNull(model.state.value.queue?.undoId)
        model.onEvent(FollowUiEvent.UndoQueue)
        advanceUntilIdle()
        assertEquals(0, model.state.value.queue?.index)
        assertEquals("已撤销", model.state.value.queue?.message)
        model.onEvent(FollowUiEvent.Process(FollowAction.SNOOZE_ONE))
        advanceUntilIdle()
        model.onEvent(FollowUiEvent.CloseQueue)
        advanceUntilIdle()
        assertNotNull(messages.single().undo)
    }

    @Test fun libraryKeepsItsQueryAndAppliesBatchSelectionToTheVisibleRows() = runTest(dispatcher) {
        library.works.value = listOf(first, second)
        val saved = SavedStateHandle()
        val model = track(LibraryViewModel(saved, library, preferences, messages::add))
        model.onEvent(LibraryUiEvent.Search(first.title))
        advanceUntilIdle()
        assertEquals(listOf(first), model.state.value.result.works)
        model.actions.selectAll(model.state.value.result.works)
        assertEquals(setOf(first.key), model.actions.selection.value.keys)
        model.actions.edit(model.actions.selection.value.values.toList(), WorkEdit.Flag(Status.DOWNLOADED, true))
        advanceUntilIdle()
        assertEquals(Status.DOWNLOADED.bit, model.state.value.result.works.single().flags)
        model.onEvent(LibraryUiEvent.More)
        advanceUntilIdle()
        assertEquals(120, model.state.value.query.limit)
        val restored = track(LibraryViewModel(saved, library, preferences, {}))
        advanceUntilIdle()
        assertEquals(first.title, restored.state.value.query.text)
        assertEquals(120, restored.state.value.query.limit)
    }

    @Test fun detailValidatesSessionBeforeReloadAndShowsRatingAfterWriteAndUndo() = runTest(dispatcher) {
        var attempts = 0
        catalog.detailAnswer = { seed, refresh ->
            if (attempts++ == 0) throw CatalogAccessRequired("javdb")
            assertTrue(refresh)
            seed.copy(title = "远端详情", related = listOf(second))
        }
        val model = track(DetailViewModel(first, catalog, library, preferences, FakeConnections(), messages::add,
            findMagnets = { _, _ -> emptyList() }, submitMagnet = { _, _, _, _ -> SubmissionResult("已投递") }))
        advanceUntilIdle()
        assertEquals("javdb", model.state.value.issue?.loginSite)
        catalog.invalidateSession("javdb")
        advanceUntilIdle()
        assertEquals("远端详情", model.state.value.work.title)
        assertEquals(listOf(second), model.state.value.work.related)
        assertEquals(3, model.state.value.stillColumns)
        model.onEvent(DetailUiEvent.StillColumns(2))
        advanceUntilIdle()
        assertEquals(2, preferences.values.value.stillColumns)
        assertEquals(2, model.state.value.stillColumns)
        model.onEvent(DetailUiEvent.ToggleFlag(Status.WATCHED))
        advanceUntilIdle()
        assertEquals(Status.WATCHED.bit, model.state.value.work.flags)
        library.undo(requireNotNull(messages.last().undo))
        advanceUntilIdle()
        assertEquals(0, model.state.value.work.flags)
        model.onEvent(DetailUiEvent.Edit(WorkEdit.Rating(5, "备注")))
        advanceUntilIdle()
        assertEquals(5, model.state.value.work.personalRating)
        assertEquals("备注", model.state.value.work.note)
        library.undo(requireNotNull(messages.last().undo))
        advanceUntilIdle()
        assertNull(model.state.value.work.personalRating)
        assertEquals("", model.state.value.work.note)
        assertEquals(listOf(first), library.recent.value)
    }

    @Test fun inlinePagesDeduplicateKeepFilteredBodiesAndIgnoreUnrelatedDownloads() = runTest(dispatcher) {
        val item = first.copy(url = "https://javdb.com/v/one")
        val one = Comment("甲", "第一条", "2026-01-01", "one", 3, 5)
        val two = Comment("乙", "过滤词", "2026-01-02", "two")
        val list = RemoteList("a", "清单", "https://javdb.com/lists/a", 10)
        val reviews = mutableListOf<Int>()
        val requests = mutableListOf<Int>()
        val records = MutableStateFlow(emptyList<DownloadReceipt>())
        catalog.detailAnswer = { _, _ -> item.copy(stills = listOf(Stills("https://javdb.com/1.jpg"))) }
        catalog.reviewsAnswer = { _, page ->
            reviews += page
            if (page == 1) DetailBatch(listOf(one), 2) else DetailBatch(listOf(one.copy(likes = 6), two))
        }
        catalog.listsAnswer = { _, page ->
            requests += page
            if (page == 1) DetailBatch(listOf(list), 2) else DetailBatch(listOf(list, list.copy(id = "b")))
        }
        val delayImage = CompletableDeferred<SheetImage?>()
        library.saveRules(library.rules.value.copy(review = listOf("过滤词")))
        val model = track(DetailViewModel(item, catalog, library, preferences, FakeConnections(), messages::add,
            { _, _ -> emptyList() }, { _, _, _, _ -> SubmissionResult("已投递") }, { _, _, _ -> delayImage.await() }, records))
        model.onEvent(DetailUiEvent.Visible(true))
        advanceUntilIdle()
        assertFalse(model.state.value.feed.sheet.loading)
        model.onEvent(DetailUiEvent.SheetViewport(true))
        advanceUntilIdle()
        assertTrue(model.state.value.feed.sheet.loading)
        assertFalse(model.state.value.loading)
        assertEquals(1, model.state.value.work.stills.size)
        assertEquals(listOf(one), model.state.value.work.comments)
        repeat(2) {
            model.onEvent(DetailUiEvent.NextReviews)
            model.onEvent(DetailUiEvent.NextLists)
        }
        advanceUntilIdle()
        assertEquals(listOf(1, 2), reviews)
        assertEquals(listOf(1, 2), requests)
        assertEquals(listOf("a", "b"), model.state.value.feed.lists.items.map { it.id })
        assertEquals(listOf(two), model.state.value.feed.hidden)
        assertEquals(listOf(one), model.state.value.work.comments)
        library.saveRules(library.rules.value.copy(review = emptyList()))
        delayImage.complete(null)
        val receipt = DownloadReceipt("a", "ABC-123", "one115", null, DownloadState.DOWNLOADING, 5)
        records.value = listOf(receipt, receipt.copy(number = "XYZ-123"))
        advanceUntilIdle()
        assertEquals(listOf(one, two), model.state.value.work.comments)
        assertEquals(listOf(receipt), model.state.value.feed.downloads)
        assertNotNull(model.state.value.feed.sheet.error)
        assertEquals(1, model.state.value.work.stills.size)
        assertNull(model.state.value.feed.reviews.next)
        assertTrue(library.edits.isEmpty())
    }

    @Test fun manualAndDisabledSheetPreferencesAndLateResultsAreRespected() = runTest(dispatcher) {
        val work = first.copy(url = "https://javdb.com/v/one")
        val sources = mutableListOf<SheetSource>()
        val stale = CompletableDeferred<DetailBatch<Comment>>()
        var requests = 0
        catalog.detailAnswer = { _, _ -> work }
        catalog.reviewsAnswer = { _, _ ->
            if (requests++ == 0) withContext(NonCancellable) { stale.await() }
            else DetailBatch(listOf(Comment("甲", "新", "")))
        }
        preferences.update { it.copy(dataSaver = true, disabledSheets = setOf("JAVSTORE")) }
        val model = track(DetailViewModel(work, catalog, library, preferences, FakeConnections(), messages::add,
            { _, _ -> emptyList() }, { _, _, _, _ -> SubmissionResult("") }, { _, source, _ -> sources += source; null }))
        model.onEvent(DetailUiEvent.Visible(true))
        model.onEvent(DetailUiEvent.SheetViewport(true))
        advanceUntilIdle()
        assertTrue(model.state.value.feed.reviews.loading)
        assertTrue(sources.isEmpty())
        model.onEvent(DetailUiEvent.LoadSheet(SheetSource.JAVSTORE, true))
        model.onEvent(DetailUiEvent.LoadSheet(SheetSource.PROJECTJAV, true))
        advanceUntilIdle()
        assertEquals(listOf(SheetSource.PROJECTJAV), sources)
        model.onEvent(DetailUiEvent.Visible(false))
        model.onEvent(DetailUiEvent.Visible(true))
        advanceUntilIdle()
        stale.complete(DetailBatch(listOf(Comment("乙", "旧", ""))))
        advanceUntilIdle()
        assertEquals("新", model.state.value.work.comments.single().text)
        preferences.update { it.copy(disabledSheets = SheetSource.entries.map { it.name }.toSet(), dataSaver = false) }
        advanceUntilIdle()
        assertNull(model.state.value.feed.sheet.selected)
        assertEquals(1, sources.size)
    }

    @Test fun onlyDirectDetailMarksProduceLinkIntentsAndRatingRemainsExplicit() = runTest(dispatcher) {
        val file = File.createTempFile("jhs-link-", ".preferences_pb").apply { delete(); deleteOnExit() }
        val storeJob = Job()
        try {
            val store = PreferenceDataStoreFactory.create(scope = CoroutineScope(coroutineContext + storeJob)) { file }
            val sent = mutableListOf<Int?>()
            val links = JavDbLinkStore(store) { _, _, score, auth ->
                check(auth("id:tester"))
                sent += score
                true
            }
            links.bind("id:tester")
            links.enable("id:tester", Status.WATCHED, true)
            val work = first.copy(url = "https://javdb.com/v/one")
            catalog.detailAnswer = { _, _ -> work }
            val model = track(DetailViewModel(work, catalog, library, preferences, FakeConnections(), messages::add,
                { _, _ -> emptyList() }, { _, _, _, _ -> SubmissionResult("") }, links = links))
            model.onEvent(DetailUiEvent.Visible(true))
            advanceUntilIdle()
            library.works.value = listOf(work.copy(flags = Status.WATCHED.bit, personalRating = 5))
            advanceUntilIdle()
            assertTrue(model.state.value.feed.hints.isEmpty())
            library.works.value = emptyList()
            advanceUntilIdle()
            model.onEvent(DetailUiEvent.ToggleFlag(Status.WATCHED))
            advanceUntilIdle()
            assertEquals(Status.WATCHED.bit, model.state.value.work.flags)
            assertEquals(LinkProblem.RATING, model.state.value.feed.hints.single().problem)
            model.onEvent(DetailUiEvent.Edit(WorkEdit.Rating(2)))
            advanceUntilIdle()
            assertTrue(sent.isEmpty())
            assertEquals(2, model.state.value.work.personalRating)
            assertEquals(Status.WATCHED.bit, model.state.value.work.flags)
            model.onEvent(DetailUiEvent.RetryLink(Status.WATCHED))
            advanceUntilIdle()
            assertEquals(listOf(2), sent)
            assertTrue(model.state.value.feed.hints.isEmpty())
            // Long pressing just one card still opens the batch status sheet.
            model.actions.edit(listOf(model.state.value.work), WorkEdit.Flag(Status.WATCHED, false), bulk = true)
            advanceUntilIdle()
            assertEquals(0, model.state.value.work.flags)
            assertNull(messages.last().link)
            assertTrue(model.state.value.feed.hints.isEmpty())
        } finally {
            storeJob.cancelAndJoin()
            file.delete()
        }
    }

    @Test fun downloadTaskRetryForwardsOnlyTheAttemptTheUserConfirmed() = runTest(dispatcher) {
        val failed = DownloadReceipt("same-key", "ABC-123", "pan123", null, DownloadState.FAILED, 1,
            attemptId = "first", retryable = true)
        val rows = MutableStateFlow(listOf(failed))
        val calls = mutableListOf<Pair<String, String>>()
        val type = CloudRepository::class.java
        val unused = Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, _ ->
            error("Unexpected cloud call: " + method.name)
        } as CloudRepository
        val model = track(CloudTasksViewModel(object : CloudRepository by unused {
            override val downloads = rows
            override suspend fun pending() = emptyList<Nothing>()
            override suspend fun checkRetryAccount(item: DownloadReceipt) = Unit
            override suspend fun retryDownload(key: String, expectedAttemptId: String): SubmissionResult {
                calls += key to expectedAttemptId
                return SubmissionResult("已重试")
            }
        }))
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        val selected = model.state.value.downloads.single()
        val replacement = failed.copy(attemptId = "second")
        for (unsafe in listOf(replacement, failed.copy(attemptId = null), failed.copy(state = DownloadState.PENDING))) {
            rows.value = listOf(unsafe)
            runCurrent()
            model.retry(if (unsafe == replacement) selected else unsafe)
            runCurrent()
            assertTrue(calls.isEmpty())
        }
        rows.value = listOf(replacement)
        runCurrent()
        model.prepareRetry(replacement)
        runCurrent()
        model.retry(replacement)
        model.retry(replacement)
        runCurrent()
        assertEquals(listOf("same-key" to "second"), calls)
    }

    @Test fun actorAppendsPagesAndProjectsFollowChangesWithoutAnotherRequest() = runTest(dispatcher) {
        catalog.actorAnswer = { person, page ->
            if (page == 1) CatalogPage(listOf(first), nextPage = 2, actor = person)
            else CatalogPage(listOf(second), actor = person)
        }
        val model = track(ActorDetailViewModel(actor, catalog, following, library, preferences, messages::add))
        advanceUntilIdle()
        assertEquals(listOf(first), model.state.value.catalog.works)
        model.onEvent(ActorDetailUiEvent.NextPage)
        advanceUntilIdle()
        assertEquals(listOf(first, second), model.state.value.catalog.works)
        model.onEvent(ActorDetailUiEvent.ToggleFollow)
        advanceUntilIdle()
        assertTrue(model.state.value.following)
        assertEquals(listOf(1, 2), catalog.actorPages)
    }

    private fun <T : ViewModel> track(model: T): T = model.also { models += it }

    private class FakeLibrary : LibraryRepository {
        val works = MutableStateFlow(emptyList<Work>())
        val edits = mutableListOf<Pair<Work, WorkEdit>>()
        private val undo = mutableMapOf<String, List<Work>>()
        override val recent = MutableStateFlow(emptyList<Work>())
        override val count = works.map { it.size }
        override val collections = flowOf(emptyMap<String, String>())
        override val operations = flowOf(emptyList<OperationRow>())
        override val rules = MutableStateFlow(RuleDraft(emptyList(), emptyList(), emptyList(), emptyList()))
        override fun observeWorks(query: LibraryQuery, limits: Flow<Int>) = combine(works, limits) { items, limit ->
            items.filter {
                (it.title.contains(query.text) || it.number.orEmpty().contains(query.text)) &&
                    it.flags and query.flags == query.flags && it.flags and query.excludedFlags == 0 &&
                    (query.collection == null || query.collection in it.collections)
            }.take(limit)
        }
        override fun observeOverlay(works: List<Work>, hideBlocked: Boolean) = this.works.map { local ->
            works.map { item ->
                val value = local.firstOrNull { it.key == item.key }
                item.copy(flags = value?.flags ?: 0, personalRating = value?.personalRating, note = value?.note.orEmpty())
            }
        }
        override suspend fun chooseCloud(site: String?): Unit = error("unused")
        override suspend fun recordVisit(work: Work) { recent.value = listOf(work) }
        override suspend fun edit(works: List<Work>, edit: WorkEdit): String {
            val id = edits.size.toString()
            undo[id] = this.works.value
            val changes = works.map { work ->
                edits += work to edit
                val old = this.works.value.firstOrNull { it.key == work.key } ?: work
                when (edit) {
                    is WorkEdit.Rating -> old.copy(personalRating = edit.score, note = edit.note.orEmpty())
                    is WorkEdit.Flag -> old.copy(flags = if (edit.enabled) old.flags or edit.status.bit else old.flags and edit.status.bit.inv())
                    else -> old
                }
            }.associateBy(Work::key)
            this.works.value = (this.works.value.map { changes[it.key] ?: it } + changes.values)
                .distinctBy(Work::key)
            return id
        }
        override suspend fun undo(id: String) { works.value = undo.getValue(id) }
        override suspend fun createCollection(name: String, works: List<Work>): String? = error("unused")
        override suspend fun renameCollection(id: String, name: String): Unit = error("unused")
        override suspend fun deleteCollection(id: String): Unit = error("unused")
        override suspend fun saveRules(rules: RuleDraft) { this.rules.value = rules }
    }

    private class FakeCatalog(private val library: FakeLibrary) : CatalogRepository {
        override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        val queries = mutableListOf<CatalogQuery>()
        val actorPages = mutableListOf<Int>()
        var listAnswer: suspend (CatalogQuery, Boolean) -> CatalogPage = { _, _ -> error("unused") }
        var detailAnswer: (Work, Boolean) -> Work = { _, _ -> error("unused") }
        var actorAnswer: (Actor, Int) -> CatalogPage = { _, _ -> error("unused") }
        override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
            queries += query
            gate?.await()
            return listAnswer(query, advanced)
        }
        var savedList: (CatalogQuery) -> CatalogPage? = { null }
        var savedDetail: Work? = null
        var gate: CompletableDeferred<Unit>? = null
        override suspend fun cachedList(query: CatalogQuery, advanced: Boolean) = savedList(query)
        override suspend fun cachedDetail(seed: Work) = savedDetail
        override suspend fun detail(seed: Work, refresh: Boolean): Work {
            gate?.await()
            return detailAnswer(seed, refresh)
        }
        override suspend fun actor(actor: Actor, page: Int, recent: Boolean): CatalogPage {
            actorPages += page
            return actorAnswer(actor, page)
        }
        var reviewsAnswer: suspend (Work, Int) -> DetailBatch<Comment> = { _, _ -> DetailBatch(emptyList()) }
        var listsAnswer: suspend (Work, Int) -> DetailBatch<RemoteList> = { _, _ -> DetailBatch(emptyList()) }
        override suspend fun reviews(work: Work, page: Int) = reviewsAnswer(work, page)
        override suspend fun relatedLists(work: Work, page: Int) = listsAnswer(work, page)
        override suspend fun listWorks(id: String, page: Int) = listAnswer(CatalogQuery(page = page), false)
        var beforeProjection: suspend () -> Unit = {}
        override fun observeCards(works: List<Work>, hideBlocked: Boolean) =
            library.observeOverlay(works, hideBlocked).onStart { beforeProjection() }
        override fun external(work: Work): HttpUrl? = null
        override suspend fun preview(work: Work): String? = null
        override fun invalidateSession(site: String) {
            sessionVersions.value = sessionVersions.value + (site to ((sessionVersions.value[site] ?: 0) + 1))
        }
    }

    private class FakePreferences : PreferencesRepository {
        override val values = MutableStateFlow(Preferences())
        override val searches = MutableStateFlow(emptyList<String>())
        override suspend fun update(transform: (Preferences) -> Preferences) { values.value = transform(values.value) }
        override suspend fun rememberSearch(query: String) { searches.value = listOf(query) + searches.value }
        override suspend fun forgetSearch(query: String) { searches.value = searches.value - query }
        override suspend fun clearSearches() { searches.value = emptyList() }
    }

    private class FakeFollow : FollowRepository {
        override val actors = MutableStateFlow(emptyList<Actor>())
        override val updates = MutableStateFlow(emptyList<FollowWork>())
        override val scanProgress = MutableStateFlow(ScanProgress())
        override suspend fun follow(actor: Actor, enabled: Boolean) {
            actors.value = if (enabled) actors.value + actor else actors.value - actor
        }
        override fun scan(actor: Actor?) { scanProgress.value = ScanProgress(running = true) }
        override fun cancelScan() { scanProgress.value = ScanProgress() }
    }

    private class FakeConnections : ConnectionSettings {
        override val translationVersion = MutableStateFlow(0)
        override suspend fun serverConfig(kind: String): Pair<String, String>? = null
        override suspend fun saveServer(kind: String, url: String, key: String): Unit = error("unused")
        override suspend fun translationProfiles() = emptyList<TranslationProfile>()
        override suspend fun saveTranslation(profiles: List<TranslationProfile>): Unit = error("unused")
        override suspend fun translate(title: String, version: Int, retry: Boolean): String = error("unused")
    }
}
