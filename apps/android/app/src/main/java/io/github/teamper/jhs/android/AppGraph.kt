package io.github.teamper.jhs.android

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.navigation.toRoute
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.disk.directory
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import io.github.teamper.jhs.cloud.CloudOperations
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.detail.ActorDetailViewModel
import io.github.teamper.jhs.detail.DetailViewModel
import io.github.teamper.jhs.detail.ListWorksViewModel
import io.github.teamper.jhs.detail.ResourceViewModel
import io.github.teamper.jhs.detail.SheetLoader
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.discover.DiscoverViewModel
import io.github.teamper.jhs.discover.SearchViewModel
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.follow.FollowViewModel
import io.github.teamper.jhs.library.LibraryViewModel
import io.github.teamper.jhs.mine.*
import io.github.teamper.jhs.model.PortableData
import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JavDbAppClient
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject

internal fun imageReferer(host: String): String? = when {
    host == "javdb.com" || host.endsWith(".javdb.com") ||
        host == "jdbstatic.com" || host.endsWith(".jdbstatic.com") -> "https://javdb.com/"
    host == "123av.com" || host.endsWith(".123av.com") ||
        host == "123av.me" || host.endsWith(".123av.me") -> "https://123av.com/"
    else -> null
}

class JhsApplication : Application(), SingletonImageLoader.Factory {
    internal val graph by lazy { AppGraph(this) }
    internal val diagnostics by lazy {
        DiagnosticsLogger(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, filesDir.resolve("diagnostics.json"))
    }

    override fun onCreate() {
        super.onCreate()
        val logger = diagnostics
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        if (previous != null) Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try { logger.fatal(error) } finally { previous.uncaughtException(thread, error) }
        }
        if (Build.VERSION.SDK_INT >= 30) CoroutineScope(Dispatchers.IO).launch {
            try {
                getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(packageName, 0, 16)
                    .firstOrNull { it.processName == packageName && it.reason in setOf(
                        ApplicationExitInfo.REASON_SIGNALED, ApplicationExitInfo.REASON_LOW_MEMORY,
                        ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE,
                        ApplicationExitInfo.REASON_ANR, ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
                        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE,
                    ) }?.let { logger.processExit(it.timestamp, it.reason) }
            } catch (_: Exception) { /* Some devices do not provide exit history. */ }
        }
    }

    override fun newImageLoader(context: Context): ImageLoader = ImageLoader.Builder(context)
        .memoryCache { MemoryCache.Builder().maxSizePercent(context, .18).build() }
        .diskCache {
            DiskCache.Builder()
                .directory(context.cacheDir.resolve("coil3_disk_cache"))
                .maxSizeBytes(128L * 1024 * 1024)
                .build()
        }
        .crossfade(160)
        .components {
            add(OkHttpNetworkFetcherFactory(callFactory = {
                graph.http.imageClient(ProviderParser::mediaAllowed) { imageReferer(it.host) }
            }))
        }.build()
}

internal class AppGraph(val application: JhsApplication) {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val dataStore = openPreferences(application, CoroutineScope(SupervisorJob() + Dispatchers.IO))
    private val startup = Mutex()
    private var ready = false
    private val messages = Channel<Notice>(Channel.BUFFERED)
    val notices = messages.receiveAsFlow()
    val factory = JhsViewModelFactory(this)

    val diagnostics = application.diagnostics
    val http = JhsHttp(diagnostics = diagnostics)
    internal val store = LibraryStore(LibraryDatabase.open(application))
    private val receipts = ReceiptDatabase.open(application).receipts()
    private val credentials = JhsDeviceStore(application)
    private val state = StateService(store)
    private val backup = PortableBackupService(store)
    private val migration = LegacyMigration(store, receipts, credentials)
    private val preferencesStore = DataStorePreferencesRepository(dataStore)
    private val syncStore = DefaultSyncRepository(application, store, credentials, backup,
        WebDavSyncService(store, backup, http, application.filesDir.resolve("webdav"), diagnostics), dataStore, diagnostics)

