package io.github.teamper.jhs.android

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.teamper.jhs.data.DavSyncStatus
import io.github.teamper.jhs.data.RuleDraft
import io.github.teamper.jhs.data.ScanProgress
import io.github.teamper.jhs.database.WorkEdit
import io.github.teamper.jhs.follow.FollowAction
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.session.HttpStatusException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class WorkspaceSummary(
    val recent: List<Work> = emptyList(),
    val actors: List<Actor> = emptyList(),
    val updates: List<FollowWork> = emptyList(),
    val collections: Map<String, String> = emptyMap(),
)

data class Notice(val message: String, val undo: String? = null)

class JhsViewModel internal constructor(private val graph: AppGraph) : ViewModel() {
    val library = graph.library
    val catalog = graph.catalog
    val sync = graph.sync
    val cloud = graph.cloud
    val media = graph.media
    val javdb = graph.javdb
    val connections = graph.connections
    val playbackClient get() = graph.playbackClient

    private val ready = MutableStateFlow(false)
    val initialized = ready.asStateFlow()
    private val startupFailure = MutableStateFlow<String?>(null)
    val startError = startupFailure.asStateFlow()
    private val messages = Channel<Notice>(Channel.BUFFERED)
    val notices = messages.receiveAsFlow()
    val preference = graph.preferences.values.stateIn(viewModelScope, SharingStarted.Eagerly, Preferences(privacy = true))
    val summary = combine(library.recent, graph.follow.actors, graph.follow.updates, library.collections, ::WorkspaceSummary)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), WorkspaceSummary())
    val scanProgress = graph.follow.scanProgress
    val davStatus = sync.status.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), DavSyncStatus())
    val catalogSessionRevisions = catalog.sessionVersions
    val translationRevision = connections.translationVersion
    var loginSite: String? = null
    private var startup: Job? = null

    init {
        initialize()
        viewModelScope.launch {
            var previous = ScanProgress()
            scanProgress.collect { current ->
                if (previous.running && !current.running && current.total > 0 && current.completed == current.total) {
                    notify(if (current.failures.isEmpty()) "扫新完成" else "扫新完成，部分演员需要重试")
                }
                previous = current
            }
        }
    }

    fun initialize() {
        if (initialized.value || startup?.isActive == true) return
        startupFailure.value = null
        startup = viewModelScope.launch {
            try {
                graph.initialize()
                ready.value = true
                if (graph.preferences.values.first().autoScan) graph.follow.scan()
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { startupFailure.value = operationError(error, "片库初始化失败。") }
        }
    }

    fun update(transform: (Preferences) -> Preferences) = action {
        val previous = graph.preferences.values.first()
        graph.preferences.update(transform)
        val current = graph.preferences.values.first()
        if (current.autoDav != previous.autoDav) graph.webDavSchedule.update(current.autoDav)
        if (!previous.autoScan && current.autoScan && initialized.value) graph.follow.scan()
    }

    suspend fun runForegroundDav() {
        combine(initialized, preference.map { it.autoDav }.distinctUntilChanged(), sync.configurationChanges) { initialized, enabled, config ->
            Triple(initialized, enabled, config)
        }.collectLatest { (initialized, enabled) ->
            if (!initialized) return@collectLatest
            graph.webDavSchedule.update(enabled)
            if (enabled && sync.hasPendingAutomaticChanges()) graph.webDavSchedule.enqueuePending()
        }
    }

    fun notify(message: String, undo: String? = null) { messages.trySend(Notice(message, undo)) }

    fun action(block: suspend () -> Unit) {
        viewModelScope.launch {
            try { block() }
            catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { notify(operationError(error)) }
        }
    }

    fun beginLogin(site: String, page: String?) = graph.http.beginLogin(site, preference.value.privacy, page)
    fun finishLogin(site: String) {
        graph.http.finishLogin(site)
        catalog.invalidateSession(site)
    }

    suspend fun clearSession(site: String) {
        graph.http.clear(site)
        if (site == "pan123") withContext(Dispatchers.IO) { cloud.saveToken(null) }
        catalog.invalidateSession(site)
    }

    fun project(works: List<Work>) = catalog.observeCards(works)
    fun augment(works: List<Work>) = catalog.observeCards(works, hideBlocked = false)
    suspend fun actor(actor: Actor, page: Int) = catalog.actor(actor, page)
    suspend fun detail(seed: Work, refresh: Boolean = false) = catalog.detail(seed, refresh)
    suspend fun translate(title: String, revision: Int, retry: Boolean): String = connections.translate(title, revision, retry)
    suspend fun saveTranslation(profiles: List<TranslationProfile>) = connections.saveTranslation(profiles)
    suspend fun rules() = library.rules.first()

    fun recordVisit(work: Work) = action { library.recordVisit(work) }
    fun edit(works: List<Work>, edit: WorkEdit) = action { applyEdit(works, edit) }

    suspend fun processFollow(work: Work, action: FollowAction) {
        val days = action.days
        val status = action.status
        val edit = when {
            days != null -> WorkEdit.Snooze(days)
            status != null -> WorkEdit.Flag(status, true)
            else -> WorkEdit.Dismiss
        }
        applyEdit(listOf(work), edit)
    }

    private suspend fun applyEdit(works: List<Work>, edit: WorkEdit) {
        library.edit(works, edit)?.let { notify("已更新", it) }
    }

    fun undo(id: String) = action { library.undo(id); notify("已撤销") }

    fun follow(actor: Actor, enabled: Boolean) = action {
        graph.follow.follow(actor, enabled)
        notify(if (enabled) "已关注 " + actor.name else "已取消关注")
    }

    fun scan(retry: Actor? = null) {
        if (initialized.value) graph.follow.scan(retry)
    }

    fun cancelScan() = graph.follow.cancelScan()
    fun createCollection(name: String) = action { library.createCollection(name) }
    fun saveRules(rules: RuleDraft) = action { library.saveRules(rules); notify("规则已保存") }
}

