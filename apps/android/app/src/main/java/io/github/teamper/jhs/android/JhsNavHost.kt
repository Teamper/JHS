package io.github.teamper.jhs.android

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope.SlideDirection
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import io.github.teamper.jhs.cloud.TaskCounts
import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.target
import io.github.teamper.jhs.library.LibraryWorks
import io.github.teamper.jhs.follow.FollowedActorsScreen
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.LifecycleResumeEffect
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
import androidx.navigation.toRoute
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.detail.*
import io.github.teamper.jhs.discover.DiscoverScreen
import io.github.teamper.jhs.discover.DiscoverViewModel
import io.github.teamper.jhs.discover.SearchScreen
import io.github.teamper.jhs.discover.SearchViewModel
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.feature.common.WorkActions
import io.github.teamper.jhs.feature.common.selectionQuery
import io.github.teamper.jhs.follow.FollowScreen
import io.github.teamper.jhs.follow.FollowViewModel
import io.github.teamper.jhs.library.LibraryScreen
import io.github.teamper.jhs.library.LibraryViewModel
import io.github.teamper.jhs.mine.*
import io.github.teamper.jhs.model.Actor
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.Preferences
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.Work
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import androidx.compose.material3.Text

internal data class SystemActions(
    val login: (String, String?) -> Unit,
    val external: (String, Boolean) -> Unit,
    val exportBackup: (Boolean) -> Unit,
    val exportSubtitle: (String, ByteArray) -> Unit,
    val copy: (String) -> Unit,
    val share: (String) -> Unit,
) {
    fun login(site: String) = login(site, null)
}

// The same SnackbarHostState moves into the preview. A covering panel pauses the undo timeout.
private class PreviewHost(val snackbar: SnackbarHostState) {
    var owner by mutableStateOf<String?>(null)
}
private val LocalPreviewHost = staticCompositionLocalOf<PreviewHost> { error("Missing preview host") }

