package io.github.teamper.jhs.mine

import io.github.teamper.jhs.data.DavPhase
import io.github.teamper.jhs.model.CatalogAccessRequired
import io.github.teamper.jhs.session.HttpStatusException
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionOverviewTest {
    @Test fun staleSyncResultsCannotOverrideAMissingOrUnreadableProfile() {
        for (phase in DavPhase.entries) {
            assertEquals(ConnectionState.NOT_SET, davConnection(ConnectionState.NOT_SET, phase))
            assertEquals(ConnectionState.VERIFY, davConnection(ConnectionState.VERIFY, phase))
        }
        assertEquals(ConnectionState.SAVED, davConnection(ConnectionState.SAVED, DavPhase.IDLE))
        assertEquals(ConnectionState.SYNCING, davConnection(ConnectionState.SAVED, DavPhase.RUNNING))
        assertEquals(ConnectionState.FAILED, davConnection(ConnectionState.SAVED, DavPhase.FAILED))
        assertEquals(ConnectionState.CONNECTED, davConnection(ConnectionState.SAVED, DavPhase.SUCCEEDED))
    }

    @Test fun anUnavailableServiceIsNotAnUnconfiguredAccount() = runBlocking {
        assertEquals(ConnectionState.CONNECTED, checkConnection {})
        assertEquals(ConnectionState.NOT_SET, checkConnection { throw CatalogAccessRequired("javdb") })
        assertEquals(ConnectionState.NOT_SET, checkConnection { error("请先连接 123 云盘会话。") })
        assertEquals(ConnectionState.NOT_SET, checkConnection { throw IllegalArgumentException("请先连接 115 云盘会话。") })
        assertEquals(ConnectionState.NOT_SET, checkConnection { throw HttpStatusException(401) })
        assertEquals(ConnectionState.VERIFY, checkConnection { throw HttpStatusException(503) })
        assertEquals(ConnectionState.VERIFY, checkConnection { throw IOException() })
        assertEquals(ConnectionState.VERIFY, checkConnection { error("无法解析") })
    }

    @Test(expected = CancellationException::class)
    fun aCancelledProbeCannotReportAStatus() {
        runBlocking { checkConnection { throw CancellationException() } }
    }
}