internal fun operationError(error: Throwable, fallback: String = "操作失败，请重试。"): String = when (error) {
    is CatalogAccessRequired -> "请在官方来源完成登录或验证。"
    is HttpStatusException -> "来源请求失败（HTTP " + error.code + "）。"
    else -> when (val message = error.message) {
        "此数据来自更新版本的 JHS。", "备份数据版本无效。", "请输入清单名称。",
        "这条操作已失效。", "这条操作已撤销。", "作品已有更新，请先检查最新状态。",
        "请输入 HTTPS WebDAV 地址，连接凭证请分别填写。", "发现多份旧 WebDAV 连接，请重新保存所用连接。",
        "请更新系统 WebView 以启用独立账号会话。", "此地址不属于所选会话。", "请先关闭该账号的会话页面。",
        "已有会话页面打开。", "无法读取备份文件。", "备份文件过大。",
        "请先连接 123 云盘会话。", "123 云盘授权无效。", "请先连接 115 云盘会话。",
        "123 云盘请求失败，请检查登录状态。", "115 未返回账号身份。", "115 改名结果待确认，请重新匹配。",
        "作品番号不完整。", "磁力链接格式无效。", "匹配视频已移动或改名，请重新匹配。",
        "该文件名已有另一份字幕回执，请先核对 115 目录。", "115 已有同名文件，请在云盘核对。",
        "115 账号已切换，请重新匹配视频。", "请切换到上传字幕的 115 账号。", "115 账号已切换。",
        "账号已切换，请重新核对云盘任务。", "账号已切换，提交回执待核实。", "请切换到该回执对应的云盘账号。",
        "115 拒绝了任务，请在云盘核对原因。", "115 任务结果待核实。", "123 拒绝了任务，请在云盘核对原因。",
        "123 任务结果待核实。", "回执已更新。", "此旧回执缺少任务标识，请到对应云盘手动核对。",
        "没有可导出的数据。", "备份数据格式无效。", "备份内没有可恢复的数据。", "找不到恢复点。" -> message
        else -> fallback
    }
}
