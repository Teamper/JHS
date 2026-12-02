package io.github.teamper.jhs.mine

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
)

class MineViewModel(
    private val preferences: PreferencesRepository,
    library: LibraryRepository,
    private val follow: FollowRepository,
    private val sync: SyncRepository,
    private val schedule: (Boolean) -> Unit,
) : SettingsActionModel() {
    val state = combine(preferences.values, library.count, follow.actors, sync.status) { prefs, works, actors, status ->
        MineUiState(prefs, works, actors.size, status)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), MineUiState())

    fun update(transform: (Preferences) -> Preferences) {
        viewModelScope.launch {
            val before = preferences.values.first()
            preferences.update(transform)
            val after = preferences.values.first()
            if (before.autoDav != after.autoDav) schedule(after.autoDav)
            if (!before.autoScan && after.autoScan) follow.scan()
        }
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
    private val clearSession: suspend (String) -> Unit,
) : SettingsActionModel() {
    private val accounts = MutableStateFlow(emptyMap<String, String>())
    val state = accounts.asStateFlow()

    fun check(site: String) = act {
        if (site == "javdb") javdb.account() else cloud.tasks(site)
        accounts.update { it + (site to "已连接") }
        null
    }

    fun clear(site: String) = act {
        clearSession(site)
        accounts.update { it + (site to "已清除") }
        null
    }
}

data class CloudUiState(
    val site: String = "one115",
    val page: Int = 1,
    val tasks: List<CloudTask> = emptyList(),
    val receipts: List<Pair<String, JsonObject>> = emptyList(),
)

class CloudTasksViewModel(private val cloud: CloudRepository) : SettingsActionModel() {
    private val data = MutableStateFlow(CloudUiState())
    val state = data.asStateFlow()

    init { act { val receipts = cloud.pending(); data.update { it.copy(receipts = receipts) }; null } }

    fun open(site: String = data.value.site, page: Int = data.value.page) = act {
        val tasks = cloud.tasks(site, page)
        val receipts = cloud.pending()
        data.value = CloudUiState(site, page, tasks, receipts)
        null
    }

    fun verify(key: String) = act {
        val found = cloud.verify(key)
        val receipts = cloud.pending()
        data.update { it.copy(receipts = receipts) }
        if (found) "回执已核实" else "远端结果待核实"
    }
}

data class DavForm(val url: String = "", val user: String = "", val password: String = "")
data class WebDavUiState(
    val form: DavForm = DavForm(),
    val autoSync: Boolean = false,
    val sync: DavSyncStatus = DavSyncStatus(),
    val history: List<SyncFile> = emptyList(),
)

class WebDavViewModel(
    private val sync: SyncRepository,
    private val preferences: PreferencesRepository,
    private val schedule: (Boolean) -> Unit,
) : SettingsActionModel() {
    private val form = MutableStateFlow(DavForm())
    private val history = MutableStateFlow(emptyList<SyncFile>())
    val state = combine(form, preferences.values, sync.status, history) { form, prefs, status, history ->
        WebDavUiState(form, prefs.autoDav, status, history)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), WebDavUiState())

    init {
        act {
            val stored = sync.profile()
            if (stored != null && form.value == DavForm()) form.value = DavForm(stored.url.toString(), stored.username)
            null
        }
    }

    fun edit(value: DavForm) { form.value = value }

    fun autoSync(enabled: Boolean) {
        viewModelScope.launch {
            preferences.update { it.copy(autoDav = enabled) }
            schedule(enabled)
        }
    }

    fun test() = act { sync.test(profile()); "WebDAV 连通" }
    fun save() = act { sync.save(profile()); form.update { it.copy(password = "") }; "连接已保存" }
    fun syncNow() = act { val count = sync.sync(profile()); "同步完成，合入 $count 个远端快照" }

    fun readHistory() = act {
        history.value = sync.history(profile())
        "暂无远端快照".takeIf { history.value.isEmpty() }
    }

    fun restore(file: SyncFile, includeLayout: Boolean) = act {
        sync.restore(profile(), file, includeLayout)
        "远端快照已恢复"
    }

    private suspend fun profile(): WebDavProfile {
        val current = form.value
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

class HistoryViewModel(private val library: LibraryRepository) : SettingsActionModel() {
    val state = library.operations.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
    fun undo(id: String) = act { library.undo(id); "已撤销" }
}

class BackupViewModel(private val sync: SyncRepository) : SettingsActionModel() {
    private val backups = MutableStateFlow(emptyList<JsonObject>())
    val state = backups.asStateFlow()
    init { refresh() }

    fun refresh() = act { backups.value = sync.snapshots(); null }
    fun snapshot() = act { sync.snapshot(); backups.value = sync.snapshots(); "恢复点已保存" }
    fun restore(id: String) = act { sync.restoreBackup(id); backups.value = sync.snapshots(); "备份已恢复" }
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
    fun create(name: String) = act { library.createCollection(name); null }
}

class DiagnosticsViewModel(private val logger: DiagnosticsLogger) : ViewModel() {
    val entries = logger.entries
    fun clear() = logger.clear()
    fun report() = logger.report()
}
