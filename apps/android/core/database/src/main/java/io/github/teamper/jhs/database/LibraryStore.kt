package io.github.teamper.jhs.database

import androidx.room.RoomRawQuery
import androidx.room.Transactor
import androidx.room.useReaderConnection
import androidx.room.useWriterConnection
import io.github.teamper.jhs.model.*
import java.text.Normalizer
import java.time.OffsetDateTime
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.*

class LibraryStore(private val database: LibraryDatabase) {
    internal val dao = database.library()

    suspend fun <T> atomic(action: suspend LibraryStore.() -> T): T =
        database.useWriterConnection { writer ->
            if (writer.inTransaction()) return@useWriterConnection action(this@LibraryStore)
            try {
                writer.withTransaction(Transactor.SQLiteTransactionType.IMMEDIATE) { action(this@LibraryStore) }
            } finally {
                database.invalidationTracker.refreshAsync()
            }
        }

    suspend fun data(): Map<String, JsonElement> {
        val domains = dao.domains().associate { it.key to Json.parseToJsonElement(it.value) }
        val works = dao.works()
        return if (works.isEmpty() && "data_version" !in domains) domains
            else domains + ("car_list" to JsonArray(works.map { Json.parseToJsonElement(it.value) }))
    }

    // Called inside the sync transaction. Never load snapshots, sync state or derived work columns here.
    suspend fun syncData(): JsonObject {
        val keys = (PortableData.keys - "car_list" + "data_version").toList()
        val domains = dao.selectedDomains(keys).associateTo(linkedMapOf()) { it.key to Json.parseToJsonElement(it.value) }
        val works = mutableListOf<JsonElement>()
        var after = Long.MIN_VALUE
        while (true) {
            val rows = dao.workValues(after)
            if (rows.isEmpty()) break
            rows.forEach { works.add(Json.parseToJsonElement(it.value)) }
            after = rows.last().position
        }
        if (works.isNotEmpty() || "data_version" in domains) domains["car_list"] = JsonArray(works)
        return JsonObject(domains)
    }

    suspend fun domainBytes(key: String) = dao.domainBytes(key)
    suspend fun storeBytes(key: String, value: ByteArray) = dao.putDomainBytes(key, value)

    suspend fun confirmUpload(key: String, name: String, confirmed: JsonObject) {
        check(dao.confirmUpload(key, name, confirmed.toString(), System.currentTimeMillis()) == 1)
    }

    suspend fun domain(key: String): JsonElement? = dao.domain(key)?.let(Json::parseToJsonElement)

    suspend fun store(key: String, value: JsonElement) =
        if (key == "personal_ratings") apply(mapOf(key to value))
        else atomic { dao.putDomains(listOf(DomainRow(key, value.toString()))) }

    suspend fun apply(domains: Map<String, JsonElement>): Unit = atomic {
        val pending = domains.filterKeys { it != "car_list" }
        val works = domains["car_list"] as? JsonArray
        val previousRatings = if (works != null || "personal_ratings" in domains) domain("personal_ratings").objectValue()
            else JsonObject(emptyMap())
        val ratings = (domains["personal_ratings"] ?: previousRatings).objectValue()
        dao.putDomains(pending.map { DomainRow(it.key, it.value.toString()) })
        if (works != null) {
            dao.clearWorks()
            for (batch in works.asSequence().chunked(500)) {
                dao.insertWorks(batch.map { value ->
                    val number = normalizeNumber(value.objectValue().string("carNum"))
                    workRow(value, ratings[number].objectValue().number("rating")?.toInt())
                })
            }
        } else if (ratings != previousRatings) {
            val changed = (previousRatings.keys + ratings.keys).filter { previousRatings[it] != ratings[it] }
            for (batch in changed.chunked(500)) {
                for (row in dao.byNumbers(batch)) {
                    val score = ratings[row.number].objectValue().number("rating")?.toInt()
                    if (row.rating != score) dao.putWork(row.copy(rating = score))
                }
            }
        }
    }

