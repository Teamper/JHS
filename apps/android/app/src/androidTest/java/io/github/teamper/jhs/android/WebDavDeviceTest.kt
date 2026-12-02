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
                val service = WebDavSyncService(library, backup, JhsHttp(fixture.client))
                val diagnostics = DiagnosticsLogger()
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
                assertTrue(completed.result.startsWith("同步完成"))
                assertFalse(service.hasPendingChanges(profile))

                val sample = Work("dav-auto", Source.JAVDB, "ABC-144", "自动同步样本")
                StateService(library).edit(listOf(sample), WorkEdit.Flag(Status.FAVORITE, true))
                assertTrue(repository.hasPendingAutomaticChanges())
                assertEquals(AutoSyncResult.SUCCESS, withTimeout(12_000) { repository.runAutomatic(pendingOnly = true) })
                val next = repository.status.first()
                assertTrue(next.at > completed.at)
                assertTrue(next.result.startsWith("同步完成"))
                assertFalse(service.hasPendingChanges(profile))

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
            val firstSync = WebDavSyncService(a, PortableBackupService(a), transport)
            val secondSync = WebDavSyncService(b, PortableBackupService(b), transport)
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
                secondSync.restore(profile, source, includeLayout = false)
                assertEquals("ABC-140", b.query(LibraryQuery(flags = 1)).single().number)
                assertTrue(http.puts >= 3)
            }
        } finally { first.close(); second.close() }
    }

    private class DavFixture : Dispatcher() {
        private var exists = false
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
                "GET" -> files[name]?.let { reply(200, it) } ?: reply(404)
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