    private val javDbSite = JavDbActions(http)
    val links = JavDbLinkStore(dataStore, javDbSite.reader.generation, latest = { item ->
        val local = item.number?.let { store.remoteCandidates(it).singleOrNull() }
        local?.takeIf { it.eligible && !it.ratingOnly && (!JavDbTabs.supports(it) || it.id == item.id) }
            ?.let { item.copy(flags = it.flags, personalRating = it.personalRating) }
    }, send = javDbSite::changeReview)
    val javDbImport = JavDbLibraryImport(javDbSite.reader, links, state)
    private val roomLibrary = RoomLibraryRepository(store, state, links)
    val library: HistoryLibrary = roomLibrary
    val javdb: JavDbRepository = LinkedJavDbRepository(javDbSite, links, roomLibrary::acceptJavDbMark)
    private val appReads = JavDbAppClient(http, credentials)
    private val appReadsEnabled = store.observeDomain("setting").map(::javDbAppEnabled)
        .stateIn(appScope, SharingStarted.Eagerly, null)
    val catalog: CatalogRepository = NetworkCatalogRepository(CatalogService(http, diagnostics), library::observeOverlay,
        cache = CatalogCache({ application.cacheDir.resolve("catalog_cache") }),
        libraryCache = LibraryMetadataCache({ application.cacheDir.resolve("library_cards_v1.jsonl") }),
        appRouter = JavDbReadRouter(appReads, enabled = { appReadsEnabled.filterNotNull().first() }, invalidate = appReads::invalidate))

    init {
        appScope.launch {
            try {
                appReadsEnabled.filterNotNull().drop(1).collect { catalog.invalidateSession("javdb") }
            } finally {
                appReads.close()
            }
        }
    }

    val follow: FollowRepository = RoomFollowRepository(store, state, library, catalog, appScope, javDb = javDbSite)
    val followReads = DataStoreFollowReads(dataStore) { store.domain("favorite_actresses") }
    val preferences: PreferencesRepository = preferencesStore
    val libraryShelves = LibraryShelfStore(dataStore)
    val libraryMetadata = LibraryMetadataEnricher(catalog, appScope, diagnostics)
    val sync: SyncRepository = syncStore
    private val verificationSchedule by lazy { CloudVerificationSchedule(application) }
    val cloud: CloudRepository = CloudOperations(http, credentials, receipts, store, diagnostics,
        autoMark = { preferences.values.first().markCompleted },
        renameTemplate = { preferences.values.first().takeIf { it.autoRename115 }?.renameTemplate115 },
        enqueueVerification = { verificationSchedule.enqueue(newSubmission = true) },
        markDownloaded = { work -> state.edit(listOf(work), WorkEdit.Flag(io.github.teamper.jhs.model.Status.DOWNLOADED, true)) })
    val media: MediaRepository = MediaService(http)
    val sheets by lazy { SheetLoader(application.cacheDir, media, http) }
    val overview = ConnectionOverview(links, javdb, cloud, sync).states
        .stateIn(appScope, SharingStarted.WhileSubscribed(), emptyMap())
    val connections = EncryptedConnectionSettings(credentials, TitleTranslationService(http), appScope)
    val mediaBadges = MediaLibraryBadges(appScope, connections.serverVersion, connections::serverConfig, media::searchServer)
    val webDavSchedule by lazy { WebDavWorkSchedule(application) }
    val one115Schedule by lazy { One115WorkSchedule(application) }
    val playbackClient by lazy { http.mediaClient(ProviderParser::mediaAllowed) }

    fun notify(notice: Notice) {
        if (messages.trySend(notice).isFailure) notice.link?.let { links.release(it.first) }
    }

    suspend fun clearSession(site: String) {
        catalog.clearCache(site)
        http.clear(site)
        if (site == "javdb") links.detach()
        if (site == "one115") one115Sync.onAccountChanged()
        if (site == "pan123") withContext(Dispatchers.IO) { cloud.saveToken(null) }
        catalog.invalidateSession(site)
    }

    suspend fun observeForeground() = coroutineScope {
        launch { cloud.monitor() }
        launch {
            one115Sync.status.map { it.enabled }.distinctUntilChanged().collectLatest { enabled ->
                one115Schedule.update(enabled)
                if (enabled && one115Sync.hasPendingChanges()) one115Schedule.enqueuePending()
            }
        }
        combine(preferences.values.map { it.autoDav }.distinctUntilChanged(), sync.configurationChanges, ::Pair)
            .collectLatest { (enabled) ->
                webDavSchedule.update(enabled)
                if (enabled && sync.hasPendingAutomaticChanges()) webDavSchedule.enqueuePending()
            }
    }

