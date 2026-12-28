package io.github.teamper.jhs.android

import android.content.Context
import android.content.ContextWrapper
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.data.AutoSyncResult
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.data.DefaultSyncRepository
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.diagnostics.DavStep
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WebDavDeviceTest {
    @Test fun syncReadsOnlyPortableDomainsAndPreservesOrderAcrossWorkBatches() = runBlocking {
        val database = LibraryDatabase.inMemory(InstrumentationRegistry.getInstrumentation().targetContext)
        try {
            val store = LibraryStore(database)
            val works = JsonArray((1..1001).map { buildJsonObject { put("carNum", "ABC-${100000 + it}") } })
            store.apply(mapOf("car_list" to works, "data_version" to JsonPrimitive(4)))
            // A full-table JSON parser would fail immediately on any of these excluded rows.
            database.library().putDomains(listOf("snapshots", "jhs_native_webdav_sync_v1", "jhs_webdav_sync_state_v1")
                .map { DomainRow(it, "{") })
            val selected = store.atomic { syncData() }
            assertEquals(setOf("car_list", "data_version"), selected.keys)
            assertEquals(works, selected["car_list"])
        } finally { database.close() }
    }

    @Test fun automaticSyncRecoversAfterCancellationAndDetectsNewLocalChanges() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val preferenceName = "jhs-test-dav-${UUID.randomUUID()}"
        val preferencesFile = context.cacheDir.resolve("$preferenceName.preferences_pb")
        val storeJob = SupervisorJob()
        val preferences = PreferenceDataStoreFactory.create(scope = CoroutineScope(storeJob + Dispatchers.IO)) { preferencesFile }
        val encryptedContext = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = baseContext.getSharedPreferences(preferenceName, mode)
        }
        preferences.edit { it[booleanPreferencesKey("autoDav")] = true }
        val database = LibraryDatabase.inMemory(context)
        try {
            HttpsFixture().use { fixture ->
                val firstRequest = CountDownLatch(1)
                val holdFirst = AtomicBoolean(true)
                val failNext = AtomicBoolean(false)
                val remote = DavFixture()
                fixture.server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (holdFirst.getAndSet(false)) {
                            firstRequest.countDown()
                            return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                        }
                        if (failNext.getAndSet(false)) return MockResponse().setResponseCode(503)
                        return remote.dispatch(request)
                    }
                }
                val profile = WebDavProfile.from(fixture.server.url("/").toString(), "", "")
                val library = LibraryStore(database)
                val backup = PortableBackupService(library)
                val diagnostics = DiagnosticsLogger()
                val service = WebDavSyncService(library, backup, JhsHttp(fixture.client, diagnostics), context.cacheDir.resolve(preferenceName))
                val repository = DefaultSyncRepository(context, library, JhsDeviceStore(encryptedContext),
                    backup, service, preferences, diagnostics)
                library.store("setting", buildJsonObject { put("webDavUrl", profile.url.toString()) })

                val first = launch { repository.runAutomatic(pendingOnly = true) }
                assertTrue(withContext(Dispatchers.IO) { firstRequest.await(8, TimeUnit.SECONDS) })
                assertEquals(DavPhase.RUNNING, repository.status.first().phase)
                first.cancelAndJoin()
                assertEquals(0L, repository.status.first().at)
                assertEquals(0, remote.puts)

                assertEquals(AutoSyncResult.SUCCESS, withTimeout(12_000) { repository.runAutomatic(pendingOnly = true) })
                val completed = repository.status.first()
                assertEquals(DavPhase.SUCCEEDED, completed.phase)
                assertTrue(diagnostics.entries.value.isEmpty()) // Directory creation and first upload both probed 404.
                assertTrue(completed.result.startsWith("同步完成"))
                assertFalse(service.hasPendingChanges(profile))

                val sample = Work("dav-auto", Source.JAVDB, "ABC-144", "自动同步样本")
                StateService(library).edit(listOf(sample), WorkEdit.Flag(Status.FAVORITE, true))
                assertTrue(repository.hasPendingAutomaticChanges())
                remote.rejectNextRead.set(true)
                assertEquals(AutoSyncResult.FAILED, withTimeout(12_000) { repository.runAutomatic(pendingOnly = true) })
                val rejected = repository.status.first()
                assertEquals(DavPhase.FAILED, rejected.phase)
                assertTrue(rejected.matches(profile))
                assertFalse(rejected.matches(profile.copy(username = "other")))
                assertEquals("WebDAV 回读上传快照失败（HTTP 302）。下载地址不受支持。", rejected.result)
                assertEquals(302, diagnostics.entries.value.single().httpStatus)
                assertTrue(diagnostics.report().endsWith("回读上传快照（GET） · 原站 · 已跳转 0 次 · HTTP 302 · 下载地址不受支持。"))
                assertFalse(diagnostics.report().contains("fixture-signature"))
                assertFalse(diagnostics.report().contains("untrusted.example"))
                assertTrue(service.hasPendingChanges(profile))
                val uploads = remote.puts
                diagnostics.clear()

                assertEquals(AutoSyncResult.SUCCESS, withTimeout(12_000) { repository.runAutomatic(pendingOnly = true) })
                assertEquals(uploads, remote.puts)
                val next = repository.status.first()
                assertTrue(next.at > completed.at)
                assertTrue(next.result.startsWith("同步完成"))
                assertFalse(service.hasPendingChanges(profile))

                val selected = repository.history(profile).first()
                failNext.set(true)
                assertTrue(runCatching { repository.test(profile) }.exceptionOrNull() is WebDavHttpException)
                failNext.set(true)
                assertTrue(runCatching { repository.history(profile) }.exceptionOrNull() is WebDavHttpException)
                remote.rejectNextRead.set(true)
                assertTrue(runCatching { repository.previewRestore(profile, selected, false) }.exceptionOrNull() is WebDavHttpException)
                val preview = repository.previewRestore(profile, selected, false)
                remote.rejectNextRead.set(true)
                assertTrue(runCatching { repository.confirm(preview) }.exceptionOrNull() is WebDavHttpException)
                assertEquals(listOf(DavStep.TEST, DavStep.LIST, DavStep.READ, DavStep.READ),
                    diagnostics.entries.value.map { it.dav?.step })
                assertTrue(diagnostics.report().contains("下载快照（GET） · 原站 · 已跳转 0 次 · HTTP 302 · 下载地址不受支持。"))
                assertFalse(diagnostics.report().contains("fixture-signature"))
                assertEquals(next, repository.status.first())
                diagnostics.clear()

                val stale = repository.previewRestore(profile, selected, includeLayout = false)
                repository.save(profile)
                assertTrue(runCatching { repository.confirm(stale) }.exceptionOrNull() is RestoreChangedException)
                assertTrue(backup.snapshots().isEmpty())

                failNext.set(true)
                assertEquals(AutoSyncResult.RETRY, withTimeout(12_000) { repository.runAutomatic(pendingOnly = false) })
                assertEquals(DavPhase.FAILED, repository.status.first().phase)
                val failure = diagnostics.entries.value.single()
                assertEquals(DiagnosticEvent.WEBDAV_FAILURE, failure.event)
                assertEquals(503, failure.httpStatus)
            }
        } finally {
            storeJob.cancelAndJoin()
            preferencesFile.delete()
            database.close()
            context.deleteSharedPreferences(preferenceName)
        }
    }

    @Test fun secondReplicaReceivesEditsTombstonesAndHistoricalRestore() = runBlocking {
        val key = HeldCertificate.Builder().addSubjectAlternativeName("localhost").commonName("JHS fixture").build()
        val serverTls = HandshakeCertificates.Builder().heldCertificate(key).build()
        val trust = HandshakeCertificates.Builder().addTrustedCertificate(key.certificate).build()
        val transport = JhsHttp(OkHttpClient.Builder().sslSocketFactory(trust.sslSocketFactory(), trust.trustManager).build())
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val first = LibraryDatabase.inMemory(context)
        val second = LibraryDatabase.inMemory(context)
        try {
            val a = LibraryStore(first)
            val b = LibraryStore(second)
            val firstSync = WebDavSyncService(a, PortableBackupService(a), transport, context.cacheDir.resolve("test-dav-a"))
            val secondSync = WebDavSyncService(b, PortableBackupService(b), transport, context.cacheDir.resolve("test-dav-b"))
            val http = DavFixture()
            MockWebServer().use { server ->
                server.useHttps(serverTls.sslSocketFactory(), false)
                server.dispatcher = http
                server.start()
                val profile = WebDavProfile.from(server.url("/").toString(), "", "")
                val work = Work("demo", Source.JAVDB, "ABC-140", "Local fixture")
                assertTrue(firstSync.hasPendingChanges(profile))
                StateService(a).edit(listOf(work), WorkEdit.Flag(Status.FAVORITE, true))
                assertEquals(0, firstSync.sync(profile))
                assertFalse(firstSync.hasPendingChanges(profile))
                val source = firstSync.history(profile).single()
                assertEquals(1, secondSync.sync(profile))
                assertEquals("ABC-140", b.query(LibraryQuery(flags = 1)).single().number)

                StateService(a).edit(listOf(work), WorkEdit.Remove)
                assertTrue(firstSync.hasPendingChanges(profile))
                firstSync.sync(profile)
                secondSync.sync(profile)
                assertTrue(b.query(LibraryQuery()).isEmpty())
                val stale = secondSync.previewRestore(profile, source, includeLayout = false)
                assertEquals(1, stale.counts.getValue("car_list").added)
                assertTrue(b.query(LibraryQuery()).isEmpty())
                http.corruptNextRead.set(true)
                assertTrue(runCatching { stale.confirm() }.exceptionOrNull() is RestoreChangedException)
                assertTrue(b.query(LibraryQuery()).isEmpty())
                assertNull(b.domain("snapshots"))
                secondSync.previewRestore(profile, source, includeLayout = false).confirm()
                assertEquals("ABC-140", b.query(LibraryQuery(flags = 1)).single().number)
                assertTrue(http.puts >= 3)
            }
        } finally { first.close(); second.close() }
    }

    private class DavFixture : Dispatcher() {
        private var exists = false
        val corruptNextRead = AtomicBoolean()
        val rejectNextRead = AtomicBoolean()
        private val files = linkedMapOf<String, String>()
        var puts = 0
            private set

        @Synchronized override fun dispatch(request: RecordedRequest): MockResponse {
            val url = request.requestUrl ?: return reply(400)
            val path = url.encodedPath
            val name = url.pathSegments.last()
            return when (request.method) {
                "MKCOL" -> { exists = true; reply(201) }
                "PROPFIND" -> {
                    if (!exists) return reply(404)
                    val items = if (request.getHeader("Depth") == "1") files.keys.joinToString("") { file ->
                        "<d:response><d:href>$path$file</d:href><d:propstat><d:prop><d:resourcetype/></d:prop>" +
                            "<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
                    } else ""
                    reply(207, """<d:multistatus xmlns:d="DAV:">$items</d:multistatus>""")
                }
                "GET" -> files[name]?.let {
                    if (rejectNextRead.getAndSet(false)) reply(302)
                        .setHeader("Location", "https://untrusted.example/object?sig=fixture-signature")
                    else reply(200, if (corruptNextRead.getAndSet(false)) "changed" else it)
                } ?: reply(404)
                "PUT" -> {
                    if (request.getHeader("If-None-Match") != "*") return reply(400)
                    if (name in files) return reply(412)
                    files[name] = request.body.readUtf8()
                    puts++
                    reply(201)
                }
                else -> reply(405)
            }
        }

        private fun reply(status: Int, body: String = "") = MockResponse().setResponseCode(status).setBody(body)
    }
}
