package io.github.teamper.jhs.data

import io.github.teamper.jhs.model.*
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

/**
 * One bounded JSON-lines index in the application's cache directory. All index and file access
 * runs on a serial dispatcher. A generation covers the entire lookup, including its network hops.
 */
class LibraryMetadataCache(
    file: () -> File,
    private val maxEntries: Int = 5_000,
    private val maxBytes: Int = 4 * 1024 * 1024,
    private val io: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
) {
    private val target by lazy(file)
    private val temporary by lazy { File(target.parentFile, target.name + ".tmp") }
    private val scope = CoroutineScope(SupervisorJob() + io)
    private val generation = AtomicLong()
    internal val epoch get() = generation.get()
    private val index = LinkedHashMap<String, ByteArray>(16, .75f, true)
    private var size = 0
    private var loaded = false
    private var writer: Job? = null

    internal data class Key(val query: CatalogQuery, val url: String?) {
        val value = "${query.source}|${query.text}|${url.orEmpty()}"
    }

    internal suspend fun read(key: Key, epoch: Long): Work? = withContext(io) {
        if (epoch != this@LibraryMetadataCache.epoch) return@withContext null
        load()
        val bytes = index[key.value] ?: return@withContext null
        runCatching {
            val row = Json.parseToJsonElement(bytes.decodeToString()).jsonObject
            val number = key.query.text
            val covers = row["covers"].arrayValue().mapNotNull { it.stringValue() }
            Work(row.string("id") ?: number, key.query.source, number, row.string("title") ?: number,
                row.string("url"), covers.firstOrNull(), row.string("date"), coverAlternates = covers.drop(1)).libraryCard()
        }.getOrNull()
    }

    internal fun write(key: Key, epoch: Long, work: Work): Job = scope.launch {
        if (epoch != this@LibraryMetadataCache.epoch || !work.matchesLibrary(key.query)) return@launch
        load()
        val card = work.libraryCard()
        val row = buildJsonObject {
            put("key", key.value)
            if (card.url != null) {
                put("url", card.url)
                put("id", card.id)
            }
            card.realTitle()?.let { put("title", it) }
            card.releaseDate?.let { put("date", it) }
            put("covers", JsonArray(card.libraryCovers().map(::JsonPrimitive)))
        }
        val bytes = (row.toString() + "\n").encodeToByteArray()
        if (bytes.size > maxBytes || index[key.value]?.contentEquals(bytes) == true) return@launch
        insert(key.value, bytes)
        // Start one timer per batch, so continuous scrolling cannot postpone a flush indefinitely.
        if (writer == null) writer = scope.launch {
            delay(500)
            writer = null
            if (epoch == this@LibraryMetadataCache.epoch) save()
        }
    }

    internal fun clear(): Job {
        generation.incrementAndGet()
        return scope.launch {
            writer?.cancel()
            writer = null
            loaded = true
            index.clear()
            size = 0
            target.delete()
            temporary.delete()
        }
    }

    private fun insert(key: String, bytes: ByteArray) {
        size += bytes.size - (index.put(key, bytes)?.size ?: 0)
        while (index.size > maxEntries || size > maxBytes) size -= index.remove(index.keys.first())!!.size
    }

    private fun load() {
        if (loaded) return
        loaded = true
        try {
            if (!target.isFile) return
            require(target.length() <= maxBytes)
            target.forEachLine { line ->
                val key = requireNotNull(Json.parseToJsonElement(line).jsonObject.string("key"))
                insert(key, (line + "\n").encodeToByteArray())
            }
        } catch (_: Exception) {
            index.clear()
            size = 0
            target.delete()
        }
    }

    private fun save() {
        try {
            target.parentFile?.mkdirs()
            temporary.outputStream().buffered().use { out -> index.values.forEach { out.write(it) } }
            Files.move(temporary.toPath(), target.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        } catch (_: Exception) {
            temporary.delete()
        }
    }
}
