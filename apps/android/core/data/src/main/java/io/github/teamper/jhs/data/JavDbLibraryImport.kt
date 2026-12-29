package io.github.teamper.jhs.data

import io.github.teamper.jhs.database.LibraryImportResult
import io.github.teamper.jhs.database.StateService
import io.github.teamper.jhs.database.libraryNumberAliases
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.JavDbImportPage
import io.github.teamper.jhs.parsers.JavDbLibraryReader
import io.github.teamper.jhs.parsers.JavDbShelf
import io.github.teamper.jhs.sync.sha256
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

data class JavDbImportProgress(
    val shelf: JavDbShelf? = null, val page: Int = 0, val totalPages: Int = 0,
    val works: Int = 0, val lists: Int = 0, val saving: Boolean = false,
)

internal class JavDbImportBuffer(private val identity: String) {
    private val byId = mutableMapOf<String, String>()
    val works = linkedMapOf<String, Work>()
    val collections = linkedMapOf<String, String>()
    var skipped = 0
        private set
    var progress = JavDbImportProgress()
        private set

    fun add(page: JavDbImportPage) {
        val collection = page.list?.let {
            // Keep remote identifiers and account details out of the portable library.
            val id = "j" + sha256("javdb-list-v1|" + identity + "|" + it.id).take(31)
            collections[id] = it.name.trim().take(80).dropLastWhile(Char::isHighSurrogate)
            id
        }
        val flags = when (page.shelf) {
            JavDbShelf.WANT -> Status.FAVORITE.bit
            JavDbShelf.WATCHED -> Status.WATCHED.bit
            else -> 0
        }
        skipped += page.skipped
        for (work in page.works) {
            val key = libraryNumberAliases(requireNotNull(normalizeNumber(work.number))).minBy(String::length)
            require(byId.put(work.id, key).let { it == null || it == key }) { "原站作品番号发生变化。" }
            val old = works[key]
            val members = old?.collections.orEmpty()
            works[key] = (old ?: work).copy(
                flags = (old?.flags ?: 0) or flags,
                collections = if (collection == null) members else members + collection,
            )
        }
        progress = JavDbImportProgress(page.shelf, page.page, progress.totalPages + 1, works.size, collections.size)
    }
}

class JavDbLibraryImport(
    private val reader: JavDbLibraryReader,
    private val links: JavDbLinkStore,
    private val state: StateService,
) {
    suspend fun actors(report: (Int, Int) -> Unit): Int = withContext(Dispatchers.IO) {
        val version = reader.generation()
        val identity = reader.identity(version)
        suspend fun checkSession() {
            currentCoroutineContext().ensureActive()
            if (!links.matches(identity) || reader.generation() != version) throw CatalogAccessRequired("javdb")
        }
        checkSession()
        val actors = reader.readActors(identity, version, report)
        checkSession()
        state.importActors(actors, ::checkSession)
    }

    suspend fun run(report: (JavDbImportProgress) -> Unit): LibraryImportResult = withContext(Dispatchers.IO) {
        val version = reader.generation()
        val identity = reader.identity(version)
        suspend fun checkSession() {
            currentCoroutineContext().ensureActive()
            if (!links.matches(identity) || reader.generation() != version) throw CatalogAccessRequired("javdb")
        }
        checkSession()
        val buffer = JavDbImportBuffer(identity)
        reader.read(identity, version) { page ->
            buffer.add(page)
            report(buffer.progress)
        }
        checkSession()
        report(buffer.progress.copy(saving = true))
        val result = state.importLibrary(buffer.works.values, buffer.collections, ::checkSession)
        result.copy(skipped = result.skipped + buffer.skipped)
    }
}
