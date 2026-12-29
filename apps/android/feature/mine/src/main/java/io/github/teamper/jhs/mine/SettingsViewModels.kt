package io.github.teamper.jhs.mine

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.data.*
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.feature.common.Notice
import io.github.teamper.jhs.feature.common.operationError
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbRepository
import io.github.teamper.jhs.parsers.MediaRepository
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.session.SessionBoundary
import io.github.teamper.jhs.sync.SyncFile
import io.github.teamper.jhs.sync.WebDavProfile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

data class PanelStatus(val busy: Boolean = false, val message: String? = null)

abstract class SettingsActionModel : ViewModel() {
    private val progress = MutableStateFlow(PanelStatus())
    val status = progress.asStateFlow()

    protected fun clearMessage() { progress.update { it.copy(message = null) } }

    protected fun act(operation: suspend () -> String?) {
        if (progress.value.busy) return
        progress.value = PanelStatus(busy = true)
        viewModelScope.launch {
            try { progress.value = PanelStatus(message = operation()) }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { progress.value = PanelStatus(message = operationError(error)) }
        }
    }
}

data class MineUiState(
    val preferences: Preferences = Preferences(),
    val works: Int = 0,
    val actors: Int = 0,
    val sync: DavSyncStatus = DavSyncStatus(),
    val cloud: String? = null,
    val dirty: Boolean = false,
)

class MineViewModel(
    private val preferences: PreferencesRepository,
    private val library: LibraryRepository,
    private val follow: FollowRepository,
    private val sync: SyncRepository,
) : SettingsActionModel() {
    private data class Draft(val preferences: Preferences, val cloud: String?, val cloudChanged: Boolean = false)
    private val draft = MutableStateFlow<Draft?>(null)
    private val saved = combine(preferences.values, library.count, follow.actors, sync.status, library.defaultCloud) { prefs, works, actors, status, cloud ->
        MineUiState(prefs, works, actors.size, status, cloud)
    }
    val state = combine(saved, draft) { current, pending ->
        if (pending == null) current else current.copy(preferences = pending.preferences, dirty = true,
            cloud = if (pending.cloudChanged) pending.cloud else current.cloud)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    // An edit based on placeholder defaults could replace a saved theme on the first save.
    private fun current() = draft.value ?: state.value?.let { Draft(it.preferences, it.cloud) }

    fun chooseCloud(site: String?) {
        if (!status.value.busy) draft.value = current()?.copy(cloud = site, cloudChanged = true)
    }

    fun update(transform: (Preferences) -> Preferences) {
        if (!status.value.busy) draft.value = current()?.let { it.copy(preferences = transform(it.preferences)) }
    }

    fun save() = act {
        val changes = draft.value ?: return@act null
        val before = preferences.values.first()
        if (changes.cloudChanged) library.chooseCloud(changes.cloud)
        preferences.update { latest ->
            // These two controls are owned by the detail and WebDAV screens.
            changes.preferences.copy(stillColumns = latest.stillColumns, autoDav = latest.autoDav)
        }
        draft.value = null
        if (!before.autoScan && changes.preferences.autoScan) follow.scan()
        null
    }

    fun syncNow() = act {
        val profile = sync.profile() ?: return@act "请先保存 WebDAV 连接。"
        val count = sync.sync(profile)
        "同步完成，合入 $count 个远端快照"
    }
}

class AccountsViewModel(
    private val javdb: JavDbRepository,
    private val cloud: CloudRepository,
    private val links: JavDbLinkStore,
    private val clearSession: suspend (String) -> Unit,
    importer: JavDbLibraryImport,
    initial: Map<String, ConnectionState> = emptyMap(),
    private val follow: FollowRepository? = null,
) : SettingsActionModel() {
    private val accounts = MutableStateFlow(initial.filter { (site, status) ->
        site in accountNames && status != ConnectionState.CHECKING
    }.mapValues { it.value.label })
    val state = accounts.asStateFlow()

    val options = links.options.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), AccountLinks())
    val actorLinks = (follow?.actorLinks ?: kotlinx.coroutines.flow.flowOf(ActorLinks()))
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ActorLinks())
    internal val transfer = JavDbImportController(viewModelScope, importer::run)

    fun link(status: Status, enabled: Boolean) = act {
        links.enable(javdb.account().identity, status, enabled)
        null
    }

    fun linkActors(enabled: Boolean) = act {
        follow?.enableActorLink(enabled)
        null
    }

    fun importActors() = act {
        val repo = follow ?: return@act null
        val count = repo.importActors { _, _ -> }
        "已同步 $count 位 JavDB 关注演员（保留本地追新与 JavBus 演员）"
    }

    fun forgetStatus(site: String) {
        if (site == "javdb") transfer.reset()
        accounts.update { it - site }
    }

    fun check(site: String) = act {
        if (site == "javdb") transfer.reset()
        accounts.update { it + (site to ConnectionState.CHECKING.label) }
        try {
            if (site == "javdb") links.bind(javdb.account().identity) else cloud.probe(site)
            accounts.update { it + (site to ConnectionState.CONNECTED.label) }
        } catch (cancel: CancellationException) {
            forgetStatus(site)
            throw cancel
        } catch (error: Exception) {
            accounts.update { it + (site to connectionFailure(error).label) }
            throw error
        }
        null
    }

    fun clear(site: String) = act {
        if (site == "javdb") transfer.reset()
        clearSession(site)
        accounts.update { it + (site to "已清除") }
        null
    }
}

