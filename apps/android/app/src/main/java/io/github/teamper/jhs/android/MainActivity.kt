package io.github.teamper.jhs.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.core.view.WindowCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import io.github.teamper.jhs.design.JhsTheme
import io.github.teamper.jhs.design.jhsPalette
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.session.LoginContract
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val graph get() = (application as JhsApplication).graph
    private val coordinator: AppCoordinator by viewModels { graph.factory }
    private val subtitle: SubtitleExportViewModel by viewModels { graph.factory }
    private val login = registerForActivityResult(LoginContract()) { result ->
        coordinator.closeLogin(result.completed, result.token)
    }
    private val import = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) action {
            val count = graph.sync.importFrom(uri)
            graph.notify(Notice("备份已导入，包含 " + count + " 部作品"))
        }
    }
    private val exportSubtitle = registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        action("无法保存字幕文件。") { if (subtitle.complete(uri)) graph.notify(Notice("字幕已保存")) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        val startup = coordinator.state
        splash.setKeepOnScreenCondition { !startup.value.ready && startup.value.error == null }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                coordinator.state.first { it.ready }
                graph.observeForeground()
            }
        }
        setContent {
            val preferences by graph.preferences.values.collectAsStateWithLifecycle(Preferences(privacy = true))
            JhsTheme(preferences.theme, preferences.accent, preferences.glass) {
                val dark = jhsPalette.dark
                SideEffect {
                    val privacy = WindowManager.LayoutParams.FLAG_SECURE
                    window.setFlags(if (preferences.privacy) privacy else 0, privacy)
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = !dark
                        isAppearanceLightNavigationBars = !dark
                    }
                }
                JhsNavHost(graph, coordinator, preferences, SystemActions(
                    login = { site, page -> startLogin(site, page, preferences.privacy) },
                    external = ::openExternal,
                    exportBackup = { encrypted -> action { startActivity(graph.sync.prepareExport(this, encrypted)) } },
                    importBackup = { import.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) },
                    exportSubtitle = ::saveSubtitle,
                    copy = ::copy,
                ))
            }
        }
    }

    private fun startLogin(site: String, page: String?, privacy: Boolean) {
        try {
            val request = coordinator.openLogin(site, page, privacy)
            try { login.launch(request) }
            catch (error: RuntimeException) {
                coordinator.closeLogin(false)
                throw error
            }
        } catch (error: RuntimeException) {
            graph.notify(Notice(operationError(error, "无法打开会话。")))
        }
    }

    private fun saveSubtitle(name: String, bytes: ByteArray) = action("无法保存字幕文件。") {
        subtitle.prepare(bytes)
        try { exportSubtitle.launch(name) }
        catch (error: RuntimeException) {
            subtitle.complete(null)
            throw error
        }
    }

    private fun openExternal(raw: String, configured: Boolean) {
        val url = SessionBoundary.https(raw)
        if (url == null || !configured && (url.port != 443 ||
                !ProviderParser.mediaAllowed(url) && SessionBoundary.url("one115", raw) == null &&
                SessionBoundary.url("pan123", raw) == null &&
                SessionBoundary.publicUrl(raw, setOf("www.javbus.com", "javbus.com")) == null)) {
            graph.notify(Notice("地址超出允许范围"))
            return
        }
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString()))) }
        catch (_: android.content.ActivityNotFoundException) { graph.notify(Notice("系统没有可打开此链接的应用")) }
    }

    private fun copy(value: String) {
        getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("JHS", value))
        graph.notify(Notice("已复制"))
    }

    private fun action(fallback: String = "操作失败，请重试。", block: suspend () -> Unit) {
        lifecycleScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { graph.notify(Notice(operationError(error, fallback))) }
        }
    }
}
