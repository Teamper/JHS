package io.github.teamper.jhs.detail

import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.DownloadPlan
import io.github.teamper.jhs.cloud.SubmissionResult
import io.github.teamper.jhs.cloud.downloadPlan
import io.github.teamper.jhs.model.DownloadState
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.CatalogPage
import io.github.teamper.jhs.model.CatalogQuery
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.model.Magnet
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.MediaRepository
import java.lang.reflect.Proxy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ResourceMagnetTest {
    private val work = Work("sample", Source.JAVDB, "ABC-123", "样本")
    private val item = Magnet("magnet:?xt=urn:btih:" + "1".repeat(40), "ABC-123 1080p")
    private val dispatcher = StandardTestDispatcher()
    private val calls = mutableListOf<String>()
    private val submissions = mutableListOf<Triple<String, Work, Magnet>>()
    private val records = MutableStateFlow(emptyList<DownloadReceipt>())
    private var receipt: DownloadReceipt? = null
    private val versions = MutableStateFlow(emptyMap<String, Int>())
    private val policy = MutableStateFlow(OfflinePolicy())
    private val actor = Actor("person", "甲", Source.JAVDB)
    private var submit: suspend () -> String = { "已投递" }
    private var load: suspend () -> Work = { work }
    private var overlay: (Work) -> Work = { it }
    private var lookup: suspend (String) -> List<Magnet> = { listOf(item) }
    private lateinit var model: ResourceViewModel
    private lateinit var catalog: CatalogRepository

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        catalog = object : CatalogRepository by unused<CatalogRepository>() {
            override val sessionVersions = versions
            override suspend fun cachedDetail(seed: Work): Work? = null
            override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
                assertTrue(query.actorSearch)
                assertEquals(actor.name, query.text)
                return CatalogPage(actors = listOf(actor))
            }
            override suspend fun actor(actor: Actor, page: Int, recent: Boolean) = CatalogPage(actor = actor)
            override suspend fun detail(seed: Work, refresh: Boolean) = load()
            override fun observeCards(works: List<Work>, hideBlocked: Boolean) = flowOf(works.map(overlay))
        }
        val media = object : MediaRepository by unused<MediaRepository>() {
            override suspend fun magnets(source: String, number: String): List<Magnet> {
                calls += source
                return lookup(source)
            }
        }
        val cloud = object : CloudRepository by unused<CloudRepository>() {
            override val downloads = records
            override suspend fun submit(site: String, work: Work, magnet: Magnet, confirmation: DownloadPlan?): SubmissionResult {
                submissions += Triple(site, work, magnet)
                return SubmissionResult(submit(), receipt)
            }
        }
        model = ResourceViewModel(catalog, unused(), media, cloud, unused(), OkHttpClient(), policy)
    }

    @After fun tearDown() {
        model.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    @Test fun quickPanelSearchDoesNotWaitForNativeDetailOrSubmitUntilTheUserChooses() = runTest(dispatcher) {
        val native = CompletableDeferred<Work>()
        load = { native.await() }
        model.open(ResourceRequest(work, DetailAction.MAGNETS, fetchDetail = true))
        runCurrent()
        assertTrue(calls.isEmpty())
        model.onEvent(ResourceEvent.FindMagnets())
        runCurrent()
        assertEquals(externalMagnetSources, calls)
        assertEquals(listOf(item), model.state.value!!.magnets)
        native.completeExceptionally(CatalogAccessRequired("javdb"))
        runCurrent()
        assertEquals("javdb", model.state.value!!.nativeIssue?.loginSite)
        assertEquals(listOf(item), model.state.value!!.magnets)
        val detail = work.copy(magnets = listOf(item.copy(title = "站内版本", subtitle = true)))
        load = { detail }
        model.onEvent(ResourceEvent.Refresh)
        runCurrent()
        val ready = model.state.value!!
        assertNull(ready.nativeIssue)
        assertEquals(externalMagnetSources.toSet(), ready.magnetSearch.results.keys)
        val selected = ready.magnets.single()
        assertTrue(selected.subtitle)
        assertEquals("站内版本", selected.title)
        model.onEvent(ResourceEvent.Submit("one115", item))
        runCurrent()
        assertTrue(submissions.isEmpty())
        repeat(2) { model.onEvent(ResourceEvent.Submit("pan123", selected)) }
        runCurrent()
        assertEquals(listOf(Triple("pan123", detail, selected)), submissions)
        assertEquals("已投递", model.state.value!!.message)
    }

    @Test fun changingTheCatalogSessionCannotInterruptAnAlreadyConfirmedCloudSubmission() = runTest(dispatcher) {
        val reply = CompletableDeferred<String>()
        submit = { reply.await() }
        model.open(ResourceRequest(work.copy(magnets = listOf(item)), DetailAction.MAGNETS))
        runCurrent()
        val choice = ResourceEvent.Submit("one115", item)
        model.onEvent(choice)
        runCurrent()
        versions.value = mapOf("javdb" to 1)
        runCurrent()
        assertTrue(model.state.value!!.busy)
        model.onEvent(choice)
        reply.complete("已接收")
        runCurrent()
        assertEquals(1, submissions.size)
        assertEquals("已接收", model.state.value!!.message)
    }

    @Test fun resourcePanelTracksEveryDriveAndRejectsExpiredOrUnconfirmedConflicts() = runTest(dispatcher) {
        val existing = DownloadReceipt("first", "ZZZ-321", "one115", "1".repeat(40),
            DownloadState.PENDING, 1, attemptId = "old")
        records.value = listOf(existing)
        model.open(ResourceRequest(work.copy(magnets = listOf(item)), DetailAction.MAGNETS))
        runCurrent()
        val state = requireNotNull(model.state.value)
        assertEquals(listOf(existing), state.downloads.receiptsFor(item))
        assertFalse(state.canConfirm(ResourceEvent.Submit("one115", item)))
        val otherDrive = ResourceEvent.Submit("pan123", item)
        assertFalse(state.canConfirm(otherDrive))
        model.onEvent(otherDrive)
        val choice = otherDrive.copy(confirmation = state.downloads.downloadPlan(work.number, "pan123", item.uri))
        assertTrue(state.canConfirm(choice))
        val next = existing.copy(attemptId = "new")
        records.value = listOf(next)
        runCurrent()
        model.onEvent(choice)
        runCurrent()
        assertTrue(submissions.isEmpty())
        val reply = CompletableDeferred<String>()
        submit = { reply.await() }
        receipt = next.copy(key = "second", number = "ABC-123", site = "pan123", attemptId = "confirmed")
        val confirmed = choice.copy(confirmation = records.value.downloadPlan(work.number, "pan123", item.uri))
        repeat(2) { model.onEvent(confirmed) }
        runCurrent()
        records.value = listOf(next, requireNotNull(receipt))
        runCurrent()
        reply.complete("待核实")
        runCurrent()
        assertEquals(1, submissions.size)
        assertEquals(records.value, model.state.value!!.downloads)
        assertEquals(receipt, model.state.value!!.result)
        assertFalse(model.state.value!!.canConfirm(confirmed))
        model.close()
        records.value = emptyList()
        runCurrent()
        assertNull(model.state.value)
    }

    @Test fun aRetiredSubmissionCannotPublishIntoAReopenedPanelForTheSameWork() = runTest(dispatcher) {
        val done = CompletableDeferred<Unit>()
        submit = { withContext(NonCancellable) { done.await() }; "旧响应" }
        val request = ResourceRequest(work.copy(magnets = listOf(item)), DetailAction.MAGNETS)
        model.open(request)
        runCurrent()
        model.onEvent(ResourceEvent.Submit("one115", item))
        runCurrent()
        model.close()
        model.open(request.copy())
        done.complete(Unit)
        runCurrent()
        assertNull(model.state.value!!.message)
        assertNull(model.state.value!!.result)
        assertEquals(1, submissions.size)
    }

    @Test fun pausingAConfirmationRetiresTheConsumerButKeepsTheDurableReceiptVisible() = runTest(dispatcher) {
        val done = CompletableDeferred<Unit>()
        submit = { withContext(NonCancellable) { done.await() }; "旧响应" }
        model.open(ResourceRequest(work.copy(magnets = listOf(item)), DetailAction.MAGNETS))
        runCurrent()
        val choice = ResourceEvent.Submit("one115", item)
        model.onEvent(choice)
        runCurrent()
        model.onEvent(ResourceEvent.CancelMagnets)
        records.value = listOf(DownloadReceipt("stored", "ABC-123", "one115", "1".repeat(40),
            DownloadState.PENDING, 1, attemptId = "draft"))
        done.complete(Unit)
        runCurrent()
        assertFalse(model.state.value!!.busy)
        assertNotEquals("旧响应", model.state.value!!.message)
        assertFalse(model.state.value!!.canConfirm(choice))
        assertEquals(1, submissions.size)
    }

    @Test fun aCancelledCloudSessionLeavesThePanelUsableWithoutReplayingTheSubmission() = runTest(dispatcher) {
        submit = { throw CancellationException("private account") }
        model.open(ResourceRequest(work.copy(magnets = listOf(item)), DetailAction.MAGNETS))
        runCurrent()
        model.onEvent(ResourceEvent.Submit("one115", item))
        runCurrent()
        val state = model.state.value!!
        assertFalse(state.busy)
        assertTrue(state.message.orEmpty().contains("核对"))
        assertEquals(1, submissions.size)
    }

    @Test fun closingAndReopeningRejectsBothLateNativeAndExternalResponses() = runTest(dispatcher) {
        val finish = CompletableDeferred<Unit>()
        load = { withContext(NonCancellable) { finish.await() }; work.copy(magnets = listOf(item)) }
        lookup = { withContext(NonCancellable) { finish.await() }; listOf(item) }
        model.open(ResourceRequest(work, DetailAction.CLOUD, fetchDetail = true))
        model.onEvent(ResourceEvent.FindMagnets())
        runCurrent()
        assertTrue(model.state.value!!.magnetSearch.searching)
        model.close()
        assertNull(model.state.value)
        val next = ResourceRequest(work.copy(id = "other", number = "ABC-999"), DetailAction.CLOUD)
        model.open(next)
        finish.complete(Unit)
        advanceUntilIdle()
        assertEquals(ResourceUiState(next), model.state.value)
        assertTrue(submissions.isEmpty())
    }

    @Test fun aChangedNumberInvalidatesEarlyResultsAndTheirSubmission() = runTest(dispatcher) {
        val native = CompletableDeferred<Work>()
        load = { native.await() }
        model.open(ResourceRequest(work, DetailAction.CLOUD, fetchDetail = true))
        model.onEvent(ResourceEvent.FindMagnets("Sukebei"))
        runCurrent()
        assertEquals(listOf(item), model.state.value!!.magnets)
        native.complete(work.copy(number = "ABC-124"))
        runCurrent()
        assertTrue(model.state.value!!.magnets.isEmpty())
        model.onEvent(ResourceEvent.Submit("one115", item))
        runCurrent()
        assertTrue(submissions.isEmpty())
    }

    private fun detailModel(follow: FollowRepository? = null, find: suspend (String, String) -> List<Magnet> = { _, _ -> emptyList() }): DetailViewModel {
        val library = object : LibraryRepository by unused<LibraryRepository>() {
            override val javDbLinks: JavDbLinkStore? = null
            override val sheetPolicy = flowOf(SheetPolicy(manual = true))
            override val defaultCloud = flowOf("one115")
            override val rules = flowOf(RuleDraft(emptyList(), emptyList(), emptyList(), emptyList()))
            override suspend fun recordVisit(work: Work) = Unit
        }
        val preferences = object : PreferencesRepository by unused<PreferencesRepository>() {
            override val values = flowOf(Preferences())
        }
        val connections = object : ConnectionSettings by unused<ConnectionSettings>() {
            override val translationVersion = MutableStateFlow(0)
        }
        return DetailViewModel(work, catalog, library, preferences, connections, {}, find, { site, target, chosen, _ ->
            submissions += Triple(site, target, chosen)
            SubmissionResult("已投递")
        }, downloads = records, follow = follow)
    }

    @Test fun quickSheetTracksCloudChangesWhileLoadingDetail() = runTest(dispatcher) {
        val native = CompletableDeferred<Work>()
        load = { native.await() }
        model.open(ResourceRequest(work, DetailAction.MAGNETS, fetchDetail = true))
        runCurrent()
        policy.value = OfflinePolicy("pan123", true)
        runCurrent()
        native.complete(work.copy(magnets = listOf(item)))
        runCurrent()
        assertEquals(policy.value, model.state.value!!.offline)
        assertTrue(model.state.value!!.downloadsReady)
        policy.value = OfflinePolicy("one115")
        runCurrent()
        assertEquals(policy.value, model.state.value!!.offline)
    }

    @Test fun actorLookupAndBothFollowSurfacesUseTheSameLiveKeys() = runTest(dispatcher) {
        val actors = MutableStateFlow(emptyList<Actor>())
        val follow = object : FollowRepository by unused<FollowRepository>() {
            override val actors = actors
            override val actorLinks = flowOf(ActorLinks())
            override suspend fun follow(actor: Actor, enabled: Boolean) {
                actors.value = if (enabled) listOf(actor) else emptyList()
            }
        }
        val library = object : LibraryRepository by unused<LibraryRepository>() {
            override val javDbLinks: JavDbLinkStore? = null
        }
        val prefs = object : PreferencesRepository by unused<PreferencesRepository>() {
            override val values = flowOf(Preferences())
        }
        load = { work.copy(cast = listOf(actor)) }
        val detail = detailModel(follow)
        val profile = ActorDetailViewModel(actor, catalog, follow, library, prefs, {})
        try {
            runCurrent()
            detail.onEvent(DetailUiEvent.ResolveActor(actor.name))
            runCurrent()
            assertEquals(listOf(actor), detail.state.value.actorLookup?.actors)
            detail.onEvent(DetailUiEvent.ResolveActor(null))
            detail.onEvent(DetailUiEvent.ToggleActor(actor.copy(id = "unknown")))
            runCurrent()
            assertFalse(profile.state.value.following)
            detail.onEvent(DetailUiEvent.ToggleActor(actor))
            runCurrent()
            assertNull(detail.state.value.actorLookup)
            assertTrue(profile.state.value.following)
            assertEquals(setOf(actor.key), detail.state.value.followed)
            profile.onEvent(ActorDetailUiEvent.ToggleFollow)
            runCurrent()
            assertEquals(emptySet<String>(), detail.state.value.followed)
            assertFalse(profile.state.value.following)
        } finally {
            profile.viewModelScope.cancel()
            detail.viewModelScope.cancel()
        }
    }

    @Test fun inlineDetailAcceptsOnlyTheLibraryAliasOfTheLoadedWork() = runTest(dispatcher) {
        val source = work.copy(number = "FC2-PPV-1234567", magnets = listOf(item))
        load = { source }
        for (number in listOf("FC2-12345678", "FC2-1234567")) {
            overlay = { it.copy(number = number) }
            val detail = detailModel()
            try {
                detail.onEvent(DetailUiEvent.Visible(true))
                runCurrent()
                detail.onEvent(DetailUiEvent.SubmitMagnet("one115", item))
                runCurrent()
            } finally { detail.viewModelScope.cancel() }
        }
        assertEquals(listOf("FC2-1234567"), submissions.map { it.second.number })
    }

    @Test fun changingTheChosenAccountInvalidatesBothOpenConfirmationsBeforeCollectorsRun() = runTest(dispatcher) {
        val source = work.copy(magnets = listOf(item))
        load = { source }
        records.value = listOf(DownloadReceipt("old", "ABC-123", "one115", "1".repeat(40), DownloadState.PENDING, 1))
        val choice = records.value.downloadPlan(work.number, "pan123", item.uri)
        val detail = detailModel()
        try {
            detail.onEvent(DetailUiEvent.Visible(true))
            model.open(ResourceRequest(source, DetailAction.MAGNETS))
            runCurrent()
            versions.value = mapOf("pan123" to 1)
            model.onEvent(ResourceEvent.Submit("pan123", item, choice))
            detail.onEvent(DetailUiEvent.SubmitMagnet("pan123", item, choice))
            runCurrent()
            assertTrue(submissions.isEmpty())
            assertFalse(model.state.value!!.canConfirm(ResourceEvent.Submit("pan123", item, choice)))
            assertEquals(1, detail.state.value.feed.sessions["pan123"])
            // Refreshing the other cloud or the catalog must not invalidate this new explicit decision.
            versions.value = mapOf("pan123" to 1, "one115" to 2, "javdb" to 3)
            runCurrent()
            model.onEvent(ResourceEvent.Submit("pan123", item, choice, session = 1))
            detail.onEvent(DetailUiEvent.SubmitMagnet("pan123", item, choice, session = 1))
            runCurrent()
            assertEquals(listOf("pan123", "pan123"), submissions.map { it.first })
        } finally { detail.viewModelScope.cancel() }
    }

    @Test fun inlineDetailRetiresLateResultsOnPauseAndRequiresAnExplicitChoiceAfterRetry() = runTest(dispatcher) {
        val finish = CompletableDeferred<Unit>()
        val detail = detailModel { source, _ ->
            calls += source
            if (calls.size <= 4) withContext(NonCancellable) { finish.await() }
            listOf(item)
        }
        try {
            detail.onEvent(DetailUiEvent.Visible(true))
            runCurrent()
            detail.onEvent(DetailUiEvent.FindMagnets())
            runCurrent()
            assertTrue(detail.state.value.magnets.busy)
            detail.onEvent(DetailUiEvent.Visible(false))
            finish.complete(Unit)
            runCurrent()
            assertTrue(detail.state.value.magnets.search.results.isEmpty())
            assertFalse(detail.state.value.magnets.busy)
            detail.onEvent(DetailUiEvent.Visible(true))
            runCurrent()
            assertEquals(4, calls.size)
            detail.onEvent(DetailUiEvent.RetryMagnets)
            runCurrent()
            assertEquals(4, detail.state.value.magnets.search.results.size)
            assertTrue(submissions.isEmpty())
            detail.onEvent(DetailUiEvent.SubmitMagnet("one115", item))
            runCurrent()
            assertEquals(listOf(Triple("one115", work, item)), submissions)
        } finally {
            finish.complete(Unit)
            detail.viewModelScope.cancel()
        }
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> throw AssertionError("Unexpected call: $method")
    } as T
}
