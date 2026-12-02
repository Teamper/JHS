package io.github.teamper.jhs.android

import android.app.Application
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import io.github.teamper.jhs.cloud.CloudOperations
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.model.PortableData
import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.sync.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject

class JhsApplication : Application(), SingletonImageLoader.Factory {
    internal val graph by lazy { AppGraph(this) }

    override fun newImageLoader(context: Context): ImageLoader = ImageLoader.Builder(context)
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

internal class AppGraph(private val application: Application) {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val dataStore = openPreferences(application, CoroutineScope(SupervisorJob() + Dispatchers.IO))
    private val startup = Mutex()
    private var ready = false

    val http = JhsHttp()
    internal val store = LibraryStore(LibraryDatabase.open(application))
    private val receipts = ReceiptDatabase.open(application).receipts()
    private val credentials = JhsDeviceStore(application)
    private val state = StateService(store)
    private val backup = PortableBackupService(store)
    private val migration = LegacyMigration(store, receipts, credentials)
    private val preferencesStore = DataStorePreferencesRepository(dataStore)
    private val syncStore = DefaultSyncRepository(application, store, credentials, backup,
        WebDavSyncService(store, backup, http), dataStore)

    val library: LibraryRepository = RoomLibraryRepository(store, state)
    val catalog: CatalogRepository = NetworkCatalogRepository(CatalogService(http), library::observeOverlay)
    val follow: FollowRepository = RoomFollowRepository(store, state, library, catalog, appScope)
    val preferences: PreferencesRepository = preferencesStore
    val sync: SyncRepository = syncStore
    val cloud: CloudRepository = CloudOperations(http, credentials, receipts, store)
    val media: MediaRepository = MediaService(http)
    val javdb: JavDbRepository = JavDbActions(http)
    val connections: ConnectionSettings = EncryptedConnectionSettings(credentials, TitleTranslationService(http), appScope)
    val webDavSchedule by lazy { WebDavWorkSchedule(application) }
    val playbackClient by lazy { http.mediaClient(ProviderParser::mediaAllowed) }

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
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        require(modelClass == JhsViewModel::class.java)
        return requireNotNull(modelClass.cast(JhsViewModel(graph)))
    }
}