@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
internal fun JhsNavHost(graph: AppGraph, coordinator: AppCoordinator, preferences: Preferences, system: SystemActions) {
    val startup by coordinator.state.collectAsStateWithLifecycle()
    // Back-stack destinations can outlive the graph builder that installed them. Read the
    // current saved settings in each destination, including when an existing page resumes.
    val savedPreferences by rememberUpdatedState(preferences)
    if (!preferences.translate) LaunchedEffect(graph.connections) { graph.connections.disableTranslation() }
    val nav = rememberNavController()
    val entry by nav.currentBackStackEntryAsState()
    val tab = entry?.tab()
    var scrolling by remember(tab) { mutableStateOf(false) }
    val wallScroll = remember(tab) { if (tab == null) null else { value: Boolean -> scrolling = value } }
    val selected = remember { mutableStateMapOf<String, Boolean>() }
    val activeSelection = entry?.id?.let { selected[it] } == true
    val snackbar = remember { SnackbarHostState() }
    val previewHost = remember { PreviewHost(snackbar) }
    val headers = remember { HomeHeaderHost() }
    val actors by graph.follow.actors.collectAsStateWithLifecycle(emptyList())
    val followed = remember(actors) { FollowedActors(actors) }
    LaunchedEffect(coordinator, snackbar) {
        coordinator.notices.collect { notice ->
            val undo = notice.undo
            val result = try {
                snackbar.showSnackbar(notice.message, undo?.let { "撤销" }, duration = SnackbarDuration.Short)
            } catch (cancel: kotlinx.coroutines.CancellationException) {
                notice.link?.let { graph.links.release(it.first) }
                throw cancel
            }
            if (result == SnackbarResult.ActionPerformed && undo != null) coordinator.undo(undo)
            coordinator.finishNotice(notice, result == SnackbarResult.ActionPerformed)
        }
    }

    CompositionLocalProvider(LocalFollowedActors provides followed, LocalWallScrolling provides wallScroll,
        LocalPreviewHost provides previewHost) {
        GlassRoot(Modifier.fillMaxSize(), surface = {
            if (startup.ready) {
                SharedTransitionLayout {
                    CompositionLocalProvider(LocalSharedTransitionScope provides this) {
                        NavHost(nav, startDestination = DiscoverRoute,
                            enterTransition = {
                                if (targetState.destination.hasRoute<WorkDetailRoute>()) fadeIn(tween(240))
                                else slideIntoContainer(SlideDirection.Left, tween(240)) + fadeIn(tween(200))
                            },
                            exitTransition = {
                                if (targetState.destination.hasRoute<WorkDetailRoute>()) fadeOut(tween(180))
                                else slideOutOfContainer(SlideDirection.Left, tween(240)) + fadeOut(tween(180))
                            },
                            popEnterTransition = {
                                if (initialState.destination.hasRoute<WorkDetailRoute>()) fadeIn(tween(220))
                                else slideIntoContainer(SlideDirection.Right, tween(240)) + fadeIn(tween(200))
                            },
                            popExitTransition = {
                                if (initialState.destination.hasRoute<WorkDetailRoute>()) fadeOut(tween(200))
                                else slideOutOfContainer(SlideDirection.Right, tween(240)) + fadeOut(tween(180))
                            },
                        ) {
                    composable<DiscoverRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: DiscoverViewModel = viewModel(factory = graph.factory)
                            LifecycleResumeEffect(model) {
                                model.visible(true)
                                onPauseOrDispose { model.visible(false) }
                            }
                            val state by model.state.collectAsStateWithLifecycle()
                            val works = state.works
                            WorkChrome(graph, page, model.actions, works, selected, nav, savedPreferences, system) { work ->
                                DiscoverScreen(state, model::onEvent, pagePadding(home = true, selection = work.selecting),
                                    work.selected, manageActors = { nav.navigate(FollowedActorsRoute) }, open = work.open, more = work.more,
                                    showActor = work.actor, login = system::login, selecting = work.selecting,
                                    header = headers.slot(page.id))
                            }
                        }
                    }
                    val searchPage: @Composable (NavBackStackEntry) -> Unit = { page ->
                        val model: SearchViewModel = viewModel(factory = graph.factory)
                        LifecycleResumeEffect(model) {
                            model.visible(true)
                            onPauseOrDispose { model.visible(false) }
                        }
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.visibleWorks, selected, nav, savedPreferences, system) { work ->
                            FlowScreen("搜索", nav::popBackStack) {
                                SearchScreen(state, model::onEvent, pagePadding(header = true, selection = work.selected.isNotEmpty()),
                                    work.selected, work.open, work.more, work.actor, system::login,
                                    showCollection = { model.actions.clear(); nav.navigate(CollectionRoute(it)) })
                            }
                        }
                    }
                    composable<SearchRoute> { searchPage(it) }
                    composable<ExactSearchRoute> { searchPage(it) }
                    composable<FollowRoute> { page ->
                        val model: FollowViewModel = viewModel(factory = graph.factory)
                        val state by model.state.collectAsStateWithLifecycle()
                        WorkChrome(graph, page, model.actions, state.catalog.selectableWorks, selected, nav, savedPreferences, system) { work ->
                            FlowScreen("追新管理", nav::popBackStack) {
                                FollowScreen(state, model::onEvent, pagePadding(header = true, selection = work.selected.isNotEmpty()),
                                    work.selected, work.open, work.more, work.actor)
                            }
                        }
                    }
                    composable<FollowedActorsRoute> {
                        FlowScreen("关注演员", nav::popBackStack) {
                            FollowedActorsScreen(actors, pagePadding(header = true),
                                open = { nav.navigate(ActorDetailRoute(it)) }, manage = { nav.navigate(FollowRoute) })
                        }
                    }
                    composable<LibraryRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: LibraryViewModel = viewModel(factory = graph.factory)
                            val state by model.state.collectAsStateWithLifecycle()
                            WorkChrome(graph, page, model.actions, state.result.works, selected, nav, savedPreferences, system, state.query, state.result.cards) { work ->
                                LibraryScreen(state, model::onEvent, pagePadding(home = true, selection = work.selecting),
                                    work.selected, work.open, work.more,
                                    history = { nav.navigate(HistoryRoute) }, manageCollections = { nav.navigate(ListsRoute) },
                                    followed = { nav.navigate(FollowedActorsRoute) },
                                    discover = { nav.selectTab(DockTab.DISCOVER) }, header = headers.slot(page.id))
                            }
                        }
                    }
                    composable<CollectionRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: LibraryViewModel = viewModel(factory = graph.factory)
                            val lists: ListsViewModel = viewModel(factory = graph.factory)
                            val state by model.state.collectAsStateWithLifecycle()
                            val id = page.toRoute<CollectionRoute>().listId
                            val name = state.collections[id] ?: "自建清单"
                            WorkChrome(graph, page, model.actions, state.result.works, selected, nav, savedPreferences, system, state.query, state.result.cards) { work ->
                                FlowScreen(name, nav::popBackStack) {
                                    LibraryWorks(state, model::onEvent, pagePadding(header = true, selection = work.selecting),
                                        work.selected, work.open, work.more,
                                        header = { CollectionActions(lists, id, name) { nav.popBackStack() } },
                                        empty = { StatePlaceholder(Glyph.LIST, "清单中还没有作品") })
                                }
                            }
                        }
                    }
                    composable<MineRoute> {
                        val model: MineViewModel = viewModel(factory = graph.factory)
                        val state = model.state.collectAsStateWithLifecycle().value
                        val dirty = state?.dirty == true
                        val action by model.status.collectAsStateWithLifecycle()
                        val connections by graph.overview.collectAsStateWithLifecycle(minActiveState = Lifecycle.State.RESUMED)
                        var discard by remember { mutableStateOf(false) }
                        fun leave(): Boolean {
                            if (!dirty) return nav.popBackStack()
                            if (!action.busy) discard = true
                            return true
                        }
                        BackHandler(dirty) { leave() }
                        if (discard) GlassSheet({ discard = false }) {
                            SectionTitle("放弃未保存的设置？")
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                TextAction("继续编辑", { discard = false })
                                TextAction("放弃修改", { discard = false; nav.popBackStack() }, color = jhsPalette.danger)
                            }
                        }
                        FlowScreen("设置", ::leave) {
                            if (state == null) return@FlowScreen
                            val one115Sync: One115SyncViewModel = viewModel(factory = graph.factory)
                            MineScreen(state, action, model::update, { nav.openSettings(it) }, model::syncNow,
                                pagePadding(header = true), model::chooseCloud, model::save, connections,
                                openAccount = { nav.navigate(AccountsRoute(it)) },
                                one115Sync = { One115SyncCard(one115Sync) })
                        }
                    }
                    composable<WorkDetailRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: DetailViewModel = viewModel(factory = graph.factory)
                            val state by model.state.collectAsStateWithLifecycle()
                            val displayed = remember(state.work) { listOf(state.work) + state.work.related }
                            WorkChrome(graph, page, model.actions, displayed, selected, nav, savedPreferences, system) { work ->
                                WorkDetailScreen(state, model::onEvent, pagePadding(selection = work.selected.isNotEmpty()),
                                    work.selected, system.copy, work.rate, work.more, work.resource, work.open, work.actor, system::login,
                                    back = { if (work.selected.isEmpty()) nav.popBackStack() else model.actions.clear() },
                                    membership = work.membership, share = { item ->
                                        system.share(listOfNotNull(item.displayNumber ?: item.number, item.title,
                                            graph.catalog.external(item)?.toString()).joinToString("\n"))
                                    }, select = model.actions::toggle,
                                    focusSheet = page.toRoute<WorkDetailRoute>().focusSheet,
                                    translationSettings = { nav.navigate(TranslationRoute) },
                                    openList = { nav.navigate(ListWorksRoute(it.id, it.name.take(160))) },
                                    tasks = { nav.navigate(CloudTasksRoute()) }, viewTask = { receipt ->
                                        if (page.lifecycle.currentState == Lifecycle.State.RESUMED) nav.openDownloadTask(receipt)
                                    })
                            }
                        }
                    }
                    composable<ListWorksRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: ListWorksViewModel = viewModel(factory = graph.factory)
                            val state by model.state.collectAsStateWithLifecycle()
                            WorkChrome(graph, page, model.actions, state.first.items, selected, nav, savedPreferences, system) { work ->
                                FlowScreen(page.toRoute<ListWorksRoute>().name, nav::popBackStack) {
                                    ListWorksScreen(model, state.first, state.second, pagePadding(header = true, selection = work.selected.isNotEmpty()),
                                        work.selected, work.open, work.more, system::login)
                                }
                            }
                        }
                    }
                    composable<ActorDetailRoute> { page ->
                        CompositionLocalProvider(LocalAnimatedVisibilityScope provides this) {
                            val model: ActorDetailViewModel = viewModel(factory = graph.factory)
                            val state by model.state.collectAsStateWithLifecycle()
                            WorkChrome(graph, page, model.actions, state.catalog.works, selected, nav, savedPreferences, system) { work ->
                                FlowScreen("演员", nav::popBackStack) {
                                    ActorDetailScreen(state, model::onEvent, pagePadding(header = true, selection = work.selected.isNotEmpty()),
                                        work.selected, work.open, work.more, system::login, { system.external(it, false) })
                                }
                            }
                        }
                    }
                    composable<AccountsRoute> { page ->
                        val site = page.toRoute<AccountsRoute>().focusSite
                        FlowScreen(MinePanel.ACCOUNTS.label, nav::popBackStack) {
                            AccountsScreen(viewModel(factory = graph.factory), pagePadding(header = true), system::login, site)
                        }
                    }
                    composable<CloudTasksRoute> {
                        FlowScreen("下载任务", nav::popBackStack) {
                            CloudTasksScreen(viewModel(factory = graph.factory), pagePadding(header = true))
                        }
                    }
                    setting<WebDavRoute>(MinePanel.DAV.label, nav) { WebDavScreen(viewModel(factory = graph.factory), it) }
                    setting<MediaServerRoute>(MinePanel.MEDIA.label, nav) { MediaServerScreen(viewModel(factory = graph.factory), it) }
                    setting<TranslationRoute>(MinePanel.TRANSLATION.label, nav) { TranslationScreen(viewModel(factory = graph.factory), it) }
                    setting<RulesRoute>(MinePanel.RULES.label, nav) { RulesScreen(viewModel(factory = graph.factory), it) }
                    setting<HistoryRoute>(MinePanel.HISTORY.label, nav) {
                        HistoryScreen(viewModel(factory = graph.factory), it,
                            open = { work -> nav.navigate(WorkDetailRoute(work)) }, exactSearch = nav::openExactSearch)
                    }
                    setting<BackupRoute>(MinePanel.BACKUP.label, nav) {
                        BackupScreen(viewModel(factory = graph.factory), it, system.exportBackup)
                    }
                    setting<ImageCacheRoute>(MinePanel.IMAGES.label, nav) { ImageCacheScreen(viewModel(factory = graph.factory), it) }
                    setting<ListsRoute>(MinePanel.LISTS.label, nav) { padding ->
                        ListsScreen(viewModel(factory = graph.factory), padding) { nav.navigate(CollectionRoute(it)) }
                    }
                    setting<DiagnosticsRoute>(MinePanel.DIAGNOSTICS.label, nav) {
                        DiagnosticsScreen(viewModel(factory = graph.factory), it, system.copy)
                    }
                        }
                    }
                }
            } else if (startup.error != null) {
                StatePlaceholder(Glyph.ERROR, "片库打开失败", Modifier.align(Alignment.Center).widthIn(max = 480.dp),
                    description = startup.error, primary = PlaceholderAction("重试", coordinator::initialize))
            }
        }, overlay = {
            val previewing = entry != null && previewHost.owner == entry?.id
            if (!previewing) SharedTextHost(coordinator, nav, entry)
            if (tab != null && !previewing) {
                val counts by graph.cloud.taskCounts.collectAsStateWithLifecycle(TaskCounts(0, 0))
                entry?.let { page ->
                    CompositionLocalProvider(LocalLifecycleOwner provides page) {
                        headers.Overlay(page.id) { localSearch ->
                            MainHeader(counts, search = { nav.navigate(SearchRoute) },
                                tasks = { nav.navigate(CloudTasksRoute()) }, settings = { nav.navigate(MineRoute) },
                                localSearch = localSearch)
                        }
                    }
                }
                if (!activeSelection) BottomBar(tab, nav::selectTab,
                    Modifier.align(Alignment.BottomCenter).testTag("main-dock"), scrolling)
            }
            if (!previewing) SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = when {
                    activeSelection -> selectionClearance
                    entry?.destination?.hasRoute<WorkDetailRoute>() == true -> 84.dp
                    tab != null -> MainDockClearance
                    else -> 15.dp
                }),
                snackbar = { GlassSnackbar(it) })
        })
    }
}