    // Older builds indexed JAVDB-A_B as JAVDB-A-B. Rebuild only the derived columns,
    // preserving V4 payloads and row positions, in the same transaction as the FTS update.
    suspend fun refreshJavDbIndexes() = atomic {
        val candidates = dao.search(RoomRawQuery("SELECT * FROM works WHERE number GLOB 'JAVDB-*'"))
        var ratings: JsonObject? = null
        for (row in candidates) {
            val value = Json.parseToJsonElement(row.value)
            val number = normalizeNumber(value.objectValue().string("carNum"))
            if (number == row.number) continue
            if (ratings == null) ratings = domain("personal_ratings").objectValue()
            val score = ratings[number].objectValue().number("rating")?.toInt()
            dao.putWork(workRow(value, score, row.position))
        }
    }

    suspend fun query(query: LibraryQuery): List<Work> = database.useReaderConnection { reader ->
        reader.withTransaction(Transactor.SQLiteTransactionType.DEFERRED) {
            require(query.limit > 0 && query.offset >= 0)
            val ratings = standaloneRatings(query)
            // Virtual ratings and saved rows must be paged in one order.
            val window = if (ratings.isEmpty()) query else query.copy(limit = query.offset + query.limit, offset = 0)
            val rows = dao.search(searchQuery(window))
            mergeLibraryRows(rows, ratings, query).map(::work)
        }
    }

    private suspend fun standaloneRatings(query: LibraryQuery) =
        if (query.includesRatingOnly()) dao.ratingOnly(RoomRawQuery("""
            SELECT j.[key] AS number, json_extract(j.value, '$.rating') AS rating,
                json_extract(j.value, '$.updatedAt') AS updatedAt $ORPHAN_RATINGS
        """)) else emptyList()

    suspend fun matchingNumbers(query: LibraryQuery): List<String> = database.useReaderConnection { reader ->
        reader.withTransaction(Transactor.SQLiteTransactionType.DEFERRED) {
            val saved = dao.rankedNumbers(searchQuery(query, numbersOnly = true))
            val virtual = virtualRows(standaloneRatings(query), query)
            val ordered = if (virtual.isEmpty()) saved else (saved + virtual).sortedWith(libraryOrder(query))
            ordered.mapNotNull { it.number?.takeIf(::eligibleNumber) }
        }
    }

    private fun workChanges() = database.invalidationTracker.createFlow("works", "jhs_values")
        .workInvalidations { dao.domain("personal_ratings") }

    fun observeMatchingNumbers(query: LibraryQuery) = workChanges().map { matchingNumbers(query) }.distinctUntilChanged()

    // Append only the next range. A Room invalidation discards cached pages so
    // edits that affect sorting or membership cannot shift rows between pages.
    @OptIn(ExperimentalCoroutinesApi::class)
    fun observeWorks(query: LibraryQuery, limits: Flow<Int> = flowOf(query.limit)) =
        workChanges().flatMapLatest {
            var loaded = emptyList<Work>()
            limits.map { limit ->
                val start = loaded.size
                loaded = if (limit <= start) loaded.take(limit)
                    else loaded + query(query.copy(offset = query.offset + start, limit = limit - start))
                loaded
            }
        }.flowOn(Dispatchers.Default)

    fun observeCount() = workChanges().map {
        dao.count(RoomRawQuery("SELECT (SELECT COUNT(*) FROM works) + (SELECT COUNT(*) $ORPHAN_RATINGS)"))
    }.distinctUntilChanged()

    fun observeDomains(vararg keys: String) = dao.observeDomains(keys.toList()).distinctUntilChanged()
        .map { rows -> rows.associate { it.key to Json.parseToJsonElement(it.value) } }.distinctUntilChanged().flowOn(Dispatchers.Default)

    fun observeDomain(key: String) = observeDomains(key).map { it[key] }

    fun observeWorksByNumber(numbers: List<String>) = if (numbers.isEmpty()) flowOf(emptyMap<String, Work>())
        else workChanges().map { byNumbers(numbers) }.distinctUntilChanged().flowOn(Dispatchers.Default)

