package io.github.teamper.jhs.discover

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.model.*
import java.lang.reflect.Proxy
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.*
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DiscoveryChannelsTest {
    private val dispatcher = StandardTestDispatcher()
    private val saved = SavedStateHandle()
    private val actor = Actor("artist", "甲", Source.JAVDB)
    private val first = Work("1", Source.JAVDB, "ABC-101", "一", releaseDate = "2025-01-01")
    private val local = MutableStateFlow(emptyMap<String, Int>())
    private val requests = mutableListOf<CatalogQuery>()
    private var load: suspend (CatalogQuery) -> CatalogPage = { query ->
        val page = query.page
        if (query.ranking == "actors") CatalogPage(actors = listOf(actor.copy(id = "actor$page")), nextPage = page + 1)
        else CatalogPage(listOf(first.copy(id = "$page", number = "ABC-10$page", source = query.source)), nextPage = page + 1)
    }
    private val catalog = object : CatalogRepository by unused<CatalogRepository>() {
        override val sessionVersions = MutableStateFlow(emptyMap<String, Int>())
        override suspend fun cachedList(query: CatalogQuery, advanced: Boolean): CatalogPage? = null
        override suspend fun list(query: CatalogQuery, advanced: Boolean): CatalogPage {
            kotlinx.coroutines.delay(1)
            requests += query
            return load(query)
        }
        override fun observeCards(works: List<Work>, hideBlocked: Boolean) = local.map { flags ->
            works.map { it.copy(flags = flags[it.number] ?: it.flags) }
                .filterNot { hideBlocked && it.flags and Status.BLOCKED.bit != 0 }
        }
    }
    private val library = object : LibraryRepository by unused<LibraryRepository>() {
        override val javDbLinks: JavDbLinkStore? = null
    }
    private val follow = object : FollowRepository by unused<FollowRepository>() {
        override val scanProgress = MutableStateFlow(ScanProgress())
        override val updates = MutableStateFlow(listOf(FollowWork(first, actor)))
    }
    private val preferences = object : PreferencesRepository by unused<PreferencesRepository>() {
        override val values = flowOf(Preferences(autoPage = false))
    }
    private val reads = object : FollowReadStore {
        override val read = MutableStateFlow(setOf("ABC-101"))
        override suspend fun markRead(numbers: Set<String>) { read.value += numbers }
    }
    private lateinit var model: DiscoverViewModel
    private val page get() = model.state.value
    private fun create() = DiscoverViewModel(saved, catalog, library, follow, preferences, { error(it.message) }, reads)

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        model = create()
    }

    @After fun tearDown() {
        model.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    private fun TestScope.send(vararg events: DiscoverUiEvent) {
        events.forEach(model::onEvent)
        advanceUntilIdle()
    }

    @Test fun switchingOfflineRestoresThreePagesQueriesAndActorRankWithCurrentLocalRules() = runTest(dispatcher) {
        send(DiscoverUiEvent.CategoryChanged("anime"), DiscoverUiEvent.TagToggled(Facet("c1", "42", "题材")),
            DiscoverUiEvent.SortChanged(DiscoverySort.VOTES))
        repeat(2) { send(DiscoverUiEvent.NextPage) }
        assertEquals(listOf(1, 2, 3), requests.map { it.page })
        val latest = page.options
        send(DiscoverUiEvent.ChangeChannel(Channel.POPULAR), DiscoverUiEvent.RankingChanged("actors"),
            DiscoverUiEvent.PeriodChanged("monthly"))
        send(DiscoverUiEvent.NextPage)
        assertEquals(2, page.feed.actors.size)
        val popular = page.options
        send(DiscoverUiEvent.ChangeChannel(Channel.FC2), DiscoverUiEvent.SortChanged(DiscoverySort.DATE),
            DiscoverUiEvent.FilterChanged(CatalogFilter.HIDE_WATCHED))
        val fc2 = page.options
        assertEquals(Source.FC2, page.works.single().source)
        val calls = requests.toList()
        val online = load
        load = { error("切回已加载的频道不应发起目录请求") }
        local.value = mapOf("ABC-102" to Status.WATCHED.bit, "ABC-103" to Status.BLOCKED.bit)
        send(DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        assertEquals(latest.copy(filters = fc2.filters), page.options)
        assertEquals("动画 · 题材 · 按评价人数排序 · 筛选 隐藏已看", page.options.summary())
        assertEquals(listOf("1"), page.works.map(Work::id))
        assertEquals(4, page.feed.nextPage)
        assertTrue(page.feed.restored)
        send(DiscoverUiEvent.ChangeChannel(Channel.POPULAR))
        assertEquals(popular.copy(filters = fc2.filters), page.options)
        assertEquals(listOf("actor1", "actor2"), page.feed.actors.map(Actor::id))
        assertEquals(3, page.feed.nextPage)
        send(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        assertEquals(fc2, page.options)
        assertEquals(calls, requests)
        load = online
        send(DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        send(DiscoverUiEvent.NextPage)
        assertEquals(latest.query.copy(page = 4), requests.last())
        send(DiscoverUiEvent.Refresh)
        assertEquals(listOf("1"), page.works.map(Work::id))
        assertEquals(2, page.feed.nextPage)
        model.viewModelScope.cancel()
        model = create()
        advanceUntilIdle()
        send(DiscoverUiEvent.ChangeChannel(Channel.POPULAR))
        assertEquals(popular.copy(filters = fc2.filters), page.options)
        assertEquals(1, page.feed.actors.size)
    }

    @Test fun thirdPagePositionsSurviveAnOfflineRoundTripAcrossEveryChannelAfterLocalChanges() = runTest(dispatcher) {
        fun row(channel: Channel, index: Int) = first.copy(id = "$channel-$index", number = "ABC-${100 + index}")
        load = { query ->
            val channel = DiscoverOptions(query).channel
            CatalogPage((1..16).map { row(channel, (query.page - 1) * 16 + it) }, nextPage = query.page + 1)
        }
        follow.updates.value = (1..48).map { FollowWork(row(Channel.FOLLOWED, it), actor) }
        val anchors = mutableMapOf<Channel, CatalogPosition>()
        for (channel in Channel.entries) {
            send(DiscoverUiEvent.ChangeChannel(channel, anchors[page.options.channel]?.keys?.first()))
            if (channel != Channel.FOLLOWED) repeat(2) { send(DiscoverUiEvent.NextPage) }
            anchors[channel] = CatalogPosition(listOf(page.works[35].key), 10 + channel.ordinal)
        }
        assertEquals(List(3) { listOf(1, 2, 3) }.flatten(), requests.map { it.page })
        load = { error("切换频道时不应请求任何页面") }
        local.value = mapOf("ABC-104" to Status.BLOCKED.bit, "ABC-120" to Status.WATCHED.bit)
        send(DiscoverUiEvent.FilterChanged(CatalogFilter.HIDE_WATCHED))
        for ((channel, anchor) in anchors) {
            send(DiscoverUiEvent.ChangeChannel(channel, anchors.getValue(page.options.channel).keys.first()))
            assertEquals(channel, page.options.channel)
            assertEquals(33 to 10 + channel.ordinal, anchor.resolve(page.works, page.feed.actors, previous = false))
            if (channel != Channel.FOLLOWED) {
                assertTrue(page.feed.restored)
                assertEquals(4, page.feed.nextPage)
            }
        }
        assertEquals(9, requests.size)
    }

    @Test fun canceledLatePageCannotReachEitherChannelAndChangingSessionExpiresAllWindows() = runTest(dispatcher) {
        advanceUntilIdle()
        val late = CompletableDeferred<CatalogPage>()
        val original = load
        load = { if (it.page == 2) withContext(NonCancellable) { late.await() } else original(it) }
        send(DiscoverUiEvent.NextPage)
        send(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        late.complete(CatalogPage(listOf(first.copy(id = "expired"))))
        advanceUntilIdle()
        assertEquals(Source.FC2, page.works.single().source)
        send(DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        assertEquals(listOf("1"), page.works.map(Work::id))
        assertEquals(2, page.feed.nextPage)
        assertEquals(3, requests.size)
        model.visible(false)
        catalog.sessionVersions.value = mapOf("javdb" to 1)
        advanceUntilIdle()
        assertTrue(page.works.isEmpty())
        assertEquals(3, requests.size)
        model.visible(true)
        advanceUntilIdle()
        assertEquals(4, requests.size)
        send(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        assertEquals(5, requests.size)
        assertEquals(1, requests.last().page)
    }

    @Test fun activeChannelAndSearchKeepEveryPageUntilTheChannelIsParked() = runTest(dispatcher) {
        val pager = CatalogPager(backgroundScope, catalog, windowSize = 2)
        val search = CatalogPager(backgroundScope, catalog)
        repeat(4) { index ->
            if (index == 0) {
                pager.reset(CatalogQuery())
                search.reset(CatalogQuery(text = "查询"))
            } else {
                pager.next()
                search.next()
            }
            advanceTimeBy(200)
            runCurrent()
        }
        assertEquals(listOf("1", "2", "3", "4"), pager.feed.value.works.map(Work::id))
        assertEquals(5, pager.feed.value.nextPage)
        assertEquals(4, search.feed.value.works.size)
        val before = requests.toList()
        pager.park(pager.feed.value.works[2].key)
        assertTrue(pager.feed.value.works.isEmpty())
        pager.visible(true)
        runCurrent()
        assertEquals(listOf("2", "3"), pager.feed.value.works.map(Work::id))
        assertEquals(1, pager.feed.value.previousPage)
        assertEquals(4, pager.feed.value.nextPage)
        assertEquals(before, requests)
        catalog.sessionVersions.value = mapOf("javdb" to 1)
        runCurrent()
        assertTrue(pager.feed.value.works.isEmpty())
        assertNull(pager.feed.value.previousPage)
        advanceTimeBy(200)
        runCurrent()
        assertEquals(listOf("1"), pager.feed.value.works.map(Work::id))
        assertEquals(4, search.feed.value.works.size)
    }

    @Test fun deepFilteredChannelParksAroundTheVisibleKeyAndCanFillBothCutPages() = runTest(dispatcher) {
        load = { query ->
            val start = (query.page - 1) * 200
            CatalogPage((start + 1..start + 200).map { id ->
                first.copy(id = "$id", number = "ABC-$id", subtitle = id == 1 || id == 351 || id == 770)
            }, nextPage = query.page + 1)
        }
        send(DiscoverUiEvent.FilterChanged(CatalogFilter.SUBTITLED))
        repeat(3) { send(DiscoverUiEvent.NextPage) }
        assertEquals(800, page.feed.works.size)
        assertEquals(listOf("1", "351", "770"), page.works.map(Work::id))
        val anchor = CatalogPosition(listOf(page.works[1].key), 53)
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED, anchor.keys.first()))
        val online = load
        load = { error("断网") }
        local.value = mapOf("ABC-101" to Status.WATCHED.bit, "ABC-102" to Status.BLOCKED.bit)
        send(DiscoverUiEvent.ClearLocalFilters, DiscoverUiEvent.FilterChanged(CatalogFilter.HIDE_WATCHED),
            DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        assertEquals(listOf(1, 2, 3, 4), requests.map { it.page })
        assertTrue(page.feed.restored)
        assertEquals(1, page.feed.previousPage)
        assertEquals(4, page.feed.nextPage)
        assertEquals(598, page.works.size)
        assertEquals(299 to 53, anchor.resolve(page.works, page.feed.actors, previous = true))
        local.value = emptyMap()
        advanceUntilIdle()
        assertEquals((51..650).map(Int::toString), page.works.map(Work::id))
        send(DiscoverUiEvent.PreviousPage)
        assertNotNull(page.feed.issue)
        assertTrue(page.feed.prepending)
        assertEquals(600, page.works.size)
        load = online
        send(DiscoverUiEvent.Retry)
        assertNull(page.feed.previousPage)
        assertEquals((1..650).map(Int::toString), page.works.map(Work::id))
        assertEquals(350 to 53, anchor.resolve(page.works, page.feed.actors, previous = false))
        send(DiscoverUiEvent.NextPage)
        assertEquals((1..800).map(Int::toString), page.works.map(Work::id))
        assertEquals(5, page.feed.nextPage)
        assertEquals(listOf(1, 2, 3, 4, 1, 1, 4), requests.map { it.page })
    }

    @Test fun leavingDuringAPrependRejectsTheLatePageAndKeepsBothCursorsOffline() = runTest(dispatcher) {
        val source = CatalogPage((1..601).map { first.copy(id = "$it") }, nextPage = 2)
        load = { source }
        advanceUntilIdle()
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED, page.works.last().key))
        send(DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        val late = CompletableDeferred<CatalogPage>()
        load = { withContext(NonCancellable) { late.await() } }
        send(DiscoverUiEvent.PreviousPage)
        assertTrue(page.feed.prepending)
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED))
        late.complete(CatalogPage(listOf(first.copy(id = "expired"))))
        advanceUntilIdle()
        send(DiscoverUiEvent.ChangeChannel(Channel.LATEST))
        assertEquals(source.works.drop(1), page.works)
        assertEquals(1, page.feed.previousPage)
        assertEquals(2, page.feed.nextPage)
        assertFalse(page.feed.prepending)
        assertEquals(listOf(1, 1), requests.map { it.page })
        load = { source }
        send(DiscoverUiEvent.PreviousPage)
        assertEquals(source.works, page.works)
        assertNull(page.feed.previousPage)
        assertEquals(2, page.feed.nextPage)
    }

    @Test fun aSingleOversizedActorPageCanRecoverBothEdgesAtOnce() {
        val window = CatalogWindow(3)
        val actors = (1..7).map { actor.copy(id = "$it") }
        val source = CatalogPage(actors = actors, nextPage = 2)
        window.add(1, source)
        val position = CatalogPosition(listOf(actors[3].gridKey), 87)
        val parked = window.park(position.keys.first())
        assertEquals(actors.subList(2, 5), parked.actors)
        assertEquals(2 to 87, position.resolve(emptyList(), parked.actors, previous = true))
        assertEquals(1, window.previousPage)
        assertEquals(1, parked.nextPage)
        assertEquals(source, window.add(1, source))
        assertNull(window.previousPage)
    }

    @Test fun watchedStatusAndReadHistoryAreIndependentWhenTheFirstVisibleReleaseDisappears() = runTest(dispatcher) {
        val fresh = first.copy(id = "fresh", number = "ABC-202")
        val later = first.copy(id = "later", number = "ABC-203")
        follow.updates.value += listOf(FollowWork(fresh, actor), FollowWork(later, actor))
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED), DiscoverUiEvent.ToggleUnread)
        val position = CatalogPosition(page.works.map(Work::key), 42)
        local.value = mapOf("ABC-203" to Status.WATCHED.bit)
        advanceUntilIdle()
        assertEquals(setOf("ABC-202", "ABC-203"), page.unread)
        send(DiscoverUiEvent.MarkRead(setOf("ABC-202")))
        assertEquals("later", page.works.single().id)
        assertEquals(0 to 42, position.resolve(page.works, emptyList(), previous = false))
        assertEquals(Status.WATCHED.bit, page.works.single().flags)
        send(DiscoverUiEvent.ToggleUnread)
        assertEquals(0, page.works.single { it.id == "fresh" }.flags)
        local.value = emptyMap()
        advanceUntilIdle()
        assertEquals(setOf("ABC-203"), page.unread)
        assertEquals(setOf("ABC-101", "ABC-202"), reads.read.value)
    }

    @Test fun unreadTracksBackfillsCoStarsAndTheDisplayedSnapshotAcrossScansAndRecreation() = runTest(dispatcher) {
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED))
        assertTrue(page.unread.isEmpty())
        val fresh = first.copy(id = "2", number = "FC2-1234567", releaseDate = "2018-01-01", flags = Status.FAVORITE.bit)
        val hidden = first.copy(id = "3", number = "ABC-103", flags = Status.WATCHED.bit)
        val deferred = first.copy(id = "4", number = "ABC-104")
        val initial = follow.updates.value + listOf(FollowWork(fresh, actor),
            FollowWork(fresh.copy(id = "alias", number = "FC2-PPV-1234567"), actor.copy(id = "other")),
            FollowWork(hidden, actor), FollowWork(deferred, actor, FollowDisposition.SNOOZED),
            FollowWork(first.copy(id = "5", number = "ABC-105"), actor, FollowDisposition.IGNORED))
        follow.updates.value = initial
        send(DiscoverUiEvent.ToggleUnread)
        assertEquals(setOf("FC2-PPV-1234567", "ABC-103"), page.unread)
        assertEquals(2, page.works.size)
        send(DiscoverUiEvent.FilterChanged(CatalogFilter.HIDE_WATCHED))
        val displayed = page.unread
        assertEquals(setOf("FC2-PPV-1234567"), displayed)
        assertEquals(Status.FAVORITE.bit, page.works.single().flags)
        val concurrent = first.copy(id = "6", number = "ABC-106")
        follow.updates.value = initial + FollowWork(concurrent, actor)
        advanceUntilIdle()
        send(DiscoverUiEvent.MarkRead(displayed))
        assertEquals(listOf("6"), page.works.map(Work::id))
        send(DiscoverUiEvent.MarkRead(setOf("ABC-106")), DiscoverUiEvent.ClearLocalFilters)
        assertEquals(setOf("ABC-103"), page.unread)
        send(DiscoverUiEvent.ChangeChannel(Channel.FC2))
        follow.updates.value = initial.reversed()
        send(DiscoverUiEvent.ChangeChannel(Channel.FOLLOWED))
        assertTrue(page.options.onlyUnread)
        assertEquals(listOf("3"), page.works.map(Work::id))
        model.viewModelScope.cancel()
        model = create()
        advanceUntilIdle()
        assertEquals(setOf("ABC-103"), page.unread)
        send(DiscoverUiEvent.ToggleUnread)
        assertEquals(3, page.works.size)
        assertEquals(setOf("ABC-101", "FC2-PPV-1234567", "ABC-106"), reads.read.value)
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> error("Unexpected call $method")
    } as T
}
