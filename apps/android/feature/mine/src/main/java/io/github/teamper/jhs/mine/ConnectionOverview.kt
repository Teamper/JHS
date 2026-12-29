package io.github.teamper.jhs.mine

import io.github.teamper.jhs.cloud.CloudAccessRequired
import io.github.teamper.jhs.cloud.CloudRepository
import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.data.JavDbLinkStore
import io.github.teamper.jhs.data.SyncRepository
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.parsers.JavDbRepository
import io.github.teamper.jhs.session.HttpStatusException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.withContext

enum class ConnectionState(val label: String) {
    CHECKING("检测中"), NOT_SET("未配置"), CONNECTED("已连接"), SAVED("已配置"),
    VERIFY("待核实"), SYNCING("同步中"), FAILED("同步失败"),
}

// Only status values reach Compose. Collection is scoped to the resumed settings page.
class ConnectionOverview(
    links: JavDbLinkStore, javdb: JavDbRepository, cloud: CloudRepository, sync: SyncRepository,
) {
    private val account = links.options.map { it.bound }.distinctUntilChanged().map { bound ->
        if (bound) checkConnection { javdb.account() } else ConnectionState.NOT_SET
    }.onStart { emit(ConnectionState.CHECKING) }

    private fun drive(site: String, cloud: CloudRepository) = flow {
        emit(ConnectionState.CHECKING)
        emit(checkConnection { cloud.probe(site) })
    }

    private val profile = sync.configurationChanges.map {
        try {
            if (sync.profile() == null) ConnectionState.NOT_SET else ConnectionState.SAVED
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { ConnectionState.VERIFY }
    }.onStart { emit(ConnectionState.CHECKING) }

    val states = combine(account, drive("one115", cloud), drive("pan123", cloud), profile, sync.status) {
            javdbState, one115, pan123, saved, status ->
        mapOf("javdb" to javdbState, "one115" to one115, "pan123" to pan123,
            "dav" to davConnection(saved, status.phase))
    }
}

internal fun davConnection(profile: ConnectionState, phase: DavPhase): ConnectionState =
    if (profile != ConnectionState.SAVED) profile else when (phase) {
        DavPhase.IDLE -> ConnectionState.SAVED
        DavPhase.RUNNING -> ConnectionState.SYNCING
        DavPhase.SUCCEEDED -> ConnectionState.CONNECTED
        DavPhase.FAILED -> ConnectionState.FAILED
    }

internal suspend fun checkConnection(check: suspend () -> Unit): ConnectionState = try {
    withContext(Dispatchers.IO) { check() }
    ConnectionState.CONNECTED
} catch (cancel: CancellationException) {
    throw cancel
} catch (error: Exception) {
    connectionFailure(error)
}

internal fun connectionFailure(error: Exception) = when {
    error is CatalogAccessRequired || error is CloudAccessRequired || (error is HttpStatusException && error.code == 401) -> ConnectionState.NOT_SET
    // Older repository implementations used local precondition failures.
    (error is IllegalStateException || error is IllegalArgumentException) &&
        error.message in setOf("请先连接 115 云盘会话。", "请先连接 123 云盘会话。") -> ConnectionState.NOT_SET
    else -> ConnectionState.VERIFY
}
