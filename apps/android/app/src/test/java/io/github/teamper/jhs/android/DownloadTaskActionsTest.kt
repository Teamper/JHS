package io.github.teamper.jhs.android

import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.*
import io.github.teamper.jhs.mine.CloudTasksViewModel
import io.github.teamper.jhs.model.DownloadState
import java.lang.reflect.Proxy
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DownloadTaskActionsTest {
    private val dispatcher = StandardTestDispatcher()
    private val failed = DownloadReceipt("same-key", "ABC-123", "pan123", "a".repeat(40),
        DownloadState.FAILED, 100, "selected", retryable = true)
    private val next = failed.copy(attemptId = "replacement", state = DownloadState.PENDING, retryable = false)
    private val rows = MutableStateFlow(listOf(failed))
    private val type = CloudRepository::class.java
    private val unused = Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, _ ->
        throw AssertionError("Unexpected call: " + method.name)
    } as CloudRepository
    private var accountCheck: suspend () -> Unit = {}
    private val retried = mutableListOf<String>()
    private val verified = mutableListOf<DownloadReceipt>()
    private val uploaded = mutableListOf<String>()
    private val sessions = MutableStateFlow(emptyMap<String, Int>())
    private val cloud = object : CloudRepository by unused {
        override val downloads = rows
        override suspend fun pending() = emptyList<Nothing>()
        override suspend fun checkRetryAccount(item: DownloadReceipt) = accountCheck()
        override suspend fun submitEd2k(number: String, uri: String, confirmation: DownloadPlan?): SubmissionResult {
            uploaded += number
            return SubmissionResult("已提交", next.copy(site = "one115", resourceType = "ed2k"))
        }
        override suspend fun retryDownload(key: String, expectedAttemptId: String): SubmissionResult {
            retried += expectedAttemptId
            rows.value = listOf(next)
            return SubmissionResult("已提交", next)
        }
        override suspend fun verifyDownload(item: DownloadReceipt): Verification {
            verified += item
            return Verification.AMBIGUOUS
        }
    }
    private lateinit var model: CloudTasksViewModel

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        model = CloudTasksViewModel(cloud, failed.target, sessions)
    }

    @After fun tearDown() {
        model.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    private fun TestScope.start() {
        backgroundScope.launch { model.state.collect {} }
        runCurrent()
        assertEquals(failed, model.state.value.focused)
    }

    @Test fun onlyAnAccountCheckedFailureWithUserConfirmationCanRetryAndItsResultPinsTheNewAttempt() = runTest(dispatcher) {
        start()
        model.retry(failed)
        runCurrent()
        assertTrue(retried.isEmpty())
        model.prepareRetry(failed)
        runCurrent()
        assertEquals(failed, model.state.value.retry)
        repeat(2) { model.retry(failed) }
        runCurrent()
        assertEquals(listOf("selected"), retried)
        assertEquals(next, model.state.value.focused)
        model.prepareRetry(next)
        runCurrent()
        assertNull(model.state.value.retry)
        model.verify(next)
        runCurrent()
        assertEquals(listOf(next), verified)
        assertEquals(Verification.AMBIGUOUS.message, model.status.value.message)
    }

    @Test fun wrongAccountsAndUntrustedFailuresCannotReachConfirmation() = runTest(dispatcher) {
        start()
        for (message in listOf("请切换到该回执对应的云盘账号。", "private payload")) {
            accountCheck = { error(message) }
            model.prepareRetry(failed)
            runCurrent()
            assertNull(model.state.value.retry)
            assertFalse(model.status.value.message.orEmpty().contains("private"))
            if (message.startsWith("请切换")) assertEquals(message, model.status.value.message)
        }
        assertTrue(retried.isEmpty())
    }

    @Test fun ed2kRejectsAnOldLoginAndRequiresAUserChoiceForTheCurrentConflict() = runTest(dispatcher) {
        start()
        model.show(null)
        runCurrent()
        val link = "ed2k://|file|clip.mkv|100|" + "d".repeat(32) + "|/"
        val plan = requireNotNull(rows.value.downloadPlan(failed.number, "one115", link))
        sessions.value = mapOf("one115" to 1)
        model.submitEd2k(failed.number, link, plan)
        runCurrent()
        assertTrue(model.status.value.message.orEmpty().contains("账号已切换"))
        model.submitEd2k(failed.number, link, null, 1)
        runCurrent()
        assertTrue(uploaded.isEmpty())
        repeat(2) { model.submitEd2k(failed.number, link, plan, 1) }
        runCurrent()
        assertEquals(listOf(failed.number), uploaded)
    }

    @Test fun aReplacedTargetAndALateAccountCheckCannotActOnTheReplacement() = runTest(dispatcher) {
        start()
        val pause = CompletableDeferred<Unit>()
        accountCheck = { withContext(NonCancellable) { pause.await() } }
        model.prepareRetry(failed)
        runCurrent()
        model.pause()
        rows.value = listOf(next)
        pause.complete(Unit)
        runCurrent()
        assertNull(model.state.value.retry)
        assertNull(model.state.value.focused)
        assertNull(model.status.value.message)
        model.verify(next)
        runCurrent()
        assertTrue(verified.isEmpty())
        assertEquals(Verification.STALE.message, model.status.value.message)
    }
}
