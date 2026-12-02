package io.github.teamper.jhs.android

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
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
    @Test fun foregroundSyncResumesAfterCancellationAndDetectsNewLocalChanges() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val preferenceName = "jhs-test-dav-${UUID.randomUUID()}"
        val preferences = context.getSharedPreferences(preferenceName, Context.MODE_PRIVATE)
        preferences.edit().putBoolean("autoDav", true).apply()
        val database = LibraryDatabase.inMemory(context)
        try {
            HttpsFixture().use { fixture ->
                val firstRequest = CountDownLatch(1)
                val holdFirst = AtomicBoolean(true)
                val remote = DavFixture()
                fixture.server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (holdFirst.getAndSet(false)) {
                            firstRequest.countDown()
                            return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                        }
                        return remote.dispatch(request)
                    }
                }
                val profile = WebDavProfile.from(fixture.server.url("/").toString(), "", "")
                val library = LibraryStore(database)
                val service = WebDavSyncService(library, PortableBackupService(library), JhsHttp(fixture.client))
                ActivityScenario.launch(ComponentActivity::class.java).use { activity ->
                    lateinit var model: JhsViewModel
                    activity.onActivity { owner ->
                        model = ViewModelProvider(owner, viewModelFactory { initializer { JhsViewModel(owner.application, preferences) } })[JhsViewModel::class.java]
                        owner.lifecycleScope.launch {
                            owner.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.runForegroundDav(service) { profile } }
                        }
                    }
                    assertTrue(withContext(Dispatchers.IO) { firstRequest.await(8, TimeUnit.SECONDS) })
                    activity.moveToState(Lifecycle.State.STARTED)
                    assertEquals(0L, model.davStatus.value.at)
                    assertEquals(0, remote.puts)

                    activity.moveToState(Lifecycle.State.RESUMED)
                    val completed = withTimeout(12_000) { model.davStatus.first { it.at > 0 } }
                    assertTrue(completed.result.startsWith("同步完成"))
                    assertFalse(service.hasPendingChanges(profile))

                    activity.moveToState(Lifecycle.State.STARTED)
                    val sample = Work("dav-auto", Source.JAVDB, "ABC-144", "自动同步样本")
                    StateService(library).edit(listOf(sample), WorkEdit.Flag(Status.FAVORITE, true))
                    assertTrue(service.hasPendingChanges(profile))
                    activity.moveToState(Lifecycle.State.RESUMED)
                    val next = withTimeout(12_000) { model.davStatus.first { it.at > completed.at } }
                    assertTrue(next.result.startsWith("同步完成"))
                    assertFalse(service.hasPendingChanges(profile))
                }
            }
        } finally {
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
