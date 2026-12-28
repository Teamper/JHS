package io.github.teamper.jhs.mine

import io.github.teamper.jhs.data.JavDbImportProgress
import io.github.teamper.jhs.database.LibraryImportResult
import io.github.teamper.jhs.parsers.JavDbShelf
import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class JavDbImportControllerTest {
    private val summary = LibraryImportResult(1, 2, 3, 0, 1)

    @Test fun duplicateTapCancellationAndLateReturnCannotPublishResults() = runBlocking {
        var started = 0
        val controller = JavDbImportController(this) { report ->
            started++
            report(JavDbImportProgress(JavDbShelf.WANT, 3, 3, 7))
            try { awaitCancellation() } catch (_: CancellationException) { summary }
        }
        controller.start()
        controller.start()
        assertEquals(1, started)
        assertEquals(7, controller.state.value.progress.works)
        controller.cancel()
        yield()
        assertFalse(controller.state.value.busy)
        assertEquals("导入已取消", controller.state.value.message)
        assertNull(controller.state.value.result)
        controller.reset()
        assertEquals(JavDbImportState(), controller.state.value)
    }

    @Test fun failedReadDoesNotLeakTheUrlAndCanBeRetried() = runBlocking {
        var attempts = 0
        val controller = JavDbImportController(this) {
            if (++attempts == 1) throw IOException("private URL")
            summary
        }
        controller.start()
        assertFalse(controller.state.value.busy)
        assertFalse(controller.state.value.message.orEmpty().contains("private"))
        assertNull(controller.state.value.result)
        controller.start()
        assertEquals(summary, controller.state.value.result)
        assertNull(controller.state.value.message)
    }
}