    fun imageCacheModel() = ImageCacheViewModel(diskBytes = {
        withContext(Dispatchers.IO) { SingletonImageLoader.get(application).diskCache?.size ?: 0L }
    }, clearCache = {
        withContext(Dispatchers.IO) {
            val loader = SingletonImageLoader.get(application)
            loader.diskCache?.clear()
            loader.memoryCache?.clear()
            SheetLoader.clearOrphans(application.cacheDir)
        }
        catalog.clearCache()
    })

    suspend fun initialize() {
        startup.withLock {
            if (ready) return
            withContext(Dispatchers.IO) { SheetLoader.clearOrphans(application.cacheDir) }
            if (BuildConfig.V28_UPGRADE) {
                migration.run(application)
                preferencesStore.importV28(store.domain("setting").objectValue())
            }
            PortableData.version(buildJsonObject { store.domain("data_version")?.let { put("data_version", it) } })
            store.refreshJavDbIndexes()
            preferences.values.first()
            followReads.initialize()
            syncStore.recoverInterruptedStatus()
            cloud.recoverAcceptedEffects()
            if (cloud.downloads.first().any { it.queued }) verificationSchedule.enqueue(newSubmission = false)
            ready = true
        }
    }
}

internal class JhsViewModelFactory(private val graph: AppGraph) : ViewModelProvider.Factory {
    override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
        val saved by lazy { extras.createSavedStateHandle() }
        val value = with(graph) {
            when (modelClass) {
                AppCoordinator::class.java -> AppCoordinator(graph, saved)
                SubtitleExportViewModel::class.java -> SubtitleExportViewModel(application, saved)
                DiscoverViewModel::class.java -> DiscoverViewModel(saved, catalog, library, follow, preferences, ::notify, followReads)
                SearchViewModel::class.java -> SearchViewModel(saved, catalog, library, preferences, ::notify,
                    followed = follow.actors, initialNumber = saved["exactNumber"])
                LibraryViewModel::class.java -> LibraryViewModel(saved, library, preferences, ::notify, libraryShelves, libraryMetadata)
                FollowViewModel::class.java -> FollowViewModel(saved, follow, library, preferences, ::notify)
                DetailViewModel::class.java -> DetailViewModel(saved.toRoute<WorkDetailRoute>().seed(), catalog, library,
                    preferences, connections, ::notify, media::magnets, cloud::submit, sheets::load, cloud.downloads, links, follow)
                ListWorksViewModel::class.java -> ListWorksViewModel(saved.toRoute<ListWorksRoute>().id, catalog, library, preferences, ::notify)
                ActorDetailViewModel::class.java -> ActorDetailViewModel(saved.toRoute<ActorDetailRoute>().seed(),
                    catalog, follow, library, preferences, ::notify)
                ResourceViewModel::class.java -> ResourceViewModel(catalog, mediaBadges, media, cloud, javdb, playbackClient, library.offlinePolicy)
                CardTitlesViewModel::class.java -> CardTitlesViewModel(connections)
                MineViewModel::class.java -> MineViewModel(preferences, library, follow, sync)
                One115SyncViewModel::class.java -> One115SyncViewModel(one115Sync)
                AccountsViewModel::class.java -> AccountsViewModel(javdb, cloud, links, ::clearSession, javDbImport, overview.value, follow)
                CloudTasksViewModel::class.java -> CloudTasksViewModel(cloud, saved.toRoute<CloudTasksRoute>().target(), catalog.sessionVersions)
                WebDavViewModel::class.java -> WebDavViewModel(sync, preferences, webDavSchedule::update)
                MediaServerViewModel::class.java -> MediaServerViewModel(connections, media)
                RulesViewModel::class.java -> RulesViewModel(library)
                HistoryViewModel::class.java -> HistoryViewModel(library, cloud, saved)
                BackupViewModel::class.java -> BackupViewModel(sync)
                ImageCacheViewModel::class.java -> imageCacheModel()
                ListsViewModel::class.java -> ListsViewModel(library)
                TranslationViewModel::class.java -> TranslationViewModel(connections)
                DiagnosticsViewModel::class.java -> DiagnosticsViewModel(diagnostics)
                else -> error("Unregistered ViewModel " + modelClass.name)
            }
        }
        return requireNotNull(modelClass.cast(value))
    }
}