data class DavForm(val url: String = "", val user: String = "", val password: String = "")
data class DavDirectoryTest(val at: Long? = null, val error: String? = null)

data class WebDavUiState(
    val form: DavForm = DavForm(),
    val autoSync: Boolean = false,
    val sync: DavSyncStatus = DavSyncStatus(),
    val history: List<SyncFile> = emptyList(),
    val directoryTest: DavDirectoryTest? = null,
)

class WebDavViewModel(
    private val sync: SyncRepository,
    private val preferences: PreferencesRepository,
    private val schedule: (Boolean) -> Unit,
) : SettingsActionModel() {
    private val draft = MutableStateFlow(WebDavUiState())
    private var revision = 0L
    internal val restore = RestoreSession(viewModelScope, sync::confirm)
    val state = combine(draft, preferences.values, sync.status) { current, prefs, status ->
        val form = current.form
        val target = runCatching { WebDavProfile.from(form.url, form.user, "") }.getOrNull()
        val matching = if (target != null && status.matches(target)) status else DavSyncStatus()
        current.copy(autoSync = prefs.autoDav, sync = matching)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), WebDavUiState())

    init {
        act {
            val stored = sync.profile()
            if (stored != null && revision == 0L) edit(DavForm(stored.url.toString(), stored.username))
            null
        }
    }

    fun edit(value: DavForm) {
        if (draft.value.form != value) {
            revision++
            restore.cancel()
            clearMessage()
            draft.value = WebDavUiState(form = value)
        }
    }

    fun autoSync(enabled: Boolean) {
        viewModelScope.launch {
            preferences.update { it.copy(autoDav = enabled) }
            schedule(enabled)
        }
    }

    // A reply belongs to the form that started it, even if the user edits away and back.
    private fun <T> request(
        operation: suspend (WebDavProfile) -> T,
        failed: (String) -> String? = { it },
        completed: (T) -> String?,
    ) {
        val started = revision
        act {
            if (started != revision) return@act null
            val result = try {
                val target = profile()
                if (started != revision) return@act null
                operation(target)
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                if (started != revision) return@act null
                return@act failed(webDavError(error) ?: operationError(error))
            }
            currentCoroutineContext().ensureActive()
            if (started == revision) completed(result) else null
        }
    }

    fun test() {
        if (status.value.busy) return
        draft.update { it.copy(directoryTest = DavDirectoryTest()) }
        request(sync::test, failed = ::finishTest) { finishTest(null) }
    }

    private fun finishTest(error: String?): String? {
        draft.update { it.copy(directoryTest = DavDirectoryTest(System.currentTimeMillis(), error)) }
        return null
    }

    fun save() = request(sync::save) {
        // Clearing the saved password field does not change the tested connection.
        draft.update { it.copy(form = it.form.copy(password = "")) }
        "连接已保存"
    }
    fun syncNow() = request(sync::sync) { count -> "同步完成，合入 $count 个远端快照" }

    fun readHistory() = request(sync::history) { files ->
        draft.update { it.copy(history = files) }
        "暂无远端快照".takeIf { files.isEmpty() }
    }

    fun preview(file: SyncFile, includeLayout: Boolean, caption: String) {
        if (!status.value.busy && file in draft.value.history) {
            restore.start(caption) { sync.previewRestore(profile(), file, includeLayout) }
        }
    }

    private suspend fun profile(): WebDavProfile {
        val current = draft.value.form
        val target = WebDavProfile.from(current.url, current.user, current.password)
        if (current.password.isNotEmpty()) return target
        return sync.profile()?.takeIf { it.url == target.url && it.username == target.username } ?: target
    }
}

data class MediaServerForm(val kind: String = "emby", val url: String = "", val key: String = "")

