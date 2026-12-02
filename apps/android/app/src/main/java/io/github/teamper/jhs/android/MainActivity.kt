package io.github.teamper.jhs.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.DiscoverPage
import io.github.teamper.jhs.follow.FollowPage
import io.github.teamper.jhs.library.LibraryPage
import io.github.teamper.jhs.mine.MinePage
import io.github.teamper.jhs.mine.MinePanel
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.session.LoginContract
import io.github.teamper.jhs.session.SessionBoundary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import top.yukonga.miuix.kmp.basic.Text

class MainActivity : ComponentActivity() {
    private val viewModel: JhsViewModel by viewModels()
    private val login = registerForActivityResult(LoginContract()) { result ->
        val site = viewModel.loginSite ?: return@registerForActivityResult
        viewModel.loginSite = null
        viewModel.workspace.http.finishLogin(site)
        if (result.completed) viewModel.action {
            if (site == "pan123" && result.token != null) withContext(Dispatchers.IO) { viewModel.workspace.cloud.saveToken(result.token) }
            if (site == "javdb") {
                val revisions = viewModel.catalogSessionRevisions.value
                viewModel.catalogSessionRevisions.value = revisions + (site to ((revisions[site] ?: 0) + 1))
            }
            viewModel.notify("已返回 JHS，可核对连接状态")
        }
    }
    private val import = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) viewModel.action {
            val count = viewModel.workspace.importFrom(uri)
            viewModel.refresh()
            viewModel.notify("备份已导入，包含 $count 部作品")
        }
    }
    private var subtitleBytes: ByteArray? = null
    private val createSubtitle = registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val bytes = subtitleBytes
        subtitleBytes = null
        if (uri != null && bytes != null) viewModel.action {
            withContext(Dispatchers.IO) {
                val stream = contentResolver.openOutputStream(uri, "wt") ?: error("无法保存字幕文件。")
                stream.use { it.write(bytes) }
            }
            viewModel.notify("字幕已保存")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) { viewModel.runForegroundDav() }
        }
        setContent {
            val preference by viewModel.preference.collectAsStateWithLifecycle()
            JhsTheme(preference.theme, preference.accent, preference.glass) {
                val dark = jhsPalette.dark
                SideEffect {
                    val privacy = WindowManager.LayoutParams.FLAG_SECURE
                    window.setFlags(if (preference.privacy) privacy else 0, privacy)
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = !dark
                        isAppearanceLightNavigationBars = !dark
                    }
                }
                JhsApp(
                    viewModel, startLogin = ::startLogin, openExternal = ::openExternal,
                    exportBackup = ::exportBackup, importBackup = { import.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) },
                    saveSubtitle = { name, bytes -> subtitleBytes = bytes; createSubtitle.launch(name) }, copy = ::copy,
                )
            }
        }
    }

    private fun startLogin(site: String, url: String? = null) {
        try {
            check(viewModel.loginSite == null) { "已有会话页面打开。" }
            val request = viewModel.workspace.http.beginLogin(site, viewModel.preference.value.privacy, url)
            viewModel.loginSite = site
            try { login.launch(request) }
            catch (error: RuntimeException) {
                viewModel.loginSite = null
                viewModel.workspace.http.finishLogin(site)
                throw error
            }
        } catch (error: RuntimeException) { viewModel.notify(error.message ?: "无法打开会话。") }
    }

    private fun exportBackup(encrypted: Boolean) = viewModel.action {
        val backup = viewModel.workspace.backup
        val data = backup.export(encrypted)
        val intent = withContext(Dispatchers.IO) { backup.prepareExport(this@MainActivity, data) }
        startActivity(intent)
    }

    private fun openExternal(raw: String, configured: Boolean) {
        val url = SessionBoundary.https(raw)
        if (url == null || !configured && (url.port != 443 ||
                !ProviderParser.mediaAllowed(url) && SessionBoundary.url("one115", raw) == null &&
                SessionBoundary.url("pan123", raw) == null &&
                SessionBoundary.publicUrl(raw, setOf("www.javbus.com", "javbus.com")) == null)) {
            viewModel.notify("地址超出允许范围")
            return
        }
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString()))) }
        catch (_: android.content.ActivityNotFoundException) { viewModel.notify("系统没有可打开此链接的应用") }
    }

    private fun copy(value: String) {
        getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("JHS", value))
        viewModel.notify("已复制")
    }
}

private sealed class Route {
    var visible by mutableStateOf(emptyList<Work>())
    class Movie(val seed: Work) : Route() {
        var work by mutableStateOf(seed)
    }
    class Person(val actor: Actor) : Route()
    class Control(val panel: MinePanel) : Route()
}

private data class ResourceRequest(val work: Work, val action: DetailAction, val fetchDetail: Boolean = false)

