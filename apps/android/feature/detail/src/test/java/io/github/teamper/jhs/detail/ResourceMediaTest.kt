package io.github.teamper.jhs.detail

import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.CatalogRepository
import io.github.teamper.jhs.data.MediaLibraryBadges
import io.github.teamper.jhs.model.*
import java.lang.reflect.Proxy
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ResourceMediaTest {
    private val dispatcher = StandardTestDispatcher()
    private val version = MutableStateFlow(0)
    private val sessions = MutableStateFlow(emptyMap<String, Int>())
    private val request = ResourceRequest(Work("sample", Source.JAVDB, "ABC-123", "样本"), DetailAction.MEDIA)
    private val video = MediaHit("ABC-123", "https://media.invalid/proxy/web/index.html#!/item?id=video")
    private val second = MediaHit("ABC-123 高清", "https://media.invalid/proxy/web/#/details?id=second")
    private val calls = mutableListOf<Boolean>()
    private var lookup: suspend (Boolean) -> List<MediaHit> = { if (it) emptyList() else listOf(video) }
    private lateinit var model: ResourceViewModel
    private val owner = CoroutineScope(dispatcher + SupervisorJob())

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        val catalog = object : CatalogRepository by unused<CatalogRepository>() {
            override val sessionVersions = sessions
        }
        val library = MediaLibraryBadges(owner, version, { "https://media.invalid/proxy/" to "fixture-key" },
            { _, _, number, jellyfin ->
                assertEquals("ABC-123", number)
                calls += jellyfin
                lookup(jellyfin)
            })
        model = ResourceViewModel(catalog, library, unused(), unused(), unused(), OkHttpClient())
    }

    @After fun tearDown() {
        model.viewModelScope.cancel()
        owner.cancel()
        Dispatchers.resetMain()
    }

    @Test fun singleMatchCanOnlyBeConsumedOnceWithoutChangingLocalStatus() = runTest(dispatcher) {
        repeat(2) { model.open(request) }
        runCurrent()
        assertEquals(listOf(false, true), calls)
        val state = requireNotNull(model.state.value)
        val direct = requireNotNull(state.directMediaItem())
        assertEquals(0, state.work.flags)
        assertEquals(video.url, model.takeMediaUrl(state, direct))
        assertNull(model.takeMediaUrl(state, direct))
        assertNull(model.state.value)
    }

    @Test fun choicesAreBoundToTheExactQueryAndConfigurationEvenBeforeCollectorsResume() = runTest(dispatcher) {
        lookup = { if (it) listOf(second) else listOf(video) }
        model.open(request)
        runCurrent()
        val first = requireNotNull(model.state.value)
        assertNull(first.directMediaItem())
        assertEquals(2, first.hits.size)
        model.onEvent(ResourceEvent.Refresh)
        assertNull(model.takeMediaUrl(first, first.hits.first()))
        runCurrent()
        val refreshed = requireNotNull(model.state.value)
        assertNull(model.takeMediaUrl(refreshed, first.hits.last()))
        version.value++
        assertNull(model.takeMediaUrl(refreshed, refreshed.hits.last()))
        runCurrent()
        assertNull(model.state.value)
        model.open(request)
        runCurrent()
        val next = requireNotNull(model.state.value)
        assertEquals(second.url, model.takeMediaUrl(next, next.hits.last()))
    }

    @Test fun partialResultsNeedAnExplicitChoiceAndNoPrivateFailureReachesThePanel() = runTest(dispatcher) {
        lookup = { if (it) throw IllegalStateException("fixture-key") else listOf(video) }
        model.open(request)
        runCurrent()
        val state = requireNotNull(model.state.value)
        assertNull(state.directMediaItem())
        assertFalse(state.toString().contains("fixture-key"))
        assertFalse(state.toString().contains("media.invalid"))
        assertEquals(video.url, model.takeMediaUrl(state, state.hits.single()))
    }

    @Test fun closeAndConfigurationChangesRejectNonCooperativeResponsesAndNeverReplay() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        lookup = { jellyfin ->
            if (jellyfin) emptyList()
            else { withContext(NonCancellable) { gate.await() }; listOf(video) }
        }
        model.open(request)
        runCurrent()
        sessions.value = mapOf("javdb" to 1)
        runCurrent()
        assertEquals(2, calls.size)
        model.close()
        model.open(request.copy())
        runCurrent()
        version.value++
        runCurrent()
        assertNull(model.state.value)
        gate.complete(Unit)
        runCurrent()
        assertNull(model.state.value)
        // Both slots were occupied by the two delayed Emby calls. The queued Jellyfin lookup never starts.
        assertEquals(listOf(false, true, false), calls)
    }

    private inline fun <reified T> unused(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) {
        _, method, _ -> throw AssertionError("Unexpected call: $method")
    } as T
}
