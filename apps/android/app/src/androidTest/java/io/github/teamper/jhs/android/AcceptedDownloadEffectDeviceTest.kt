package io.github.teamper.jhs.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.cloud.CloudOperations
import io.github.teamper.jhs.cloud.Verification
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AcceptedDownloadEffectDeviceTest {
    @Test fun newSubmissionCanFinishWhileVerificationIsReadingAnOlderSnapshot() = runBlocking {
        val reading = CountDownLatch(1)
        val release = CountDownLatch(1)
        val posts = AtomicInteger()
        val hash = "a".repeat(40)
        val http = JhsHttp(OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            check(request.header("Referer") == "https://115.com/")
            val json = when (request.url.queryParameter("ac")) {
                "space" -> """{"sign":"fixture","time":42}"""
                "add_task_url" -> """{"state":true,"task_id":${posts.incrementAndGet()}}"""
                "task_lists" -> {
                    reading.countDown()
                    check(release.await(15, TimeUnit.SECONDS))
                    """{"state":true,"page_count":1,"tasks":[{"task_id":1,"info_hash":"$hash","status":2}]}"""
                }
                else -> {
                    check(request.url.encodedPath == "/offine/downpath")
                    """{"state":true,"data":[{"user_id":"12","file_id":"88"}]}"""
                }
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(json.toResponseBody()).build()
        }.build())
        assumeTrue(http.sessionSupported)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "submit-" + UUID.randomUUID() + ".sqlite"
        val receipts = ReceiptDatabase.open(context, name)
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val state = StateService(store)
            val cloud = CloudOperations(http, JhsDeviceStore(context), receipts.receipts(), store,
                autoMark = { false }, markDownloaded = { state.edit(listOf(it), WorkEdit.Flag(Status.DOWNLOADED, true)) })
            val first = Work("a", Source.JAVDB, "ABC-123", "第一项")
            val magnet = Magnet("magnet:?xt=urn:btih:$hash", "样本")
            val item = requireNotNull(cloud.submit("one115", first, magnet).receipt)
            assertEquals(DownloadState.SUBMITTED, item.state)
            assertEquals(Status.DOWNLOADED.bit, store.remoteCandidates("ABC-123").single().flags)
            state.edit(listOf(first), WorkEdit.Flag(Status.DOWNLOADED, false))
            assertEquals(item, cloud.submit("one115", first, magnet).receipt)
            val verify = async(Dispatchers.IO) { cloud.verifyDownload(item) }
            try {
                assertTrue(reading.await(10, TimeUnit.SECONDS))
                val second = withTimeout(10_000) {
                    cloud.submit("one115", Work("b", Source.JAVDB, "ABC-124", "第二项"),
                        magnet.copy(uri = magnet.uri.replace(hash, "b".repeat(40))))
                }
                assertEquals(DownloadState.SUBMITTED, second.receipt?.state)
            } finally { release.countDown() }
            assertEquals(Verification.STALE, verify.await())
            assertEquals(Verification.VERIFIED, cloud.verifyDownload(item))
            assertEquals(0, store.remoteCandidates("ABC-123").single().flags and Status.DOWNLOADED.bit)
            assertEquals(2, posts.get())
        } finally {
            database.close()
            receipts.close()
            context.deleteDatabase(name)
        }
    }

    @Test fun acceptedReceiptRecoversOnceEvenIfAcknowledgementWasLostBeforeManualUnmark() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "accepted-" + UUID.randomUUID() + ".sqlite"
        val receipts = ReceiptDatabase.open(context, name)
        val database = LibraryDatabase.inMemory(context)
        try {
            val store = LibraryStore(database)
            val state = StateService(store)
            val work = Work("sample", Source.JAVDB, "ABC-123", "样本")
            val receipt = ReceiptRow("key", buildJsonObject {
                put("attemptId", "attempt")
                put("acceptedDownloadEffect", "attempt")
                put("state", "submitted")
                put("providerId", "one115")
                put("accountBinding", "account")
                put("work", work.portableFields())
                put("carNum", work.number)
                put("resource", "magnet:?xt=urn:btih:" + "a".repeat(40))
                put("submissionOutcome", "confirmed")
            }.toString())
            var calls = 0
            fun operations() = CloudOperations(JhsHttp(), JhsDeviceStore(context), receipts.receipts(), store,
                autoMark = { false }, markDownloaded = {
                    calls++
                    state.edit(listOf(it), WorkEdit.Flag(Status.DOWNLOADED, true))
                })
            receipts.receipts().put(receipt)
            operations().recoverAcceptedEffects()
            assertEquals(Status.DOWNLOADED.bit, store.remoteCandidates("ABC-123").single().flags)
            state.edit(listOf(work), WorkEdit.Flag(Status.DOWNLOADED, false))
            // Replay the receipt as it stood between the library commit and the receipt acknowledgement.
            receipts.receipts().put(receipt)
            operations().recoverAcceptedEffects()
            assertEquals(1, calls)
            assertEquals(0, store.remoteCandidates("ABC-123").single().flags and Status.DOWNLOADED.bit)
            assertFalse(requireNotNull(receipts.receipts().get("key")).contains("acceptedDownloadEffect"))
        } finally {
            database.close()
            receipts.close()
            context.deleteDatabase(name)
        }
    }
}