class MediaServerViewModel(
    private val config: ConnectionSettings,
    private val media: MediaRepository,
) : SettingsActionModel() {
    private val form = MutableStateFlow(MediaServerForm())
    val state = form.asStateFlow()

    init { change("emby") }

    fun edit(value: MediaServerForm) { form.value = value }

    fun change(kind: String) = act {
        require(kind == "emby" || kind == "jellyfin")
        form.value = MediaServerForm(kind, config.serverConfig(kind)?.first.orEmpty())
        null
    }

    fun test() = act {
        val current = form.value
        val (url, key) = connection(current)
        media.searchServer(url, key, null, current.kind == "jellyfin")
        "媒体库连通"
    }

    fun save() = act {
        val current = form.value
        val (url, key) = connection(current)
        config.saveServer(current.kind, url, key)
        form.update { it.copy(key = "") }
        "连接已保存"
    }

    private suspend fun connection(current: MediaServerForm): Pair<String, String> {
        val url = SessionBoundary.https(current.url.trim())?.takeIf { it.query == null && it.fragment == null }
            ?: error("请输入媒体库 HTTPS 地址。")
        val stored = config.serverConfig(current.kind)?.takeIf { SessionBoundary.https(it.first) == url }
        val key = current.key.ifEmpty { stored?.second.orEmpty() }
        require(key.isNotBlank()) { "请输入 API 密钥。" }
        return url.toString() to key
    }
}

class TranslationViewModel(private val config: ConnectionSettings) : SettingsActionModel() {
    private val profiles = MutableStateFlow<List<TranslationProfile>?>(null)
    val state = profiles.asStateFlow()

    init { reload() }

    fun reload() = act { profiles.value = config.translationProfiles(); null }

    fun move(index: Int, destination: Int) {
        profiles.update { list -> list?.toMutableList()?.apply { add(destination, removeAt(index)) } }
    }

    fun edit(profile: TranslationProfile) {
        profiles.update { list -> list?.map { if (it.provider == profile.provider) profile else it } }
    }

    fun save() = act {
        config.saveTranslation(requireNotNull(profiles.value))
        "翻译设置已保存"
    }
}

data class RulesForm(val title: String = "", val review: String = "", val numbers: String = "", val actors: String = "")

class RulesViewModel(private val library: LibraryRepository) : SettingsActionModel() {
    private val form = MutableStateFlow(RulesForm())
    val state = form.asStateFlow()

    init {
        act {
            val rules = library.rules.first()
            if (form.value == RulesForm()) form.value = RulesForm(rules.title.joinToString("\n"),
                rules.review.joinToString("\n"), rules.numbers.joinToString("\n"), rules.actors.joinToString("\n"))
            null
        }
    }

    fun edit(value: RulesForm) { form.value = value }

    fun save() = act {
        val value = form.value
        fun terms(text: String) = text.lines().map(String::trim).filter(String::isNotBlank).distinct()
        library.saveRules(RuleDraft(terms(value.title), terms(value.review), terms(value.numbers), terms(value.actors)))
        "规则已保存"
    }
}

class BackupViewModel(private val sync: SyncRepository) : SettingsActionModel() {
    private val backups = MutableStateFlow(emptyList<JsonObject>())
    val state = backups.asStateFlow()
    internal val restore = RestoreSession(viewModelScope, sync::confirm, ::refresh)
    init { refresh() }

    fun refresh() = act { backups.value = sync.snapshots(); null }
    fun snapshot() = act { sync.snapshot(); backups.value = sync.snapshots(); "恢复点已保存" }
    fun preview(id: String, caption: String) = restore.start(caption) { sync.previewBackup(id) }
    fun previewImport(uri: Uri) = restore.start { sync.previewImport(uri) }
}

class ImageCacheViewModel(
    private val diskBytes: suspend () -> Long,
    private val clearCache: suspend () -> Unit,
) : SettingsActionModel() {
    private val size = MutableStateFlow(0L)
    val state = size.asStateFlow()
    init { act { size.value = diskBytes(); null } }

    fun clear() = act { clearCache(); size.value = diskBytes(); "已清理" }
}

class ListsViewModel(private val library: LibraryRepository) : SettingsActionModel() {
    val state = library.collections.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyMap())
    private val removed = MutableStateFlow<String?>(null)
    val deleted = removed.asStateFlow()

    fun create(name: String) = act { library.createCollection(name); null }
    fun rename(id: String, name: String) = act { library.renameCollection(id, name); null }
    fun delete(id: String) = act { library.deleteCollection(id); removed.value = id; null }
}

class DiagnosticsViewModel(private val logger: DiagnosticsLogger) : ViewModel() {
    val entries = logger.entries
    fun clear() = logger.clear()
    fun report() = logger.report()
}
