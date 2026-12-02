package io.github.teamper.jhs.android

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import io.github.teamper.jhs.database.*
import io.github.teamper.jhs.design.*
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.follow.FollowAction
import io.github.teamper.jhs.mine.Preferences
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.*
import io.github.teamper.jhs.session.JhsHttp
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.*
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

class JhsApplication : Application(), SingletonImageLoader.Factory {
    val workspace by lazy { Workspace(this) }

    override fun newImageLoader(context: Context): ImageLoader = ImageLoader.Builder(context)
        .components {
            add(OkHttpNetworkFetcherFactory(callFactory = {
                workspace.http.imageClient(ProviderParser::mediaAllowed) { url ->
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

class Workspace(val context: Context) {
    val http = JhsHttp()
    val library = LibraryStore(LibraryDatabase.open(context))
    private val receiptStore = ReceiptDatabase.open(context).receipts()
    val credential = JhsDeviceStore(context)
    val state = StateService(library)
    val backup = PortableBackupService(library)
    val dav = WebDavSyncService(library, backup, http)
    val catalog = CatalogService(http)
    val media = MediaService(http)
    val translator = TitleTranslationService(http)
    val javdb = JavDbActions(http)
    val cloud = CloudOperations(http, credential, receiptStore, library)
    val migration = LegacyMigration(library, receiptStore, credential)

    suspend fun importFrom(uri: Uri): Int = withContext(Dispatchers.IO) {
        val stream = context.contentResolver.openInputStream(uri) ?: error("无法读取备份文件。")
        val bytes = stream.use { input ->
            val out = ByteArrayOutputStream()
            val chunk = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(chunk)
                if (read < 0) break
                require(out.size() + read <= 64 * 1024 * 1024) { "备份文件过大。" }
                out.write(chunk, 0, read)
            }
            out.toByteArray()
        }
        backup.import(bytes.decodeToString(throwOnInvalidSequence = true))
    }

    suspend fun davProfile(): WebDavProfile? = withContext(Dispatchers.IO) {
        val saved = credential.get("jhs-native-dav-config")?.let(Json::parseToJsonElement).objectValue()
        if (saved.isNotEmpty()) return@withContext WebDavProfile.from(saved.string("url").orEmpty(), saved.string("username").orEmpty(), saved.string("password").orEmpty())
        val explicit = credential.readCompatible("jhs_webdav_shared_profile_v1")
        val candidates = if (explicit == null) credential.keys().filter { it.startsWith("jhs_webdav_profile_candidate_v1:") }
            .mapNotNull(credential::readCompatible).filter(String::isNotBlank) else listOf(explicit).filter(String::isNotBlank)
        val profiles = candidates.map {
            val value = Json.parseToJsonElement(it).objectValue()
            require(value.number("schema") == 1L)
            value["profile"].objectValue()
        }.distinct()
        require(profiles.size <= 1) { "发现多份旧 WebDAV 连接，请重新保存所用连接。" }
        if (profiles.size == 1) {
            val connection = profiles.single()
            val endpoint = connection.string("url")?.takeIf(String::isNotBlank) ?: return@withContext null
            return@withContext WebDavProfile.from(endpoint, connection.string("username").orEmpty(), connection.string("password").orEmpty())
        }
        if (explicit != null) return@withContext null
        val settings = library.domain("setting").objectValue()
        val url = settings.string("webDavUrl")?.takeIf(String::isNotBlank) ?: return@withContext null
        val username = settings.string("webDavUsername").orEmpty()
        val password = credential.get(LegacyMigration.DAV_PASSWORD)?.let(Json::parseToJsonElement).stringValue()
            ?: credential.readCompatible("jhs_webdav_password").orEmpty()
        WebDavProfile.from(url, username, password)
    }

    suspend fun storeDav(profile: WebDavProfile) = withContext(Dispatchers.IO) {
        credential.set("jhs-native-dav-config", buildJsonObject {
            put("url", profile.url.toString()); put("username", profile.username); put("password", profile.password)
        }.toString())
    }

    suspend fun serverConfig(kind: String): Pair<String, String>? = withContext(Dispatchers.IO) {
        val data = credential.get("jhs-native-media-$kind")?.let(Json::parseToJsonElement).objectValue()
        val url = data.string("url") ?: return@withContext null
        url to data.string("key").orEmpty()
    }

    suspend fun saveServer(kind: String, url: String, key: String) = withContext(Dispatchers.IO) {
        credential.set("jhs-native-media-$kind", buildJsonObject { put("url", url); put("key", key) }.toString())
    }

    suspend fun translationProfiles(): List<TranslationProfile> = withContext(Dispatchers.IO) {
        val stored = credential.get(TRANSLATION_KEY)?.let(Json::parseToJsonElement).arrayValue().mapNotNull { value ->
            val item = value.objectValue()
            val provider = TranslationProvider.entries.firstOrNull { it.name == item.string("provider") } ?: return@mapNotNull null
            TranslationProfile(provider, item.bool("enabled"), item.string("endpoint") ?: provider.endpoint,
                item.string("model") ?: provider.model, item.string("key").orEmpty())
        }.distinctBy(TranslationProfile::provider)
        val missing = TranslationProvider.entries.filter { provider -> stored.none { it.provider == provider } }
        stored + missing.map { TranslationProfile(it) }
    }

    suspend fun storeTranslation(profiles: List<TranslationProfile>) = withContext(Dispatchers.IO) {
        val normalized = profiles.map(TranslationProfile::normalized)
        credential.set(TRANSLATION_KEY, JsonArray(normalized.map { profile ->
            buildJsonObject {
                put("provider", profile.provider.name); put("enabled", profile.enabled)
                put("endpoint", profile.endpoint); put("model", profile.model); put("key", profile.apiKey)
            }
        }).toString())
    }

    private companion object { const val TRANSLATION_KEY = "jhs-native-translation-profiles" }
}

data class WorkspaceSummary(
    val recent: List<Work> = emptyList(),
    val actors: List<Actor> = emptyList(),
    val updates: List<FollowWork> = emptyList(),
    val collections: Map<String, String> = emptyMap(),
    val revision: Long = 0,
)
data class Notice(val message: String, val undo: String? = null)
data class DavSyncStatus(val at: Long = 0L, val result: String = "", val binding: String = "")

class JhsViewModel internal constructor(application: Application, private val preferences: SharedPreferences) : AndroidViewModel(application) {
    constructor(application: Application) : this(application, application.getSharedPreferences("jhs-native-preferences", Context.MODE_PRIVATE))

    val workspace = (application as JhsApplication).workspace
    private val _preference = MutableStateFlow(Preferences(
        readEnum("theme", ThemeMode.SYSTEM), readEnum("accent", AccentMode.INDIGO), readEnum("glass", GlassMode.AUTO),
        preferences.getBoolean("compact", false), preferences.getBoolean("translate", false),
        preferences.getBoolean("autoPage", true), preferences.getBoolean("autoScan", false), preferences.getBoolean("privacy", false),
        preferences.getBoolean("showOriginalTitle", true), preferences.getBoolean("autoDav", false),
    ))
    val preference = _preference.asStateFlow()
    val summary = MutableStateFlow(WorkspaceSummary())
    val initialized = MutableStateFlow(false)
    val startError = MutableStateFlow<String?>(null)
    val scanning = MutableStateFlow(false)
    val scanFailures = MutableStateFlow<Map<String, String>>(emptyMap())
    val catalogSessionRevisions = MutableStateFlow<Map<String, Int>>(emptyMap())
    val translationRevision = MutableStateFlow(0)
    private val titleRequests = TitleRequests(viewModelScope) { title ->
        workspace.translator.translate(title, workspace.translationProfiles())
    }
    private val davRevision = MutableStateFlow(0)
    private val _davStatus = MutableStateFlow(DavSyncStatus(preferences.getLong("davLastAt", 0L),
        preferences.getString("davLastResult", "").orEmpty(), preferences.getString("davLastBinding", "").orEmpty()))
    val davStatus = _davStatus.asStateFlow()
    private val davMutex = Mutex()
    private val refreshMutex = Mutex()
    private val messages = Channel<Notice>(Channel.BUFFERED)
    val notices = messages.receiveAsFlow()
    var loginSite: String? = null

    init { initialize() }

    fun initialize() {
        startError.value = null
        viewModelScope.launch {
            try {
                if (BuildConfig.V28_UPGRADE) {
                    workspace.migration.run(workspace.context)
                    val old = workspace.library.domain("setting").objectValue()
                    val state = _preference.value
                    val legacyTheme = when (old.string("theme")) {
                        "dark" -> ThemeMode.DARK
                        "light" -> ThemeMode.LIGHT
                        else -> ThemeMode.SYSTEM
                    }
                    val next = state.copy(
                        theme = if (preferences.contains("theme")) state.theme else legacyTheme,
                        translate = if (preferences.contains("translate")) state.translate else old.bool("androidTranslateTitle"),
                        compact = if (preferences.contains("compact")) state.compact else old.string("androidCatalogLayout") in setOf("dense", "list"),
                    )
                    if (next != state) update(next)
                }
                PortableData.version(buildJsonObject {
                    workspace.library.domain("data_version")?.let { put("data_version", it) }
                })
                refresh()
                initialized.value = true
                if (_preference.value.autoScan) scan()
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { startError.value = error.message ?: "片库初始化失败。" }
        }
    }

    fun update(value: Preferences) {
        preferences.edit().putString("theme", value.theme.name).putString("accent", value.accent.name)
            .putString("glass", value.glass.name).putBoolean("compact", value.compact).putBoolean("translate", value.translate)
            .putBoolean("autoPage", value.autoPage).putBoolean("autoScan", value.autoScan).putBoolean("privacy", value.privacy)
            .putBoolean("showOriginalTitle", value.showOriginalTitle).putBoolean("autoDav", value.autoDav).apply()
        val changedAuto = !_preference.value.autoScan && value.autoScan
        _preference.value = value
        if (changedAuto && initialized.value) scan()
    }

    fun notify(message: String, undo: String? = null) { messages.trySend(Notice(message, undo)) }

    fun action(block: suspend () -> Unit) {
        viewModelScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(error.message ?: "操作失败，请重试。") }
        }
    }

    suspend fun project(works: List<Work>): List<Work> =
        if (works.isEmpty()) works else visible(augment(works))

    suspend fun actor(actor: Actor, page: Int) = workspace.catalog.actor(actor, page)

    suspend fun detail(seed: Work): Work = workspace.catalog.detail(seed)

    suspend fun translate(title: String, revision: Int, retry: Boolean): String = titleRequests.read(title, revision, retry)

    suspend fun saveTranslation(profiles: List<TranslationProfile>) {
        workspace.storeTranslation(profiles)
        translationRevision.value = titleRequests.reset()
    }

    suspend fun saveDav(profile: WebDavProfile) {
        workspace.storeDav(profile)
        davRevision.value++
    }

    suspend fun syncDav(profile: WebDavProfile): Int = davMutex.withLock { syncDavAndRecord(profile) }

    internal suspend fun runForegroundDav(
        service: WebDavSyncService = workspace.dav,
        loadProfile: suspend () -> WebDavProfile? = workspace::davProfile,
    ) {
        combine(initialized, preference.map { it.autoDav }.distinctUntilChanged(), davRevision) { ready, enabled, revision ->
            Triple(ready, enabled, revision)
        }
            .collectLatest { (ready, enabled, _) ->
                if (!ready || !enabled) return@collectLatest
                try {
                    val profile = loadProfile() ?: return@collectLatest
                    davMutex.withLock {
                        val last = davStatus.value
                        val elapsed = Instant.now().toEpochMilli() - last.at
                        val overdue = last.binding != profile.binding || elapsed !in 0L until 30L * 60 * 1000
                        if (overdue || service.hasPendingChanges(profile)) syncDavAndRecord(profile, service)
                    }
                } catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) {
                    // Sync failures are shown in the saved status. Invalid configurations issue no request.
                }
            }
    }

    private suspend fun syncDavAndRecord(profile: WebDavProfile, service: WebDavSyncService = workspace.dav): Int {
        val count = try { service.sync(profile) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            recordDav(profile, "同步失败")
            throw error
        }
        recordDav(profile, "同步完成，合入 $count 个远端快照")
        refresh()
        return count
    }

    private fun recordDav(profile: WebDavProfile, result: String) {
        val status = DavSyncStatus(Instant.now().toEpochMilli(), result, profile.binding)
        preferences.edit().putLong("davLastAt", status.at).putString("davLastResult", status.result)
            .putString("davLastBinding", status.binding).apply()
        _davStatus.value = status
    }

    suspend fun augment(works: List<Work>): List<Work> {
        val states = workspace.library.byNumbers(works.mapNotNull(Work::number))
        return works.map { work ->
            val saved = states[work.number]
            work.copy(flags = saved?.flags ?: 0, note = saved?.note.orEmpty(),
                personalRating = saved?.personalRating, collections = saved?.collections.orEmpty())
        }
    }

    private suspend fun visible(works: List<Work>): List<Work> {
        val rules = rules()
        val names = workspace.library.domain("blacklist").arrayValue().mapNotNull { it.objectValue().string("starId") }.toSet()
        return works.filter { work ->
            work.number !in rules.numbers && work.cast.none { it.key in names } &&
                rules.title.none { work.title.contains(it, ignoreCase = true) }
        }
    }

    fun recordVisit(work: Work) = action {
        if (work.url == null) return@action
        workspace.library.atomic {
            val recent = domain("jhs_native_recent").arrayValue()
            val next = work.portableFields()
            store("jhs_native_recent", JsonArray((listOf(next) + recent.filter { it.objectValue().string("url") != work.url }).take(12)))
        }
        refresh()
    }

    fun edit(works: List<Work>, edit: WorkEdit) = action {
        val id = workspace.state.edit(works, edit)
        if (id != null) {
            refresh()
            notify("已更新", id)
        }
    }

    suspend fun processFollow(work: Work, action: FollowAction) {
        val days = action.days
        val status = action.status
        val edit = when {
            days != null -> WorkEdit.Snooze(days)
            status != null -> WorkEdit.Flag(status, true)
            else -> WorkEdit.Dismiss
        }
        viewModelScope.async {
            val id = workspace.state.edit(listOf(work), edit)
            refresh()
            if (id != null) notify("已更新", id)
        }.await()
    }

    fun undo(id: String) = action { workspace.state.undo(id); refresh(); notify("已撤销") }

    fun follow(actor: Actor, enabled: Boolean) = action {
        workspace.state.follow(actor, enabled); refresh()
        notify(if (enabled) "已关注 ${actor.name}" else "已取消关注")
    }

    fun scan(retry: Actor? = null) {
        if (scanning.value || !initialized.value) return
        val actors = summary.value.actors.filter { it.source.online && (retry == null || it.key == retry.key) }
        if (actors.isEmpty()) return
        scanning.value = true
        action {
            try {
                val lastFailures = scanFailures.value.toMutableMap()
                var failures = 0
                for (actor in actors) {
                    try {
                        workspace.state.cacheNewVideos(actor, workspace.catalog.actor(actor, recent = true).works)
                        lastFailures.remove(actor.key)
                    }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (error: Exception) {
                        failures++
                        lastFailures[actor.key] = error.message ?: "读取失败。"
                    }
                }
                val followed = summary.value.actors.map(Actor::key).toSet()
                scanFailures.value = lastFailures.filterKeys { it in followed }
                refresh()
                notify(if (failures == 0) "扫新完成" else "已扫描 ${actors.size - failures} 位，$failures 位读取失败")
            } finally { scanning.value = false }
        }
    }

    suspend fun refresh() = refreshMutex.withLock {
        val actorsJson = workspace.library.domain("favorite_actresses").arrayValue()
        val actors = actorsJson.mapNotNull {
            val row = it.objectValue()
            val key = (row["starId"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
            val bus = key.startsWith("javbus:") || row.string("url")?.contains("javbus") == true
            val id = key.removePrefix("javbus:")
            if (!CatalogParser.siteId.matches(id)) return@mapNotNull null
            val profile = row["actressProfile"].objectValue()
            val height = profile.string("height")?.let { Regex("[0-9]{3}").find(it)?.value?.toIntOrNull() }
            val cup = profile.string("braSize")?.uppercase()?.firstOrNull { it in 'A'..'K' }?.toString()
            Actor(id, row.string("name") ?: id, if (bus) Source.JAVBUS else Source.JAVDB,
                row.string("coverUrl"), row.string("actressType"),
                height ?: row.number("jhsNativeHeightCm")?.toInt(), cup ?: row.string("jhsNativeCup"))
        }
        val known = actors.associateBy(Actor::key)
        val decisions = workspace.library.domain("new_video_decisions").objectValue()
        val now = Instant.now()
        val cached = actorsJson.flatMap {
            val row = it.objectValue()
            val id = (row["starId"] as? JsonPrimitive)?.contentOrNull
            val actor = known[id] ?: return@flatMap emptyList()
            row["newVideoList"].arrayValue().mapNotNull { entry ->
                val value = if (entry is JsonObject) entry else buildJsonObject { entry.stringValue()?.let { put("carNum", it) } }
                val work = savedWork(value)
                val decision = decisions[work.number].objectValue()
                val until = decision.string("until")?.let { text -> runCatching { Instant.parse(text) }.getOrNull() }
                if (work.number == null) return@mapNotNull null
                val disposition = when (decision.string("action")) {
                    "ignored", "dismissed" -> FollowDisposition.IGNORED
                    "snoozed" -> if (until != null && until > now) FollowDisposition.SNOOZED else FollowDisposition.PENDING
                    else -> FollowDisposition.PENDING
                }
                FollowWork(work.copy(actorNames = (work.actorNames + actor.name).distinct()), actor, disposition)
            }
        }
        val rows = augment(cached.map(FollowWork::work))
        val recent = workspace.library.domain("jhs_native_recent").arrayValue().map { savedWork(it.objectValue()) }
        val names = workspace.library.domain("setting").objectValue()["jhsNativeCollections"].objectValue()
            .mapNotNull { (key, value) -> value.stringValue()?.let { key to it } }.toMap()
        val existing = workspace.library.collectionIds()
        summary.value = WorkspaceSummary(
            augment(recent), actors, cached.zip(rows).map { (old, work) ->
                val disposition = if (old.disposition == FollowDisposition.PENDING && work.flags != 0) {
                    FollowDisposition.HANDLED
                } else old.disposition
                old.copy(work = work, disposition = disposition)
            }
                .sortedByDescending { it.work.releaseDate },
            existing.associateWith { names[it] ?: it } + names, summary.value.revision + 1,
        )
    }

    fun createCollection(name: String) = action {
        val label = name.trim().takeIf { it.isNotEmpty() && it.length <= 80 } ?: error("请输入清单名称。")
        workspace.library.atomic {
            val settings = domain("setting").objectValue()
            val collections = settings["jhsNativeCollections"].objectValue() + (UUID.randomUUID().toString() to JsonPrimitive(label))
            store("setting", JsonObject(settings + ("jhsNativeCollections" to JsonObject(collections))))
        }
        refresh()
    }

    suspend fun rules(): RuleDraft {
        val title = workspace.library.domain("filter_keyword_title").arrayValue().mapNotNull { it.stringValue() }
        val review = workspace.library.domain("filter_keyword_review").arrayValue().mapNotNull { it.stringValue() }
        val work = workspace.library.domain("blacklist_car_list").arrayValue().mapNotNull { it.objectValue().string("carNum") }
        val actors = workspace.library.domain("blacklist").arrayValue().mapNotNull { it.objectValue().string("starId") }
        return RuleDraft(title, review, work, actors)
    }

    fun saveRules(rules: RuleDraft) = action {
        workspace.library.atomic {
            val oldNumbers = domain("blacklist_car_list").arrayValue().associateBy { it.objectValue().string("carNum") }
            val oldActors = domain("blacklist").arrayValue().associateBy { it.objectValue().string("starId") }
            apply(mapOf(
                "filter_keyword_title" to JsonArray(rules.title.map(::JsonPrimitive)),
                "filter_keyword_review" to JsonArray(rules.review.map(::JsonPrimitive)),
                "blacklist_car_list" to JsonArray(rules.numbers.mapNotNull(::normalizeNumber).distinct().map {
                    oldNumbers[it] ?: buildJsonObject { put("carNum", it) }
                }),
                "blacklist" to JsonArray(rules.actors.filter { it.matches(Regex("[A-Za-z0-9_:-]{1,72}")) }.map {
                    oldActors[it] ?: buildJsonObject { put("starId", it); put("name", it) }
                }),
            ))
        }
        refresh()
        notify("规则已保存")
    }

    private inline fun <reified E : Enum<E>> readEnum(key: String, default: E): E =
        enumValues<E>().firstOrNull { it.name == preferences.getString(key, null) } ?: default
}

data class RuleDraft(val title: List<String>, val review: List<String>, val numbers: List<String>, val actors: List<String>)