    fun observeOperations() = dao.observeOperations().distinctUntilChanged()

    fun observeCollectionIds() = database.invalidationTracker.createFlow("works").map { collectionIds() }.distinctUntilChanged()

    private fun searchQuery(query: LibraryQuery, numbersOnly: Boolean = false): RoomRawQuery {
        val terms = mutableListOf<String>()
        val args = mutableListOf<String>()
        val text = searchable(query.text.trim())
        val numbers = query.numberVariants()
        val identity = "number IN (" + numbers.joinToString(",") { "?" } + ")"
        if (query.exactNumber && numbers.isNotEmpty()) {
            terms += identity
            args += numbers
        } else if (text.isNotEmpty()) {
            val match = if (text.codePointCount(0, text.length) >= 3) {
                args += "\"" + text.replace("\"", "\"\"") + "\""
                "position IN (SELECT rowid FROM works_fts WHERE works_fts MATCH ?)"
            } else {
                args += text
                "instr(search, ?) > 0"
            }
            if (numbers.size > 1) {
                terms += "($match OR $identity)"
                args += numbers
            } else terms += match
        }
        val flags = query.flags
        if (flags != 0) terms += "flags & $flags = $flags"
        if (query.excludedFlags != 0) terms += "flags & ${query.excludedFlags} = 0"
        if (query.unrated) terms += "rating IS NULL"
        if (query.rated) terms += "rating IS NOT NULL"
        query.collection?.let {
            terms += "EXISTS (SELECT 1 FROM json_each(collectionMembership) WHERE [key] = ? AND type = 'true')"
            args += it
        }
        if (numbersOnly) {
            terms += "number IS NOT NULL AND json_type(value, '$.stateEligibility.eligible') IS NOT 'false'"
            // A number is the V4 edit identity. Never let a duplicate outside the filter receive the edit.
            terms += "NOT EXISTS (SELECT 1 FROM works AS other WHERE other.number = works.number AND other.position <> works.position)"
        }
        val sort = when (query.sort) {
            LibrarySort.RECENT -> "modified DESC, position DESC"
            LibrarySort.RELEASE -> "released DESC, position DESC"
            LibrarySort.NUMBER -> "sortNumber, position"
        }
        val where = terms.takeIf(List<String>::isNotEmpty)?.joinToString(" AND ", " WHERE ").orEmpty()
        val priority = if (numbers.isEmpty()) "" else {
            args += numbers
            "CASE WHEN $identity THEN 0 ELSE 1 END, "
        }
        val fields = if (numbersOnly) "position, number, sortNumber, modified, released" else "*"
        val page = if (numbersOnly) "" else " LIMIT ${query.limit} OFFSET ${query.offset}"
        return RoomRawQuery("SELECT $fields FROM works$where ORDER BY $priority$sort$page") { statement ->
            args.forEachIndexed { index, arg -> statement.bindText(index + 1, arg) }
        }
    }

    private fun work(row: WorkRow) = savedWork(Json.parseToJsonElement(row.value).objectValue(), row.position, row.rating)
        .let { if (row.position < 0) it.copy(ratingOnly = true) else it }

    // Remote actions must see duplicate rows and both FC2 forms, even when a map would hide them.
    suspend fun remoteCandidates(number: String): List<Work> {
        val keys = libraryNumberAliases(number)
        val rows = dao.byNumbers(keys)
        if (rows.isNotEmpty()) return rows.map(::work)
        return byNumbers(keys).values.toList() // Include an existing standalone personal rating.
    }

    suspend fun byNumbers(numbers: List<String>): Map<String, Work> {
        val keys = numbers.distinct()
        val result = keys.chunked(500).flatMap { dao.byNumbers(it) }.associateTo(mutableMapOf()) { row ->
            requireNotNull(row.number) to work(row)
        }
        if (result.size < keys.size) {
            val ratings = domain("personal_ratings").objectValue()
            for (key in keys) {
                if (key in result) continue
                val score = ratings[key].objectValue().number("rating")?.toInt() ?: continue
                result[key] = Work(key, sourceOf(null, key), key, key, personalRating = score, ratingOnly = true)
            }
        }
        return result
    }

