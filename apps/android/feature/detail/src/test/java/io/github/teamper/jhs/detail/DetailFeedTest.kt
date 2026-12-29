package io.github.teamper.jhs.detail

import io.github.teamper.jhs.cloud.DownloadReceipt
import io.github.teamper.jhs.cloud.CloudAccessRequired
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.SheetSource
import java.io.File
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class DetailFeedTest {
    private val target = DetailSheet.Target("ABC-123", SheetSource.entries, manual = false)

    @Test fun viewportJitterKeepsLoadingButPauseCancelsAndDiscardsLateFiles() = runBlocking {
        val files = List(2) { File.createTempFile("jhs-deferred", ".img") }
        val finish = CompletableDeferred<Unit>()
        var calls = 0
        val sheet = DetailSheet(this) { _, _, _ ->
            val index = calls++
            if (index == 0) withContext(NonCancellable) { finish.await() }
            SheetImage(files[index], 512, 8192)
        }
        try {
            sheet.configure(target, visible = true)
            sheet.resume()
            yield()
            assertEquals(0, calls)
            sheet.viewport(true)
            yield()
            assertTrue(sheet.state.value.loading)
            sheet.viewport(false)
            assertTrue(sheet.state.value.loading)
            sheet.pause()
            assertFalse(sheet.state.value.loading)
            sheet.viewport(true)
            yield()
            assertEquals(1, calls)
            sheet.resume()
            yield()
            finish.complete(Unit)
            yield()
            assertEquals(2, calls)
            assertFalse(files.first().exists())
            assertEquals(files.last(), sheet.state.value.image?.file)
            sheet.viewport(false)
            assertTrue(files.last().exists())
            sheet.close()
            assertFalse(files.last().exists())
        } finally {
            finish.complete(Unit)
            sheet.close()
            files.forEach { it.delete() }
        }
    }

    @Test fun previewStartsImmediatelyButManualModeRequiresExplicitLoadEvenWhenNearby() = runBlocking {
        var calls = 0
        val sheet = DetailSheet(this, initiallyNearby = true) { _, _, _ -> calls++; awaitCancellation() }
        try {
            sheet.configure(target, true)
            yield()
            assertEquals(1, calls)
            sheet.configure(target.copy(manual = true), true)
            assertFalse(sheet.state.value.loading)
            sheet.viewport(true)
            sheet.resume()
            yield()
            assertEquals(1, calls)
            sheet.request(target.allowed.first(), refresh = false)
            yield()
            assertEquals(2, calls)
            sheet.pause()
            sheet.resume()
            yield()
            assertEquals(2, calls)
        } finally { sheet.close() }
    }

    @Test fun sweepsRemoveOnlyUnownedSheetFilesAndKeepInFlightAndDisplayedFiles() {
        val cache = java.nio.file.Files.createTempDirectory("jhs-sheet-cache").toFile()
        val writing = SheetFiles.create(cache)
        val displayed = SheetImage(SheetFiles.create(cache), 512, 8192)
        try {
            val orphan = File.createTempFile("jhs-sheet-", ".img", writing.parentFile)
            val legacy = File.createTempFile("jhs-sheet-", ".img", cache)
            val other = listOf(cache.resolve("jhs-sheet-log.json"), cache.resolve("jhs-backup.img"),
                writing.resolveSibling("unrelated.img"), cache.resolve("coil3_disk_cache/jhs-sheet-123.img"))
            other.forEach { it.parentFile!!.mkdirs(); it.writeText("retained") }
            repeat(2) { SheetLoader.clearOrphans(cache) }
            assertFalse(orphan.exists())
            assertFalse(legacy.exists())
            assertTrue(other.all { it.readText() == "retained" })
            assertTrue(writing.exists())
            assertTrue(displayed.file.exists())
            displayed.release()
            assertFalse(displayed.file.exists())
            assertTrue(writing.exists())
        } finally {
            SheetFiles.release(writing)
            displayed.release()
            cache.deleteRecursively()
        }
    }

    @Test fun automaticSheetsOnlyLoadOnceAndAnExplicitRetryCanRefreshAMiss() = runBlocking {
        val calls = mutableListOf<Pair<SheetSource, Boolean>>()
        val finish = CompletableDeferred<Unit>()
        val sheet = DetailSheet(this) { _, source, refresh ->
            calls += source to refresh
            finish.await()
            null
        }
        sheet.configure(target, false)
        assertTrue(calls.isEmpty())
        sheet.resume()
        yield()
        assertTrue(calls.isEmpty())
        sheet.viewport(true)
        yield()
        repeat(3) {
            sheet.resume()
            sheet.request(SheetSource.JAVSTORE, true)
        }
        assertTrue(sheet.state.value.loading)
        finish.complete(Unit)
        yield()
        sheet.pause()
        sheet.resume()
        sheet.request(SheetSource.JAVSTORE, false)
        yield()
        assertEquals(SheetSource.entries.map { it to false }, calls)
        assertNotNull(sheet.state.value.error)
        sheet.request(SheetSource.JAVSTORE, true)
        yield()
        assertEquals(SheetSource.JAVSTORE to true, calls.last())
        assertEquals(4, calls.size)
    }

    @Test fun sourceSwitchDiscardsLateFilesAndKeepsTheCurrentImageWhenPolicyChanges() = runBlocking {
        val late = File.createTempFile("jhs-late", ".img")
        val active = File.createTempFile("jhs-active", ".img")
        val finish = CompletableDeferred<Unit>()
        val sheet = DetailSheet(this) { _, source, _ ->
            if (source == SheetSource.JAVSTORE) {
                withContext(NonCancellable) { finish.await() }
                SheetImage(late, 900, 1600)
            } else SheetImage(active, 900, 1800)
        }
        try {
            sheet.configure(target, true)
            sheet.viewport(true)
            yield()
            sheet.request(SheetSource.PROJECTJAV, false)
            yield()
            finish.complete(Unit)
            yield()
            sheet.configure(target.copy(allowed = listOf(SheetSource.PROJECTJAV), manual = true), true)
            assertFalse(late.exists())
            assertTrue(active.exists())
            assertEquals(active, sheet.state.value.image?.file)
            sheet.request(SheetSource.JAVFREE, true)
            assertEquals(SheetSource.PROJECTJAV, sheet.state.value.selected)
            sheet.configure(target.copy(allowed = emptyList()), true)
            assertFalse(active.exists())
            assertNull(sheet.state.value.selected)
        } finally {
            finish.complete(Unit)
            sheet.close()
            active.delete()
            late.delete()
        }
    }

    @Test fun firstReviewPageLoadsOncePreservesInlineReviewsAndRetriesLogin() = runBlocking {
        val inline = Comment("甲", "短评", "", "a")
        var requests = 0
        val pager = DetailPager(this, Comment::key) { page ->
            assertEquals(1, page)
            when (++requests) {
                1 -> throw CatalogAccessRequired("javdb")
                2 -> DetailBatch(emptyList())
                else -> DetailBatch(listOf(inline, inline))
            }
        }
        pager.reset(true, listOf(inline))
        repeat(2) { pager.resume() }
        yield()
        assertEquals("javdb", pager.state.value.issue?.loginSite)
        assertEquals(listOf(inline), pager.state.value.items)
        pager.next()
        yield()
        assertEquals(listOf(inline), pager.state.value.items)
        assertNull(pager.state.value.issue)
        pager.reset(true)
        repeat(2) { pager.resume() }
        yield()
        assertEquals(listOf(inline), pager.state.value.items)
        assertEquals(3, requests)
        assertNull(pager.state.value.next)
    }

    @Test fun dockSeparatesSearchFromSubmissionAndMatchesReceiptsByProviderAndHash() {
        val hash = "a".repeat(40)
        val magnet = Magnet("magnet:?xt=urn:btih:" + hash.uppercase(), "ABC-123")
        val received = DownloadReceipt("1", "ABC-123", "one115", hash, DownloadState.SUBMITTED, 1)
        val complete = received.copy(key = "2", state = DownloadState.COMPLETED, submittedAt = 2)
        val other = complete.copy(key = "3", site = "pan123", submittedAt = 4)
        val different = complete.copy(key = "4", hash = "b".repeat(40), submittedAt = 5)
        val rows = listOf(received, other, complete, different)
        assertEquals(listOf(other, complete, received), rows.receiptsFor(magnet))
        assertEquals(listOf(received, other, complete), rows.dockReceipts(listOf(magnet), null))
        assertTrue(listOf(different).dockReceipts(listOf(magnet), null).isEmpty())
        assertTrue(rows.dockReceipts(listOf(magnet.copy(uri = "bad")), null).isEmpty())
        assertEquals(rows, rows.dockReceipts(emptyList(), null))
        val previous = received.copy(attemptId = "previous", state = DownloadState.FAILED)
        assertEquals(listOf(previous), rows.dockReceipts(listOf(magnet), previous))
        assertEquals(listOf(received), rows.dockReceipts(listOf(magnet), received.copy(state = DownloadState.PENDING)))
        val idle = MagnetPreview()
        assertEquals("离线下载", downloadLabel(idle, null))
        assertEquals("搜索中", downloadLabel(idle.copy(searching = "BTSOW"), complete))
        assertEquals("连接 123", downloadLabel(idle.copy(loginSite = "pan123"), complete))
        assertEquals("one115", issue(CloudAccessRequired("one115"), "投递失败").loginSite)
        assertNull(issue(IllegalStateException("服务不可用"), "投递失败").loginSite)
        val sending = idle.copy(submitting = DetailUiEvent.SubmitMagnet("one115", magnet))
        assertEquals("投递中", downloadLabel(sending, received.copy(state = DownloadState.PENDING)))
        assertEquals("已投递", downloadLabel(idle, received))
        assertEquals("已完成", downloadLabel(idle, complete))
        assertEquals("待核实", downloadLabel(idle, received.copy(state = DownloadState.PENDING)))
        assertNull(Work("a", Source.JAVDB, "JAVDB-ABC", "样本").searchNumber())
    }
}
