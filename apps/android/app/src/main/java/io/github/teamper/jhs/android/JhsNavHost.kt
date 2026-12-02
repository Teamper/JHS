package io.github.teamper.jhs.android

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope.SlideDirection
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.DiscoverScreen
import io.github.teamper.jhs.discover.DiscoverViewModel
import io.github.teamper.jhs.discover.SearchScreen
import io.github.teamper.jhs.discover.SearchViewModel
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.follow.FollowScreen
import io.github.teamper.jhs.follow.FollowViewModel
import io.github.teamper.jhs.library.LibraryScreen
import io.github.teamper.jhs.library.LibraryViewModel
import io.github.teamper.jhs.mine.*
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.flow.collect
import androidx.compose.material3.Text

internal data class SystemActions(
    val login: (String, String?) -> Unit,
    val external: (String, Boolean) -> Unit,
    val exportBackup: (Boolean) -> Unit,
    val importBackup: () -> Unit,
    val exportSubtitle: (String, ByteArray) -> Unit,
    val copy: (String) -> Unit,
) {
    fun login(site: String) = login(site, null)
}

@Composable
internal fun JhsNavHost(graph: AppGraph, coordinator: AppCoordinator, preferences: Preferences, system: SystemActions) {
    val startup by coordinator.state.collectAsStateWithLifecycle()
    val nav = rememberNavController()
    val entry by nav.currentBackStackEntryAsState()
    val tab = entry?.tab()
    val selected = remember { mutableStateMapOf<String, Boolean>() }
    val activeSelection = entry?.id?.let { selected[it] } == true
    val snackbar = remember { SnackbarHostState() }
    val actors by graph.follow.actors.collectAsStateWithLifecycle(emptyList())
    val followed = remember(actors) { FollowedActors(actors) }
    LaunchedEffect(coordinator, snackbar) {
        coordinator.notices.collect { notice ->
            val undo = notice.undo
            val result = snackbar.showSnackbar(notice.message, undo?.let { "撤销" }, duration = SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed && undo != null) coordinator.undo(undo)
        }
    }

    CompositionLocalProvider(LocalFollowedActors provides followed) {
        GlassRoot(Modifier.fillMaxSize(), surface = {
            if (startup.ready) {
                NavHost(nav, startDestination = DiscoverRoute,
                    enterTransition = { slideIntoContainer(SlideDirection.Left, tween(240)) + fadeIn(tween(200)) },
                    exitTransition = { slideOutOfContainer(SlideDirection.Left, tween(240)) + fadeOut(tween(180)) },
                    popEnterTransition = { slideIntoContainer(SlideDirection.Right, tween(240)) + fadeIn(tween(200)) },
                    popExitTransition = { slideOutOfContainer(SlideDirection.Right, tween(240)) + fadeOut(tween(180)) },
                ) {
                    composable<DiscoverRoute> { page ->
                        val model: DiscoverViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        val works = state.works
                        WorkChrome(graph, page, model.actions, works, selected, nav, preferences, system) { work ->
                            DiscoverScreen(state, model::onEvent, pagePadding(dock = true), work.selected,
                                search = { nav.navigate(SearchRoute(it.name)) }, open = work.open, more = work.more,
                                showActor = work.actor, login = system::login)
                        }
                    }
                    composable<SearchRoute> { page ->
                        val model: SearchViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.feed.works, selected, nav, preferences, system) { work ->
                            ScreenFrame("搜索", nav::popBackStack) {
                                SearchScreen(model.source, state, model::onEvent, pagePadding(header = true, dock = work.selected.isNotEmpty()),
                                    work.selected, work.open, work.more, work.actor, system::login)
                            }
                        }
                    }
                    composable<FollowRoute> { page ->
                        val model: FollowViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        val works = if (state.filters.actorsView) emptyList() else state.updates.map { it.work }.distinctBy(Work::key)
                        WorkChrome(graph, page, model.actions, works, selected, nav, preferences, system) { work ->
                            FollowScreen(state, model::onEvent, pagePadding(dock = true), work.selected, work.open, work.more, work.actor)
                        }
                    }
                    composable<LibraryRoute> { page ->
                        val model: LibraryViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.result.works, selected, nav, preferences, system) { work ->
                            LibraryScreen(state, model::onEvent, pagePadding(dock = true), work.selected, work.open, work.more,
                                history = { nav.navigate(HistoryRoute) }, manageCollections = { nav.navigate(ListsRoute) },
                                discover = { nav.selectTab(DockTab.DISCOVER) })
                        }
                    }
                    composable<MineRoute> {
                        val model: MineViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        val action by model.status.collectAsStateWithLifecycle()
                        ScreenFrame("我的") {
                            MineScreen(state, action, model::update, { nav.openSettings(it) }, model::syncNow,
                                pagePadding(header = true, dock = true))
                        }
                    }
                    composable<WorkDetailRoute> { page ->
                        val model: DetailViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.work.related, selected, nav, preferences, system) { work ->
                            ScreenFrame(null, nav::popBackStack, more = { work.more(state.work) }) {
                                WorkDetailScreen(state, model::onEvent, pagePadding(header = true, dock = work.selected.isNotEmpty()),
                                    work.selected, system.copy, work.rate, work.more, work.resource, work.open, work.actor, system::login)
                            }
                        }
                    }
                    composable<ActorDetailRoute> { page ->
                        val model: ActorDetailViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.catalog.works, selected, nav, preferences, system) { work ->
                            ScreenFrame(null, nav::popBackStack) {
                                ActorDetailScreen(state, model::onEvent, pagePadding(header = true, dock = work.selected.isNotEmpty()),
                                    work.selected, work.open, work.more, system::login, { system.external(it, false) })
                            }
                        }
                    }
                    setting<AccountsRoute>(MinePanel.ACCOUNTS.label, nav) { AccountsScreen(viewModel(factory = graph.factory), it, system::login) }
                    setting<CloudTasksRoute>(MinePanel.CLOUD.label, nav) { CloudTasksScreen(viewModel(factory = graph.factory), it) }
                    setting<WebDavRoute>(MinePanel.DAV.label, nav) { WebDavScreen(viewModel(factory = graph.factory), it) }
                    setting<MediaServerRoute>(MinePanel.MEDIA.label, nav) { MediaServerScreen(viewModel(factory = graph.factory), it) }
                    setting<TranslationRoute>(MinePanel.TRANSLATION.label, nav) { TranslationScreen(viewModel(factory = graph.factory), it) }
                    setting<RulesRoute>(MinePanel.RULES.label, nav) { RulesScreen(viewModel(factory = graph.factory), it) }
                    setting<HistoryRoute>(MinePanel.HISTORY.label, nav) { HistoryScreen(viewModel(factory = graph.factory), it) }
                    setting<BackupRoute>(MinePanel.BACKUP.label, nav) {
                        BackupScreen(viewModel(factory = graph.factory), it, system.exportBackup, system.importBackup)
                    }
                    setting<ImageCacheRoute>(MinePanel.IMAGES.label, nav) { ImageCacheScreen(viewModel(factory = graph.factory), it) }
                    setting<ListsRoute>(MinePanel.LISTS.label, nav) { ListsScreen(viewModel(factory = graph.factory), it) }
                    setting<DiagnosticsRoute>(MinePanel.DIAGNOSTICS.label, nav) { DiagnosticsScreen(viewModel(factory = graph.factory), it) }
                }
            } else if (startup.error != null) {
                StatePlaceholder(Glyph.ERROR, "片库打开失败", Modifier.align(Alignment.Center).widthIn(max = 480.dp),
                    description = startup.error, primary = PlaceholderAction("重试", coordinator::initialize))
            }
        }, overlay = {
            if (tab != null && !activeSelection) Box(Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                .padding(start = 18.dp, end = 18.dp, bottom = 10.dp).widthIn(max = 520.dp)) {
                LiquidCapsuleBar(tab, nav::selectTab)
            }
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = when {
                    activeSelection -> 96.dp
                    tab != null -> 81.dp
                    else -> 15.dp
                }),
                snackbar = { GlassSnackbar(it) })
        })
    }
}