private fun NavBackStackEntry.tab(): DockTab? = when {
    destination.hasRoute<DiscoverRoute>() -> DockTab.DISCOVER
    destination.hasRoute<LibraryRoute>() -> DockTab.LIBRARY
    else -> null
}

private fun NavHostController.selectTab(tab: DockTab) {
    if (currentBackStackEntry?.tab() == tab) return
    val destination: Any = when (tab) {
        DockTab.DISCOVER -> DiscoverRoute
        DockTab.LIBRARY -> LibraryRoute
    }
    navigate(destination) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        restoreState = true
        launchSingleTop = true
    }
}

internal fun NavHostController.openDownloadTask(receipt: DownloadReceipt) {
    val target = receipt.target
    navigate(CloudTasksRoute(target.key, target.attemptId, target.legacyTime)) { launchSingleTop = true }
}

private fun NavHostController.openSettings(panel: MinePanel) {
    val route: Any = when (panel) {
        MinePanel.FOLLOW -> FollowRoute
        MinePanel.ACCOUNTS -> AccountsRoute()
        MinePanel.CLOUD -> CloudTasksRoute()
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
    composable<T> { FlowScreen(title, nav::popBackStack) { content(pagePadding(header = true)) } }
}

private val headerHeight = 52.dp

private val selectionClearance: Dp
    @Composable get() = with(LocalDensity.current) { 86.dp + 40.sp.toDp() }

@Composable
private fun pagePadding(header: Boolean = false, home: Boolean = false, selection: Boolean = false): PaddingValues = PaddingValues(
    start = 12.dp,
    end = 12.dp,
    top = if (home) WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding()
        else WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + if (header) headerHeight else 3.dp,
    bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + when {
        selection -> selectionClearance
        home -> MainDockClearance
        else -> 16.dp
    },
)

@Composable
private fun FlowScreen(title: String, back: () -> Boolean, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize()) {
        content()
        Surface(color = jhsPalette.canvas) {
            Row(Modifier.fillMaxWidth().statusBarsPadding().height(headerHeight).padding(end = JhsSpace.md),
                verticalAlignment = Alignment.CenterVertically) {
                IconAction(Glyph.BACK, "返回", { back() }, color = jhsPalette.tint)
                Text(title, color = jhsPalette.text, style = MaterialTheme.typography.headlineSmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

private data class WorkInteractions(
    val selected: Set<String>,
    val selecting: Boolean,
    val open: (Work) -> Unit,
    val more: (Work) -> Unit,
    val actor: (Actor) -> Unit,
    val rate: (Work) -> Unit,
    val membership: (Work) -> Unit,
    val resource: (Work, DetailAction) -> Unit,
)

@Composable
internal fun cardTitles(
    titles: CardTitlesViewModel, preferences: Preferences, exposed: Boolean, snackbar: SnackbarHostState,
    configure: () -> Unit,
): CardTitles? {
    if (!preferences.translate) return null
    val version = titles.version.collectAsStateWithLifecycle().value
    val failure by titles.failure.collectAsStateWithLifecycle()
    // Use one notice per page visit. A manual retry can surface one new failure with a
    // direct link to settings. Scrolling through more failed cards doesn't queue notices.
    var dismissed by remember(titles, version) { mutableStateOf(false) }
    var retried by remember(titles, version) { mutableStateOf(false) }
    if (!exposed) return null
    val issue = failure
    if (!dismissed && issue != null) LaunchedEffect(titles, version, retried) {
        val settings = issue.problem.configure || retried
        val result = snackbar.showSnackbar(issue.message.orEmpty(),
            if (settings) "翻译设置" else "重试翻译", duration = SnackbarDuration.Short)
        if (result != SnackbarResult.ActionPerformed) dismissed = true
        else if (settings) configure()
        else {
            retried = true
            titles.retry()
        }
    }
    val bind = remember(titles, version) {
        { title: String, display: (String) -> Unit -> titles.bind(title, version, display) }
    }
    return remember(bind, preferences.showOriginalTitle) { CardTitles(preferences.showOriginalTitle, bind) }
}

internal fun libraryDetailTarget(row: Work, cards: Map<Work, Work>): Work =
    if (row.source.online) cards[row] ?: row else row

@Composable
private fun WorkChrome(
    graph: AppGraph, entry: NavBackStackEntry, actions: WorkActions, visible: List<Work>, selectedPages: MutableMap<String, Boolean>,
    nav: NavHostController, preferences: Preferences, system: SystemActions, query: LibraryQuery? = null,
    cards: Map<Work, Work> = emptyMap(),
    content: @Composable (WorkInteractions) -> Unit,
) {
    val selected by actions.selection.collectAsStateWithLifecycle()
    val busy by actions.busy.collectAsStateWithLifecycle()
    val collections by graph.library.collections.collectAsStateWithLifecycle(emptyMap())
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycle == Lifecycle.State.RESUMED
    val titles: CardTitlesViewModel = viewModel(factory = graph.factory)
    val serverVersion by graph.mediaBadges.version.collectAsStateWithLifecycle()
    val badges = remember(graph, serverVersion) {
        val revision = serverVersion
        MediaBadgeLookup { number -> graph.mediaBadges.contains(number, revision) }
    }
    var quick by remember { mutableStateOf<Work?>(null) }
    var preview by remember { mutableStateOf<Work?>(null) }
    var edit by remember { mutableStateOf<EditSheet?>(null) }
    val resources: ResourceViewModel = viewModel(factory = graph.factory)
    // A pause can arrive after the tap but before the media panel has entered composition.
    LifecycleResumeEffect(resources) {
        onPauseOrDispose { if (resources.state.value?.request?.action == DetailAction.MEDIA) resources.close() }
    }
    val resourceState by resources.state.collectAsStateWithLifecycle()
    val resource = resourceState?.request
    val criteria = query?.selectionQuery()
    val active = selected.active && selected.query == criteria
    LaunchedEffect(actions, criteria, visible) {
        actions.showPage(criteria, visible)
        if (edit is EditSheet.Batch && !actions.selection.value.active) edit = null
    }
    LaunchedEffect(actions, criteria, active, foreground) {
        if (foreground && active && criteria != null) actions.observeSelection(criteria)
    }
    SideEffect { selectedPages[entry.id] = active }
    DisposableEffect(entry.id) { onDispose { selectedPages.remove(entry.id) } }
    BackHandler(foreground && active && edit == null && quick == null && preview == null && resource == null) { actions.clear() }
    val interaction = WorkInteractions(
        remember(selected, visible, active) { if (active) selected.selectedKeys(visible) else emptySet() }, active,
        open = { if (active) actions.toggle(it) else nav.navigate(WorkDetailRoute(libraryDetailTarget(it, cards))) },
        more = { if (active) actions.toggle(it) else quick = it },
        actor = { actions.clear(); nav.navigate(ActorDetailRoute(it)) },
        rate = { edit = EditSheet.Rating(it) },
        membership = { edit = EditSheet.Membership(listOf(it)) },
        resource = { work, action ->
            if (entry.lifecycle.currentState == Lifecycle.State.RESUMED) resources.open(ResourceRequest(work, action))
        },
    )
    Box(Modifier.fillMaxSize()) {
        val exposed = foreground && quick == null && edit == null && preview == null && resource == null
        CompositionLocalProvider(
            LocalWorkSelection provides actions::toggle,
            LocalCardTitles provides cardTitles(titles, preferences, exposed, LocalPreviewHost.current.snackbar) {
                nav.navigate(TranslationRoute)
            },
            LocalMediaBadgeLookup provides badges.takeIf { exposed },
        ) {
            Box(Modifier.fillMaxSize().suspendPageInput(preview != null)) { content(interaction) }
        }
        if (foreground && active) Box(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding()
            .padding(horizontal = 18.dp, vertical = 10.dp).widthIn(max = 520.dp)) {
            WorkSelectionBar(selected, actions, visible, busy, system.copy) { edit = it }
        }
        quick?.let { seed ->
            val item = visible.firstOrNull { it.key == seed.key } ?: seed
            CompositionLocalProvider(LocalMediaBadgeLookup provides badges.takeIf { foreground }) {
                QuickSheet(item, { quick = null }, system.copy,
                    edit = { quick = null; actions.edit(listOf(item), it) },
                    options = { quick = null; edit = it },
                    select = { if (item.eligible) actions.toggle(item); quick = null },
                    resource = { action ->
                        if (quick === seed && entry.lifecycle.currentState == Lifecycle.State.RESUMED) {
                            quick = null
                            if (action == DetailAction.LONG) preview = item
                            else resources.open(ResourceRequest(item, action, item.source.online && action.needsCatalogDetail))
                        }
                    })
            }
        }
        preview?.let { seed ->
            val host = LocalPreviewHost.current
            DisposableEffect(entry, host) {
                host.owner = entry.id
                onDispose { if (host.owner == entry.id) host.owner = null }
            }
            // Keep observing the work even when the new flag removes it from the current filter.
            val overlay = remember(seed) { graph.library.observeOverlay(listOf(seed), hideBlocked = false) }
            val works by overlay.collectAsStateWithLifecycle(listOf(seed), minActiveState = Lifecycle.State.RESUMED)
            val item = works.singleOrNull() ?: seed
            val downloads by graph.cloud.downloads.collectAsStateWithLifecycle(emptyList(), minActiveState = Lifecycle.State.RESUMED)
            val sessions = graph.catalog.sessionVersions
            val initial = remember(seed) { sessions.value }
            fun activePreview() = preview === seed && entry.lifecycle.currentState == Lifecycle.State.RESUMED &&
                sessions.value == initial && resources.state.value == null
            LaunchedEffect(seed, sessions) {
                sessions.first { it != initial }
                if (preview === seed) {
                    resources.close()
                    preview = null
                }
            }
            LifecycleResumeEffect(seed) {
                onPauseOrDispose { if (preview === seed) resources.close() }
            }
            CompositionLocalProvider(LocalMediaBadgeLookup provides badges.takeIf { foreground }) {
                QuickLongPreview(item, preferences, graph.library.sheetPolicy, graph.sheets,
                    foreground, downloads, resource != null, host.snackbar,
                    favorite = { enabled ->
                        if (activePreview()) actions.edit(listOf(item), WorkEdit.Flag(Status.FAVORITE, enabled)).join()
                    },
                    resource = { action ->
                        if (activePreview()) resources.open(ResourceRequest(item, action, item.source.online && action.needsCatalogDetail))
                    },
                    openTask = { receipt ->
                        if (activePreview()) {
                            preview = null
                            nav.openDownloadTask(receipt)
                        }
                    },
                    dismiss = { if (activePreview()) preview = null })
            }
        }
        edit?.let { sheet ->
            WorkEditSheet(sheet, collections, { edit = null }, create = { works, name ->
                actions.createAndJoin(works, name)
                edit = null
            }, commit = { batch, change ->
                if (edit === sheet && entry.lifecycle.currentState == Lifecycle.State.RESUMED) {
                    actions.commit(batch, change)
                    edit = null
                }
            }) { works, change ->
                actions.edit(works, change)
                edit = null
            }
        }
        resourceState?.let { state ->
            val viewTask: (DownloadReceipt) -> Unit = { receipt ->
                if (entry.lifecycle.currentState == Lifecycle.State.RESUMED && resources.state.value?.request === state.request) {
                    resources.close()
                    nav.openDownloadTask(receipt)
                }
            }
            if (state.request.action == DetailAction.MAGNETS) {
                QuickOfflineSheet(state, { event ->
                    if (resources.state.value?.request === state.request) resources.onEvent(event)
                }, system.copy, system::login, dismiss = {
                    if (resources.state.value?.request === state.request) resources.close()
                }, viewTask = viewTask)
            } else ResourceScreen(state.request, resources, system.login, system.external, system.exportSubtitle, system.copy,
                resources::close, viewTask = viewTask)
        }
    }
}
