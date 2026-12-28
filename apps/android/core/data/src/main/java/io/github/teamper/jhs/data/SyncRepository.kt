package io.github.teamper.jhs.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import io.github.teamper.jhs.database.LibraryStore
import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.diagnostics.DavFailure
import io.github.teamper.jhs.diagnostics.DiagnosticEvent
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.HttpStatusException
import io.github.teamper.jhs.sync.*
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.time.Instant
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

enum class DavPhase { IDLE, RUNNING, SUCCEEDED, FAILED }

data class DavSyncStatus(
    val phase: DavPhase = DavPhase.IDLE,
    val at: Long = 0,
    val imported: Int = 0,
    val error: String? = null,
    internal val binding: String = "",
) {
    fun matches(profile: WebDavProfile): Boolean = binding.isNotEmpty() && binding == profile.binding

    val result: String
        get() = when (phase) {
            DavPhase.IDLE -> "尚未同步"
            DavPhase.RUNNING -> "正在同步"
            DavPhase.SUCCEEDED -> "同步完成，合入 $imported 个远端快照"
            DavPhase.FAILED -> error ?: "同步失败"
        }
}

enum class AutoSyncResult { SUCCESS, RETRY, FAILED }

private data class Issue(val message: String, val result: AutoSyncResult = AutoSyncResult.FAILED)

fun webDavError(error: Throwable): String? = webDavIssue(error)?.message

private fun webDavIssue(error: Throwable): Issue? = when (error) {
    is WebDavHttpException, is HttpStatusException -> {
        val dav = error as? WebDavHttpException
        val code = dav?.code ?: (error as HttpStatusException).code
        val reason = dav?.reason
        val prefix = "WebDAV ${dav?.step?.label ?: "请求"}失败（HTTP $code）。"
        when {
            reason != null -> Issue(prefix + reason.label)
            dav?.anonymous == true && code in setOf(401, 403, 404) ->
                Issue(prefix + "下载链接不可用，请稍后重新同步。", AutoSyncResult.RETRY)
            code == 401 || code == 403 -> Issue(prefix + "请核对账号及目录权限。")
            code in setOf(408, 425, 429) || code in 500..599 ->
                Issue(prefix + "服务暂时不可用，请稍后重试。", AutoSyncResult.RETRY)
            else -> Issue(prefix + "请检查连接和目录。")
        }
    }
    is WebDavIoException -> Issue(
        "WebDAV ${error.step.label}失败。${error.reason.label}",
        if (error.reason == DavFailure.TLS) AutoSyncResult.FAILED else AutoSyncResult.RETRY,
    )
    is SSLException -> Issue("WebDAV 安全连接失败，请检查 HTTPS 证书。")
    is SocketTimeoutException -> Issue("WebDAV 连接超时。", AutoSyncResult.RETRY)
    is UnknownHostException -> Issue("无法连接 WebDAV 主机。", AutoSyncResult.RETRY)
    is IOException -> Issue("WebDAV 读取失败，请检查网络和同步目录。", AutoSyncResult.RETRY)
    else -> null
}

internal fun DiagnosticsLogger.recordWebDavFailure(error: Exception?) {
    when (error) {
        is WebDavHttpException -> recordWebDav(error.step, error.downloadNode, error.redirects, error.reason, error.code)
        is WebDavIoException -> recordWebDav(error.step, error.downloadNode, error.redirects, error.reason)
        else -> record(DiagnosticEvent.WEBDAV_FAILURE, error)
    }
}

interface SyncRepository {
    val status: Flow<DavSyncStatus>
    val configurationChanges: Flow<Int>
    suspend fun profile(): WebDavProfile?
    suspend fun save(profile: WebDavProfile)
    suspend fun test(profile: WebDavProfile)
    suspend fun sync(profile: WebDavProfile): Int
    suspend fun history(profile: WebDavProfile): List<SyncFile>
    suspend fun previewRestore(profile: WebDavProfile, snapshot: SyncFile, includeLayout: Boolean): RestorePreview
    suspend fun hasPendingAutomaticChanges(): Boolean
    suspend fun runAutomatic(pendingOnly: Boolean): AutoSyncResult
    suspend fun previewImport(uri: Uri): RestorePreview
    suspend fun confirm(preview: RestorePreview): Int
    suspend fun prepareExport(context: Context, encrypted: Boolean): Intent
    suspend fun snapshots(): List<JsonObject>
    suspend fun snapshot()
    suspend fun previewBackup(id: String): RestorePreview
}

