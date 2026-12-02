package io.github.teamper.jhs.android

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.database.OperationRow
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.*
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.follow.*
import io.github.teamper.jhs.library.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.TranslationProfile
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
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

    @Test fun discoveryLoadsPaginatesRetriesAndFiltersObservedState() = runTest(dispatcher) {
        var attempts = 0
        catalog.listAnswer = { query, _ ->
            if (query.page == 1) CatalogPage(listOf(first), nextPage = 2)
            else if (attempts++ == 0) throw IOException()
            else CatalogPage(listOf(second))
        }
        val model = track(DiscoverViewModel(SavedStateHandle(), catalog, library, preferences, messages::add))
        runCurrent()
        assertTrue(model.state.value.feed.loading)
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

    @Test fun searchStoresHistoryAndRecoversAfterTheCorrectSessionChanges() = runTest(dispatcher) {
        var attempts = 0
        catalog.listAnswer = { query, advanced ->
            assertFalse(advanced)
            assertTrue(query.actorSearch)
            assertEquals(actor.name, query.text)
            if (attempts++ == 0) throw CatalogAccessRequired("javdb")
            CatalogPage(actors = listOf(actor))
        }
        val model = track(SearchViewModel(Source.JAVDB, SavedStateHandle(), catalog, library, preferences, messages::add))
        model.onEvent(SearchUiEvent.Mode(SearchMode.ACTOR))
        model.onEvent(SearchUiEvent.Input(actor.name))
        model.onEvent(SearchUiEvent.Submit)
        advanceUntilIdle()
        assertEquals("javdb", model.state.value.feed.issue?.loginSite)
        assertEquals(listOf(actor.name), model.state.value.history)
        catalog.invalidateSession("pan123")
        advanceUntilIdle()
        assertEquals(1, attempts)
        catalog.invalidateSession("javdb")
        advanceUntilIdle()
        assertEquals(listOf(actor), model.state.value.feed.actors)
        assertNull(model.state.value.feed.issue)
        assertEquals(2, attempts)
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
            findMagnets = { _, _ -> emptyList() }, submitMagnet = { _, _, _ -> "已投递" }))
        advanceUntilIdle()
        assertEquals("javdb", model.state.value.issue?.loginSite)
        catalog.invalidateSession("javdb")
        advanceUntilIdle()
        assertEquals("远端详情", model.state.value.work.title)
        assertEquals(listOf(second), model.state.value.work.related)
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
        override fun observeWorks(query: LibraryQuery) = works.map { items ->
            items.filter { it.title.contains(query.text) && it.flags and query.flags == query.flags }.take(query.limit)
        }
        override fun observeOverlay(works: List<Work>, hideBlocked: Boolean) = this.works.map { local ->
            works.map { item ->
                val value = local.firstOrNull { it.key == item.key }
                item.copy(flags = value?.flags ?: 0, personalRating = value?.personalRating, note = value?.note.orEmpty())
            }
        }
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
        override suspend fun createCollection(name: String): Unit = error("unused")
        override suspend fun saveRules(rules: RuleDraft) { this.rules.value = rules }
    }

    private class FakeCatalog(private val library: FakeLibrary) : CatalogRepository {
        override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        val queries = mutableListOf<CatalogQuery>()
        val actorPages = mutableListOf<Int>()
        var listAnswer: (CatalogQuery, Boolean) -> CatalogPage = { _, _ -> error("unused") }
        var detailAnswer: (Work, Boolean) -> Work = { _, _ -> error("unused") }
        var actorAnswer: (Actor, Int) -> CatalogPage = { _, _ -> error("unused") }
        override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
            queries += query
            return listAnswer(query, advanced)
        }
        override suspend fun detail(seed: Work, refresh: Boolean) = detailAnswer(seed, refresh)
        override suspend fun actor(actor: Actor, page: Int, recent: Boolean): CatalogPage {
            actorPages += page
            return actorAnswer(actor, page)
        }
        override fun observeCards(works: List<Work>, hideBlocked: Boolean) = library.observeOverlay(works, hideBlocked)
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
