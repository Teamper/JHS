package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.CatalogService
import io.github.teamper.jhs.session.JhsHttp
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryMetadataCacheTest {
    @get:Rule val folder = TemporaryFolder()
    private val file get() = folder.root.resolve("library.jsonl")
    private fun key(i: Int) = LibraryMetadataCache.Key(CatalogQuery(text = "YMDS-$i"), null)
    private fun card(i: Int) = Work("id$i", Source.JAVDB, "YMDS-$i", "标题 $i", "https://javdb.com/v/id$i",
        "https://c0.jdbstatic.com/covers/$i.jpg", "2026-01-01",
        coverAlternates = listOf("https://jdbstatic.com/thumbs/$i.jpg"))

    @Test fun oneThrottledIndexRestoresFiveThousandPublicCardsAfterRestart() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        fun open() = LibraryMetadataCache({ file }, io = dispatcher)
        val cache = open()
        for (i in 0..5000) cache.write(key(i), cache.epoch, card(i).copy(
            note = "private", collections = setOf("private"), personalRating = 3, flags = 1,
            url = "https://javdb.com/v/id$i?token=private#secret", previewRequest = PreviewRequest("private", "secret")))
        runCurrent()
        assertFalse(file.exists())
        advanceUntilIdle()
        assertEquals(file, folder.root.listFiles()!!.single())
        assertTrue(file.length() in 1..4L * 1024 * 1024)
        assertFalse(file.readText().contains(Regex("private|secret|token|personalRating|collections|flags")))
        val restarted = open()
        assertNull(restarted.read(key(0), restarted.epoch))
        for (i in 1..5000) assertEquals(card(i), restarted.read(key(i), restarted.epoch))
    }

    @Test fun byteLimitCorruptIndexAndSessionClearingRetirePendingWrites() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val cache = LibraryMetadataCache({ file }, maxBytes = 350, io = dispatcher)
        file.writeText("{corrupt")
        assertNull(cache.read(key(1), cache.epoch))
        val repository = NetworkCatalogRepository(CatalogService(JhsHttp()), { works, _ -> flowOf(works) },
            appRouter = null, libraryCache = cache)
        for (i in 1..2) cache.write(key(i), cache.epoch, card(i))
        advanceUntilIdle()
        assertTrue(file.length() in 1..350L)
        assertNull(cache.read(key(1), cache.epoch))
        assertEquals(card(2), cache.read(key(2), cache.epoch))
        repository.clearCache("one115")
        assertTrue(file.exists())
        val old = cache.epoch
        cache.write(key(3), old, card(3)).join()
        repository.invalidateSession("javdb")
        cache.write(key(4), old, card(4))
        advanceUntilIdle()
        assertFalse(file.exists())
        for (i in 1..4) assertNull(cache.read(key(i), cache.epoch))
        cache.write(key(1), cache.epoch, card(1))
        advanceUntilIdle()
        assertTrue(file.exists())
        repository.clearCache()
        assertFalse(file.exists())
        assertNull(cache.read(key(1), cache.epoch))
    }
}