@Composable
private fun JhsApp(
    vm: JhsViewModel, startLogin: (String, String?) -> Unit, openExternal: (String, Boolean) -> Unit,
    exportBackup: (Boolean) -> Unit, importBackup: () -> Unit, saveSubtitle: (String, ByteArray) -> Unit, copy: (String) -> Unit,
) {
    val preference by vm.preference.collectAsStateWithLifecycle()
    val summary by vm.summary.collectAsStateWithLifecycle()
    val initialized by vm.initialized.collectAsStateWithLifecycle()
    val startError by vm.startError.collectAsStateWithLifecycle()
    val scanning by vm.scanning.collectAsStateWithLifecycle()
    val scanFailures by vm.scanFailures.collectAsStateWithLifecycle()
    val catalogSessionRevisions by vm.catalogSessionRevisions.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val stack = remember { mutableStateListOf<Route>() }
    val selected = remember { mutableStateMapOf<String, Work>() }
    var tab by rememberSaveable { mutableStateOf(DockTab.DISCOVER) }
    val visitedTabs = remember { mutableStateListOf(tab) }
    var quick by remember { mutableStateOf<Work?>(null) }
    var editPanel by remember { mutableStateOf<EditSheet?>(null) }
    var resource by remember { mutableStateOf<ResourceRequest?>(null) }
    val tabWorks = remember { mutableStateMapOf<DockTab, List<Work>>() }
    val route = stack.lastOrNull()
    val activeSelection = selected.isNotEmpty()
    val selectedKeys = selected.keys.toSet()
    val top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val focus = LocalFocusManager.current
    val followed = remember(summary.actors) { FollowedActors(summary.actors) }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val translationRevision = vm.translationRevision.collectAsStateWithLifecycle().value
    val cardTitles = remember(vm, translationRevision, preference.showOriginalTitle) {
        CardTitles(preference.showOriginalTitle) { vm.translate(it, translationRevision, retry = false) }
    }
    val translate = preference.translate && lifecycle == Lifecycle.State.RESUMED
    val listTitles = cardTitles.takeIf { translate && quick == null && editPanel == null && resource == null }
    LaunchedEffect(route, tab) { focus.clearFocus(force = true) }
    fun selectTab(next: DockTab) {
        if (tab == next) return
        selected.clear()
        if (next !in visitedTabs) visitedTabs.add(next)
        tab = next
    }
    fun pagePadding(fullHeader: Boolean, dock: Boolean) = PaddingValues(
        start = 12.dp, end = 12.dp, top = top + if (fullHeader) 56.dp else 3.dp,
        bottom = bottom + if (dock) 90.dp else 16.dp,
    )
    val showPerson: (Actor) -> Unit = { selected.clear(); stack.add(Route.Person(it)) }
    val showPanel: (MinePanel) -> Unit = { selected.clear(); stack.add(Route.Control(it)) }
    val onOpen: (Work) -> Unit = { work ->
        if (selected.isNotEmpty()) {
            if (selected.remove(work.key) == null) selected[work.key] = work
        } else {
            stack.add(Route.Movie(work))
            vm.recordVisit(work)
        }
    }
    val onMore: (Work) -> Unit = { work ->
        if (selected.isNotEmpty()) {
            if (selected.remove(work.key) == null) selected[work.key] = work
        } else quick = work
    }
    val back: () -> Unit = {
        when {
            selected.isNotEmpty() -> selected.clear()
            stack.isNotEmpty() -> stack.removeAt(stack.lastIndex)
            tab != DockTab.DISCOVER -> selectTab(DockTab.DISCOVER)
            else -> Unit
        }
    }
    BackHandler(activeSelection || route != null || tab != DockTab.DISCOVER) { back() }
    LaunchedEffect(vm, snackbar) {
        vm.notices.collectLatest { notice ->
            val result = snackbar.showSnackbar(notice.message, notice.undo?.let { "撤销" }, duration = SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed && notice.undo != null) vm.undo(notice.undo)
        }
    }

    CompositionLocalProvider(LocalFollowedActors provides followed) {
        GlassRoot(Modifier.fillMaxSize(), surface = {
            if (!initialized) {
                Column(Modifier.align(Alignment.Center).padding(26.dp), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(startError ?: "正在打开片库…", color = jhsPalette.secondary)
                    if (startError != null) Pill("重试", vm::initialize, active = true)
                }
            } else {
                // Retained tabs share the same bounds, so the visible one must receive touches first.
                for (dockTab in visitedTabs.filterNot { it == tab } + tab) key(dockTab) {
                    val foreground = dockTab == tab && route == null
                    val content = pagePadding(dockTab == DockTab.MINE, dock = true)
                    val chosen = if (foreground) selectedKeys else emptySet()
                    val onVisible: (List<Work>) -> Unit = { tabWorks[dockTab] = it }
                    RetainedPage(foreground, visible = dockTab == tab) {
                        CompositionLocalProvider(LocalCardTitles provides listTitles.takeIf { foreground }) {
                            when (dockTab) {
                                DockTab.DISCOVER -> DiscoverPage(content, preference.compact, preference.autoPage, summary.revision, summary.recent,
                                    chosen, vm.workspace.catalog::list, vm::project, onOpen, onMore, showPerson, onVisible,
                                    { startLogin(it.sessionSite, null) }, catalogSessionRevisions,
                                    foreground = foreground, tabSelected = dockTab == tab)
                                DockTab.FOLLOW -> FollowPage(content, preference.compact, summary.actors, summary.updates, scanning, { vm.scan() },
                                    chosen, onOpen, onMore, showPerson, process = vm::processFollow, onVisible = onVisible,
                                    scanFailures = scanFailures, retryScan = { vm.scan(it) })
                                DockTab.LIBRARY -> LibraryPage(content, preference.compact, summary.revision, summary.collections, chosen,
                                    vm.workspace.library::query, onOpen, onMore, { showPanel(MinePanel.HISTORY) }, { showPanel(MinePanel.LISTS) },
                                    onVisible)
                                DockTab.MINE -> MinePage(preference, vm::update, showPanel, content)
                            }
                        }
                    }
                }
                for (entry in stack) key(entry) {
                    val foreground = entry === route
                    val chosen = if (foreground) selectedKeys else emptySet()
                    val content = pagePadding(fullHeader = true, dock = activeSelection && foreground)
                    PageOverlay(foreground) {
                        CompositionLocalProvider(LocalCardTitles provides listTitles.takeIf { foreground }) {
                            when (entry) {
                                is Route.Movie -> MovieScreen(entry, vm, summary.revision, content, copy, chosen, foreground && translate,
                                    catalogSessionRevisions[entry.seed.source.sessionSite] ?: 0, startLogin,
                                    edit = { editPanel = it }, resource = { work, action -> resource = ResourceRequest(work, action) },
                                    more = onMore, open = onOpen, showActor = showPerson)
                                is Route.Control -> ControlPanel(entry.panel, vm, summary, content, startLogin, exportBackup, importBackup)
                                is Route.Person -> PersonPage(entry.actor, summary, preference.compact, content, chosen,
                                    vm, onOpen, onMore, { entry.visible = it }, catalogSessionRevisions[entry.actor.source.sessionSite] ?: 0,
                                    { startLogin(entry.actor.source.sessionSite, null) },
                                    openLegacySite = { openExternal(it, false) })
                            }
                        }
                    }
                }
            }
        }, overlay = {
            if (initialized) {
                if (route != null || tab == DockTab.MINE) {
                    Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(start = 12.dp, end = 12.dp, top = 2.dp)
                        .fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (route != null) FloatingPill("返回", back, icon = Glyph.BACK)
                        when (route) {
                            is Route.Movie -> {
                                Spacer(Modifier.weight(1f))
                                FloatingPill("更多", { quick = route.work }, icon = Glyph.MORE)
                            }
                            is Route.Person -> FloatingPageTitle(route.actor.name, Modifier.weight(1f, fill = false))
                            is Route.Control -> FloatingPageTitle(route.panel.label, Modifier.weight(1f, fill = false))
                            null -> FloatingPageTitle(tab.label)
                        }
                    }
                }

                if (route == null || activeSelection) {
                    Box(Modifier.align(Alignment.BottomCenter).padding(bottom = bottom + 10.dp, start = 18.dp, end = 18.dp).widthIn(max = 520.dp)) {
                        AnimatedContent(activeSelection, label = "bottom-controls") { selecting ->
                            if (selecting) LiquidGlassSurface(Modifier.fillMaxWidth().height(60.dp), kind = GlassKind.BAR) {
                                Row(Modifier.fillMaxSize().padding(horizontal = 4.dp), horizontalArrangement = Arrangement.SpaceEvenly,
                                    verticalAlignment = Alignment.CenterVertically) {
                                    val visible = route?.visible ?: tabWorks[tab].orEmpty()
                                    Pill("全选", {
                                        selected.clear()
                                        for (work in visible.filter(Work::eligible)) selected[work.key] = work
                                    }, compact = true)
                                    Pill("清空", selected::clear, compact = true)
                                    Pill("状态", { editPanel = EditSheet.Statuses(selected.values.toList()) }, compact = true)
                                    Pill("清单", { editPanel = EditSheet.Membership(selected.values.toList()) }, compact = true)
                                    Pill("移出", { editPanel = EditSheet.Remove(selected.values.toList()) }, compact = true)
                                }
                            } else if (route == null) LiquidCapsuleBar(tab, ::selectTab)
                        }
                    }
                }
                SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(
                    start = 16.dp, end = 16.dp, bottom = bottom + if (route == null || activeSelection) 81.dp else 15.dp,
                ), snackbar = { GlassSnackbar(it) })
            }
            quick?.let { work ->
                QuickSheet(work, onDismiss = { quick = null }, copy = copy,
                    edit = { edit -> quick = null; vm.edit(listOf(work), edit) },
                    options = { option -> quick = null; editPanel = option },
                    select = { if (work.eligible) selected[work.key] = work; quick = null },
                    resource = { action -> resource = ResourceRequest(work, action, work.source.online && action.needsCatalogDetail); quick = null })
            }
            editPanel?.let { panel ->
                WorkEditSheet(panel, summary.collections, { editPanel = null }) { works, edit ->
                    vm.edit(works, edit)
                    editPanel = null
                    if (edit == WorkEdit.Remove) selected.clear()
                }
            }
            resource?.let { (work, action, fetchDetail) ->
                ResourcePanel(work, action, vm, startLogin, openExternal, saveSubtitle, copy, dismiss = { resource = null },
                    fetchDetail = fetchDetail, sessionRevision = catalogSessionRevisions[work.source.sessionSite] ?: 0)
            }
        })
    }
}