private fun NavBackStackEntry.tab(): DockTab? = when {
    destination.hasRoute<DiscoverRoute>() -> DockTab.DISCOVER
    destination.hasRoute<FollowRoute>() -> DockTab.FOLLOW
    destination.hasRoute<LibraryRoute>() -> DockTab.LIBRARY
    destination.hasRoute<MineRoute>() -> DockTab.MINE
    else -> null
}

private fun NavHostController.selectTab(tab: DockTab) {
    if (currentBackStackEntry?.tab() == tab) return
    val destination: Any = when (tab) {
        DockTab.DISCOVER -> DiscoverRoute
        DockTab.FOLLOW -> FollowRoute
        DockTab.LIBRARY -> LibraryRoute
        DockTab.MINE -> MineRoute
    }
    navigate(destination) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        restoreState = true
        launchSingleTop = true
    }
}

private fun NavHostController.openSettings(panel: MinePanel) {
    val route: Any = when (panel) {
        MinePanel.ACCOUNTS -> AccountsRoute
        MinePanel.CLOUD -> CloudTasksRoute
        MinePanel.DAV -> WebDavRoute
        MinePanel.MEDIA -> MediaServerRoute
        MinePanel.TRANSLATION -> TranslationRoute
        MinePanel.RULES -> RulesRoute
        MinePanel.HISTORY -> HistoryRoute
        MinePanel.BACKUP -> BackupRoute
        MinePanel.IMAGES -> ImageCacheRoute
        MinePanel.LISTS -> ListsRoute
        MinePanel.DIAGNOSTICS -> DiagnosticsRoute
    }
    navigate(route)
}