    suspend fun operations() = dao.operations()

    internal suspend fun collectionMembers(id: String) = dao.search(RoomRawQuery(
        "SELECT * FROM works WHERE EXISTS (SELECT 1 FROM json_each(collectionMembership) WHERE [key] = ? AND type = 'true')",
    ) { it.bindText(1, id) })

    suspend fun collectionIds(): List<String> =
        dao.collectionIds(RoomRawQuery("SELECT DISTINCT j.[key] FROM works, json_each(works.collectionMembership) AS j WHERE j.type = 'true'"))
}

// Room reports table changes, including visits, preferences and audit writes in jhs_values.
// Compare just the raw ratings domain before restarting pagination or reloading any card overlay.
internal fun Flow<Set<String>>.workInvalidations(readRatings: suspend () -> String?): Flow<Unit> = flow {
    var previous: String? = null
    collect { tables ->
        val ratings = if ("jhs_values" in tables) readRatings() else previous
        if ("works" in tables || ratings != previous) emit(Unit)
        previous = ratings
    }
}

// FC2 IDs have both forms in existing V4 records. Match aliases at query
// time, keeping the stored identity stable for edits, undo and sync.
private fun LibraryQuery.numberVariants(): List<String> {
    val number = priorityNumber ?: return emptyList()
    return if (number.startsWith("FC2-PPV-")) listOf(number, number.replaceFirst("FC2-PPV-", "FC2-"))
    else listOf(number)
}

private fun LibraryQuery.includesRatingOnly() = flags == 0 && collection == null && !unrated

internal fun mergeLibraryRows(rows: List<WorkRow>, ratings: List<RatingRow>, query: LibraryQuery): List<WorkRow> {
    if (!query.includesRatingOnly() || ratings.isEmpty()) return rows
    // The first limit real rows already include every candidate for the combined first page.
    return (rows + virtualRows(ratings, query)).sortedWith(libraryOrder(query)).drop(query.offset).take(query.limit)
}

private fun virtualRows(ratings: List<RatingRow>, query: LibraryQuery): List<WorkRow> {
    val text = searchable(query.text.trim())
    val numbers = query.numberVariants()
    return ratings.mapIndexedNotNull { index, item ->
        if (item.number !in numbers && (query.exactNumber || !searchable(item.number).contains(text))) return@mapIndexedNotNull null
        workRow(buildJsonObject {
            put("carNum", item.number)
            put("updateDate", item.updatedAt)
        }, item.rating, position = -1L - index)
    }
}

private fun libraryOrder(query: LibraryQuery): Comparator<LibraryRank> {
    val numbers = query.numberVariants()
    val order = when (query.sort) {
        LibrarySort.RECENT -> compareByDescending<LibraryRank> { it.modified }.thenByDescending { it.position }
        LibrarySort.RELEASE -> compareByDescending<LibraryRank> { it.released }.thenByDescending { it.position }
        LibrarySort.NUMBER -> compareBy<LibraryRank> { it.sortNumber }.thenBy { it.position }
    }
    return if (numbers.isEmpty()) order else compareByDescending<LibraryRank> { it.number in numbers }.then(order)
}

internal fun workRow(value: JsonElement, rating: Int?, position: Long = 0): WorkRow {
    val row = value.objectValue()
    val work = savedWork(row, position, rating)
    val dates = row.string("updateDate") ?: row.string("createDate")
    val modified = dates?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }
    val sorting = work.number?.replace(Regex("[0-9]+")) { it.value.padStart(10, '0') }
    val text = listOf(work.number.orEmpty(), work.title, work.actorNames.joinToString(" "), work.note).joinToString(" ")
    return WorkRow(position, value.toString(), work.number, sorting, searchable(text), modified, work.releaseDate,
        work.flags, row["collectionMembership"].objectValue().toString(), work.note, rating)
}

private fun searchable(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFKC).uppercase(Locale.ROOT)