class DefaultSyncRepository(
    private val context: Context,
    private val library: LibraryStore,
    private val credentials: JhsDeviceStore,
    private val backup: PortableBackupService,
    private val dav: WebDavSyncService,
    private val preferences: DataStore<Preferences>,
    private val diagnostics: DiagnosticsLogger? = null,
) : SyncRepository {
    private val mutex = Mutex()
    override val status = preferences.data.map(::readStatus).distinctUntilChanged()
    override val configurationChanges = preferences.data.map { it[configurationVersion] ?: 0 }.distinctUntilChanged()

    override suspend fun profile(): WebDavProfile? = withContext(Dispatchers.IO) {
        val saved = credentials.get(CONFIG)?.let(Json::parseToJsonElement).objectValue()
        if (saved.isNotEmpty()) return@withContext WebDavProfile.from(saved.string("url").orEmpty(),
            saved.string("username").orEmpty(), saved.string("password").orEmpty())
        val explicit = credentials.readCompatible("jhs_webdav_shared_profile_v1")
        val candidates = if (explicit == null) credentials.keys().filter { it.startsWith("jhs_webdav_profile_candidate_v1:") }
            .mapNotNull(credentials::readCompatible).filter(String::isNotBlank) else listOf(explicit).filter(String::isNotBlank)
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
        val password = credentials.get(LegacyMigration.DAV_PASSWORD)?.let(Json::parseToJsonElement).stringValue()
            ?: credentials.readCompatible("jhs_webdav_password").orEmpty()
        WebDavProfile.from(url, username, password)
    }

    override suspend fun save(profile: WebDavProfile) {
        mutex.withLock {
            withContext(Dispatchers.IO) {
                credentials.set(CONFIG, buildJsonObject {
                    put("url", profile.url.toString())
                    put("username", profile.username)
                    put("password", profile.password)
                }.toString())
            }
            preferences.edit { saved ->
                saved[configurationVersion] = (saved[configurationVersion] ?: 0) + 1
                if (saved[lastBinding] != profile.binding) saved.setStatus(DavSyncStatus(binding = profile.binding))
            }
        }
    }

    override suspend fun test(profile: WebDavProfile) = diagnoseWebDav { dav.test(profile) }
    override suspend fun history(profile: WebDavProfile) = diagnoseWebDav { dav.history(profile) }
    override suspend fun previewRestore(profile: WebDavProfile, snapshot: SyncFile, includeLayout: Boolean): RestorePreview {
        val version = configurationChanges.first()
        return diagnoseWebDav {
            dav.previewRestore(profile, snapshot, includeLayout) {
                if (configurationChanges.first() != version) throw RestoreChangedException()
            }
        }
    }

    override suspend fun confirm(preview: RestorePreview) = mutex.withLock {
        if (preview.source == RestoreSource.WEBDAV) diagnoseWebDav { preview.confirm() } else preview.confirm()
    }

    // Testing and browsing should report failures without changing the saved sync status.
    private suspend inline fun <T> diagnoseWebDav(block: () -> T): T = try {
        block()
    } catch (error: Exception) {
        currentCoroutineContext().ensureActive()
        if (error !is RestoreChangedException) diagnostics?.recordWebDavFailure(error)
        throw error
    }

    override suspend fun sync(profile: WebDavProfile): Int = mutex.withLock { syncAndRecord(profile) }

    override suspend fun hasPendingAutomaticChanges(): Boolean = mutex.withLock {
        if (!autoEnabled()) return@withLock false
        val connection = automaticProfile() ?: return@withLock false
        try {
            dav.hasPendingChanges(connection)
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            recordFailure(connection.binding, issue(error), error)
            false
        }
    }

    override suspend fun runAutomatic(pendingOnly: Boolean): AutoSyncResult = mutex.withLock {
        if (!autoEnabled()) return@withLock AutoSyncResult.SUCCESS
        val connection = automaticProfile() ?: return@withLock AutoSyncResult.FAILED
        if (pendingOnly) {
            try {
                if (!dav.hasPendingChanges(connection)) return@withLock AutoSyncResult.SUCCESS
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                val failure = issue(error)
                recordFailure(connection.binding, failure, error)
                return@withLock failure.result
            }
        }
        try {
            syncAndRecord(connection)
            AutoSyncResult.SUCCESS
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { issue(error).result }
    }

    private suspend fun automaticProfile(): WebDavProfile? = try {
        val connection = profile()
        if (connection == null) recordFailure("", Issue("请先保存 WebDAV 连接。"))
        connection
    } catch (cancel: CancellationException) { throw cancel }
    catch (error: Exception) {
        recordFailure("", Issue("WebDAV 连接配置无效，请重新保存。"), error)
        null
    }

    suspend fun recoverInterruptedStatus() {
        preferences.edit { prefs ->
            if (prefs[lastPhase] == DavPhase.RUNNING.name) {
                prefs.setStatus(DavSyncStatus(DavPhase.FAILED, Instant.now().toEpochMilli(),
                    error = "上次同步中断，可以重试。", binding = prefs[lastBinding].orEmpty()))
            }
        }
    }

    private suspend fun syncAndRecord(profile: WebDavProfile): Int {
        val previous = status.first()
        writeStatus(DavSyncStatus(DavPhase.RUNNING, Instant.now().toEpochMilli(), binding = profile.binding))
        val count = try {
            dav.sync(profile)
        } catch (cancel: CancellationException) {
            withContext(NonCancellable) { writeStatus(previous) }
            throw cancel
        } catch (error: Exception) {
            recordFailure(profile.binding, issue(error), error)
            throw error
        }
        writeStatus(DavSyncStatus(DavPhase.SUCCEEDED, Instant.now().toEpochMilli(), count, binding = profile.binding))
        return count
    }

    private suspend fun autoEnabled() = preferences.data.first()[autoDav] == true

    private suspend fun recordFailure(binding: String, issue: Issue, cause: Exception? = null) {
        diagnostics?.recordWebDavFailure(cause)
        writeStatus(DavSyncStatus(DavPhase.FAILED, Instant.now().toEpochMilli(), error = issue.message, binding = binding))
    }

    private suspend fun writeStatus(status: DavSyncStatus) {
        preferences.edit { it.setStatus(status) }
    }

    private fun MutablePreferences.setStatus(status: DavSyncStatus) {
        this[lastPhase] = status.phase.name
        this[lastAt] = status.at
        this[lastCount] = status.imported
        this[lastBinding] = status.binding
        if (status.error == null) remove(lastError) else this[lastError] = status.error
    }

    private fun readStatus(prefs: Preferences): DavSyncStatus {
        val previous = prefs[legacyResult].orEmpty()
        val phase = DavPhase.entries.firstOrNull { it.name == prefs[lastPhase] }
            ?: when {
                previous.startsWith("同步完成") -> DavPhase.SUCCEEDED
                previous.isNotBlank() -> DavPhase.FAILED
                else -> DavPhase.IDLE
            }
        val count = prefs[lastCount] ?: Regex("合入 ([0-9]+)").find(previous)?.groupValues?.get(1)?.toIntOrNull() ?: 0
        return DavSyncStatus(phase, prefs[lastAt] ?: 0, count, prefs[lastError], prefs[lastBinding].orEmpty())
    }

    override suspend fun previewImport(uri: Uri): RestorePreview = withContext(Dispatchers.IO) {
        val output = ByteArrayOutputStream()
        val expected = readBackup(uri, output)
        backup.previewImport(output.toByteArray().decodeToString(throwOnInvalidSequence = true)) {
            if (!expected.contentEquals(readBackup(uri))) throw RestoreChangedException()
        }
    }

    private suspend fun readBackup(uri: Uri, output: ByteArrayOutputStream? = null): ByteArray {
        val stream = context.contentResolver.openInputStream(uri) ?: error("无法读取备份文件。")
        return stream.use { input ->
            val digest = MessageDigest.getInstance("SHA-256")
            val chunk = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                currentCoroutineContext().ensureActive()
                val read = input.read(chunk)
                if (read < 0) break
                total += read
                require(total <= 64 * 1024 * 1024) { "备份文件过大。" }
                digest.update(chunk, 0, read)
                output?.write(chunk, 0, read)
            }
            digest.digest()
        }
    }

    override suspend fun prepareExport(context: Context, encrypted: Boolean) = withContext(Dispatchers.IO) {
        backup.prepareExport(context, backup.export(encrypted))
    }

    override suspend fun snapshots() = withContext(Dispatchers.IO) { backup.snapshots().map { JsonObject(it - "data") } }
    override suspend fun snapshot() { backup.snapshot() }
    override suspend fun previewBackup(id: String) = backup.previewSnapshot(id)

    private fun issue(error: Exception): Issue = webDavIssue(error) ?: Issue("同步数据处理失败，请检查配置与同步历史。")

    private companion object {
        const val CONFIG = "jhs-native-dav-config"
        val autoDav = booleanPreferencesKey("autoDav")
        val configurationVersion = intPreferencesKey("davConfigurationVersion")
        val lastPhase = stringPreferencesKey("davLastPhase")
        val lastAt = longPreferencesKey("davLastAt")
        val lastCount = intPreferencesKey("davLastCount")
        val lastError = stringPreferencesKey("davLastError")
        val lastBinding = stringPreferencesKey("davLastBinding")
        val legacyResult = stringPreferencesKey("davLastResult")
    }
}