@Composable
private fun FloatingPageTitle(title: String, modifier: Modifier = Modifier) {
    LiquidGlassSurface(modifier.heightIn(min = 48.dp), kind = GlassKind.PILL) {
        Text(title, Modifier.align(Alignment.Center).padding(horizontal = 16.dp, vertical = 7.dp), color = jhsPalette.text,
            fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun MovieScreen(
    route: Route.Movie, vm: JhsViewModel, revision: Long, padding: PaddingValues, copy: (String) -> Unit,
    selected: Set<String>, foreground: Boolean, sessionRevision: Int, login: (String, String?) -> Unit,
    edit: (EditSheet) -> Unit, resource: (Work, DetailAction) -> Unit,
    more: (Work) -> Unit, open: (Work) -> Unit, showActor: (Actor) -> Unit,
) {
    val preference by vm.preference.collectAsStateWithLifecycle()
    val translationRevision by vm.translationRevision.collectAsStateWithLifecycle()
    var loaded by remember { mutableStateOf(route.seed) }
    var detail by remember(loaded) { mutableStateOf(loaded) }
    var related by remember { mutableStateOf(emptyList<Work>()) }
    var loading by remember { mutableStateOf(route.seed.source.online) }
    var issue by remember { mutableStateOf<Exception?>(null) }
    var detailRetry by remember { mutableIntStateOf(0) }
    LaunchedEffect(sessionRevision) { if (issue is CatalogAccessRequired) detailRetry++ }
    LaunchedEffect(route, detailRetry) {
        if (!route.seed.source.online) return@LaunchedEffect
        loading = true
        issue = null
        try { loaded = vm.detail(route.seed) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { issue = error }
        finally { loading = false }
    }
    LaunchedEffect(revision, loaded) { detail = vm.augment(listOf(loaded)).single() }
    LaunchedEffect(loaded.related, revision) { related = vm.project(loaded.related) }
    var retry by remember { mutableIntStateOf(0) }
    var translation by remember(loaded.title, preference.translate, translationRevision) { mutableStateOf<TitleTranslation?>(null) }
    LaunchedEffect(loaded.title, preference.translate, translationRevision, retry, loading, foreground) {
        if (!foreground || !preference.translate || loading || loaded.title.isBlank() || translation?.text != null) return@LaunchedEffect
        translation = TitleTranslation(loading = true)
        try { translation = TitleTranslation(text = vm.translate(loaded.title, translationRevision, retry = retry > 0)) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { translation = TitleTranslation(error = "翻译暂时失败，请重试或检查服务配置。") }
    }
    SideEffect { route.work = detail; route.visible = related }
    val access = issue as? CatalogAccessRequired
    DetailPage(detail.copy(related = related), loading, issue?.let { it.message ?: "详情读取失败。" }, padding, copy,
        flag = { vm.edit(listOf(detail), WorkEdit.Flag(it, detail.flags and it.bit == 0)) },
        rate = { edit(EditSheet.Rating(detail)) }, selected = selected, more = more,
        action = { resource(detail, it) }, open = open, showActor = showActor,
        translation = translation, showOriginal = preference.showOriginalTitle,
        retryTranslation = { translation = null; retry++ }, retryDetail = { detailRetry++ },
        openSession = access?.let { { login(it.site, null) } })
}
