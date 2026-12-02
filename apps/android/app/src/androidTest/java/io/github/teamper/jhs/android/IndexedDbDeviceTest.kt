package io.github.teamper.jhs.android

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewCompat
import io.github.teamper.jhs.device.readLegacySnapshot
import io.github.teamper.jhs.model.arrayValue
import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.sync.LegacyMigration
import io.github.teamper.jhs.sync.sha256
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class IndexedDbDeviceTest {
    @Test fun readsV28WebViewOriginWithThePackagedMigrationAsset() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        require(context.packageName.endsWith(".native.lab"))
        val state = fixturePage(context, """
            (async () => {
              const names = await indexedDB.databases();
              if (names.some(e => e.name === 'JAV-JHS')) { fixture.postMessage('already-present'); return; }
              const open = indexedDB.open('JAV-JHS', 1);
              open.onupgradeneeded = () => open.result.createObjectStore('appData');
              open.onsuccess = () => {
                const db = open.result;
                const t = db.transaction('appData', 'readwrite');
                t.objectStore('appData').put(4, 'data_version');
                t.objectStore('appData').put([{carNum:'ABC-126', names:'Legacy fixture'}], 'car_list');
                t.oncomplete = () => { db.close(); fixture.postMessage('ready'); };
                t.onerror = () => { db.close(); fixture.postMessage('failed'); };
              };
              open.onerror = () => fixture.postMessage('failed');
            })().catch(() => fixture.postMessage('failed'));
        """.trimIndent())
        assertEquals("ready", state)
        try {
            val snapshot = requireNotNull(readLegacySnapshot(context))
            try {
                val bytes = snapshot.file.readBytes()
                assertEquals(snapshot.sha256, sha256(bytes))
                val read = LegacyMigration.decode(bytes.decodeToString())
                assertEquals("ABC-126", read["car_list"].arrayValue().single().objectValue().string("carNum"))
            } finally { snapshot.file.delete() }
        } finally {
            val removed = fixturePage(context, """
                const req = indexedDB.deleteDatabase('JAV-JHS');
                req.onsuccess = () => fixture.postMessage('deleted');
                req.onerror = () => fixture.postMessage('failed');
            """.trimIndent())
            assertEquals("deleted", removed)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun fixturePage(context: Context, script: String): String = withContext(Dispatchers.Main) {
        val view = WebView(context)
        val result = CompletableDeferred<String>()
        try {
            val url = "https://localhost/jhs-legacy-fixture"
            val html = "<!doctype html><script>$script</script>"
            view.settings.javaScriptEnabled = true
            view.settings.domStorageEnabled = true
            WebViewCompat.addWebMessageListener(view, "fixture", setOf("https://localhost")) { _, message, _, main, _ ->
                if (main) result.complete(message.data.orEmpty())
            }
            view.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    if (request.isForMainFrame && request.url.toString() == url)
                        WebResourceResponse("text/html", "UTF-8", html.byteInputStream())
                    else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), "".byteInputStream())
            }
            view.loadUrl(url)
            withTimeout(20_000) { result.await() }
        } finally { view.destroy() }
    }
}