private inline fun <reified T : Any> NavGraphBuilder.setting(title: String, nav: NavHostController,
    crossinline content: @Composable (PaddingValues) -> Unit) {
    composable<T> { ScreenFrame(title, nav::popBackStack) { content(pagePadding(header = true)) } }
}

@Composable
private fun pagePadding(header: Boolean = false, dock: Boolean = false): PaddingValues = PaddingValues(
    start = 12.dp,
    end = 12.dp,
    top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + if (header) 56.dp else 3.dp,
    bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + if (dock) 90.dp else 16.dp,
)

@Composable
private fun ScreenFrame(title: String?, back: (() -> Boolean)? = null, more: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize()) {
        content()
        Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(start = 12.dp, end = 12.dp, top = 2.dp)
            .fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (back != null) FloatingPill("返回", { back() }, icon = Glyph.BACK)
            if (title != null) Surface(shape = RoundedCornerShape(50), color = jhsPalette.elevated.copy(alpha = .96f)) {
                Box(Modifier.heightIn(min = 48.dp).padding(horizontal = JhsSpace.md), contentAlignment = Alignment.Center) {
                    Text(title, color = jhsPalette.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (more != null) {
                Spacer(Modifier.weight(1f))
                FloatingPill("更多", more, icon = Glyph.MORE)
            }
        }
    }
}

private data class WorkInteractions(
    val selected: Set<String>,
    val open: (Work) -> Unit,
    val more: (Work) -> Unit,
    val actor: (Actor) -> Unit,
    val rate: (Work) -> Unit,
    val resource: (Work, DetailAction) -> Unit,
)

@Composable
private fun WorkChrome(
    graph: AppGraph, entry: NavBackStackEntry, actions: WorkActions, visible: List<Work>, selectedPages: MutableMap<String, Boolean>,
    nav: NavHostController, preferences: Preferences, system: SystemActions, content: @Composable (WorkInteractions) -> Unit,
) {
    val selected by actions.selection.collectAsStateWithLifecycle()
    val collections by graph.library.collections.collectAsStateWithLifecycle(emptyMap())
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycle == Lifecycle.State.RESUMED
    val titles: CardTitlesViewModel = viewModel(factory = graph.factory)
    val version by titles.version.collectAsStateWithLifecycle()
    val binder = remember(titles, version, preferences.showOriginalTitle) {
        CardTitles(preferences.showOriginalTitle) { title, display -> titles.bind(title, version, display) }
    }
    var quick by remember { mutableStateOf<Work?>(null) }
    var edit by remember { mutableStateOf<EditSheet?>(null) }
    val resources: ResourceViewModel = viewModel(factory = graph.factory)
    val resourceState by resources.state.collectAsStateWithLifecycle()
    val resource = resourceState?.request
    val active = selected.isNotEmpty()
    SideEffect { selectedPages[entry.id] = active }
    DisposableEffect(entry.id) { onDispose { selectedPages.remove(entry.id) } }
    BackHandler(foreground && active && edit == null && quick == null && resource == null) { actions.clear() }
    val interaction = WorkInteractions(
        selected.keys,
        open = { if (active) actions.toggle(it) else nav.navigate(WorkDetailRoute(it)) },
        more = { if (active) actions.toggle(it) else quick = it },
        actor = { actions.clear(); nav.navigate(ActorDetailRoute(it)) },
        rate = { edit = EditSheet.Rating(it) },
        resource = { work, action -> resources.open(ResourceRequest(work, action)) },
    )
    Box(Modifier.fillMaxSize()) {
        CompositionLocalProvider(LocalCardTitles provides binder.takeIf {
            foreground && preferences.translate && quick == null && edit == null && resource == null
        }) { content(interaction) }
        if (foreground && active) Box(Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
            .padding(horizontal = 18.dp, vertical = 10.dp).widthIn(max = 520.dp)) {
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(24.dp), color = jhsPalette.elevated, shadowElevation = 6.dp) {
                Column(Modifier.fillMaxWidth().padding(horizontal = JhsSpace.xxs, vertical = JhsSpace.xs),
                    verticalArrangement = Arrangement.spacedBy(JhsSpace.xxs)) {
                    Text("已选 ${selected.size} 项", Modifier.padding(horizontal = JhsSpace.md),
                        color = jhsPalette.accent, fontWeight = FontWeight.SemiBold)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalAlignment = Alignment.CenterVertically) {
                        Pill("全选", { actions.selectAll(visible.filter(Work::eligible)) }, compact = true)
                        Pill("清空", actions::clear, compact = true)
                        Pill("状态", { edit = EditSheet.Statuses(selected.values.toList()) }, compact = true)
                        Pill("清单", { edit = EditSheet.Membership(selected.values.toList()) }, compact = true)
                        Pill("移出", { edit = EditSheet.Remove(selected.values.toList()) }, compact = true)
                    }
                }
            }
        }
        quick?.let { item ->
            QuickSheet(item, { quick = null }, system.copy,
                edit = { quick = null; actions.edit(listOf(item), it) },
                options = { quick = null; edit = it },
                select = { if (item.eligible) actions.toggle(item); quick = null },
                resource = { action ->
                    resources.open(ResourceRequest(item, action, item.source.online && action.needsCatalogDetail))
                    quick = null
                })
        }
        edit?.let { sheet ->
            WorkEditSheet(sheet, collections, { edit = null }) { works, change ->
                actions.edit(works, change)
                edit = null
                if (change == WorkEdit.Remove) actions.clear()
            }
        }
        resource?.let { request ->
            ResourceScreen(request, resources, system.login, system.external, system.exportSubtitle, system.copy, resources::close)
        }
    }
}
