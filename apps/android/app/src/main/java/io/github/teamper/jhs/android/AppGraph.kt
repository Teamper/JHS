package io.github.teamper.jhs.android

import android.app.Application
import android.content.Context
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
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.detail.ActorDetailViewModel
import io.github.teamper.jhs.detail.DetailViewModel
import io.github.teamper.jhs.detail.ResourceViewModel
import io.github.teamper.jhs.discover.DiscoverViewModel
import io.github.teamper.jhs.discover.SearchViewModel
import io.github.teamper.jhs.feature.common.CardTitlesViewModel
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.follow.FollowViewModel
import io.github.teamper.jhs.library.LibraryViewModel
import io.github.teamper.jhs.mine.*
import io.github.teamper.jhs.model.PortableData
import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject

class JhsApplication : Application(), SingletonImageLoader.Factory {
    internal val graph by lazy { AppGraph(this) }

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
                graph.http.imageClient(ProviderParser::mediaAllowed) { url ->
                    val host = url.host
                    when {
                        host == "javdb.com" || host.endsWith(".jdbstatic.com") -> "https://javdb.com/"
                        host == "123av.com" || host.endsWith(".123av.me") -> "https://123av.com/"
                        else -> null
                    }
                }
            }))
        }.build()
}

internal class AppGraph(val application: Application) {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val dataStore = openPreferences(application, CoroutineScope(SupervisorJob() + Dispatchers.IO))
    private val startup = Mutex()
    private var ready = false
    private val messages = Channel<Notice>(Channel.BUFFERED)
    val notices = messages.receiveAsFlow()
    val factory = JhsViewModelFactory(this)

    val diagnostics = DiagnosticsLogger()
    val http = JhsHttp(diagnostics = diagnostics)
    internal val store = LibraryStore(LibraryDatabase.open(application))
    private val receipts = ReceiptDatabase.open(application).receipts()
    private val credentials = JhsDeviceStore(application)
    private val state = StateService(store)
    private val backup = PortableBackupService(store)
    private val migration = LegacyMigration(store, receipts, credentials)
    private val preferencesStore = DataStorePreferencesRepository(dataStore)
    private val syncStore = DefaultSyncRepository(application, store, credentials, backup,
        WebDavSyncService(store, backup, http), dataStore, diagnostics)

    val library: LibraryRepository = RoomLibraryRepository(store, state)
    val catalog: CatalogRepository = NetworkCatalogRepository(CatalogService(http, diagnostics), library::observeOverlay)
    val follow: FollowRepository = RoomFollowRepository(store, state, library, catalog, appScope)
    val preferences: PreferencesRepository = preferencesStore
    val sync: SyncRepository = syncStore
    val cloud: CloudRepository = CloudOperations(http, credentials, receipts, store, diagnostics)
    val media: MediaRepository = MediaService(http)
    val javdb: JavDbRepository = JavDbActions(http)
    val connections: ConnectionSettings = EncryptedConnectionSettings(credentials, TitleTranslationService(http), appScope)
    val webDavSchedule by lazy { WebDavWorkSchedule(application) }
    val playbackClient by lazy { http.mediaClient(ProviderParser::mediaAllowed) }

    fun notify(notice: Notice) { messages.trySend(notice) }

    suspend fun clearSession(site: String) {
        http.clear(site)
        if (site == "pan123") withContext(Dispatchers.IO) { cloud.saveToken(null) }
        catalog.invalidateSession(site)
    }

    suspend fun observeForeground() {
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
        }
    })

    suspend fun initialize() {
        startup.withLock {
            if (ready) return
            if (BuildConfig.V28_UPGRADE) {
                migration.run(application)
                preferencesStore.importV28(store.domain("setting").objectValue())
            }
            PortableData.version(buildJsonObject { store.domain("data_version")?.let { put("data_version", it) } })
            preferences.values.first()
            syncStore.recoverInterruptedStatus()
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
                DiscoverViewModel::class.java -> DiscoverViewModel(saved, catalog, library, preferences, ::notify)
                SearchViewModel::class.java -> SearchViewModel(Source.valueOf(saved.toRoute<SearchRoute>().source),
                    saved, catalog, library, preferences, ::notify)
                LibraryViewModel::class.java -> LibraryViewModel(saved, library, preferences, ::notify)
                FollowViewModel::class.java -> FollowViewModel(saved, follow, library, preferences, ::notify)
                DetailViewModel::class.java -> DetailViewModel(saved.toRoute<WorkDetailRoute>().seed(), catalog, library,
                    preferences, connections, ::notify, media::magnets, cloud::submit)
                ActorDetailViewModel::class.java -> ActorDetailViewModel(saved.toRoute<ActorDetailRoute>().seed(),
                    catalog, follow, library, preferences, ::notify)
                ResourceViewModel::class.java -> ResourceViewModel(catalog, library, connections, media, cloud, javdb, playbackClient)
                CardTitlesViewModel::class.java -> CardTitlesViewModel(connections)
                MineViewModel::class.java -> MineViewModel(preferences, library, follow, sync, webDavSchedule::update)
                AccountsViewModel::class.java -> AccountsViewModel(javdb, cloud, ::clearSession)
                CloudTasksViewModel::class.java -> CloudTasksViewModel(cloud)
                WebDavViewModel::class.java -> WebDavViewModel(sync, preferences, webDavSchedule::update)
                MediaServerViewModel::class.java -> MediaServerViewModel(connections, media)
                RulesViewModel::class.java -> RulesViewModel(library)
                HistoryViewModel::class.java -> HistoryViewModel(library)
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
