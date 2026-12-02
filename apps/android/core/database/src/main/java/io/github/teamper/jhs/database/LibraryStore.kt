package io.github.teamper.jhs.database

import androidx.room.RoomRawQuery
import androidx.room.Transactor
import androidx.room.useWriterConnection
import io.github.teamper.jhs.model.*
import java.text.Normalizer
import java.time.OffsetDateTime
import java.util.Locale
import kotlinx.serialization.json.*

class LibraryStore(private val database: LibraryDatabase) {
    internal val dao = database.library()

    suspend fun <T> atomic(action: suspend LibraryStore.() -> T): T =
        database.useWriterConnection { writer ->
            writer.withTransaction(Transactor.SQLiteTransactionType.IMMEDIATE) { action(this@LibraryStore) }
        }

    suspend fun data(): Map<String, JsonElement> {
        val domains = dao.domains().associate { it.key to Json.parseToJsonElement(it.value) }
        val works = dao.works()
        return if (works.isEmpty() && "data_version" !in domains) domains
            else domains + ("car_list" to JsonArray(works.map { Json.parseToJsonElement(it.value) }))
    }

    suspend fun domain(key: String): JsonElement? = dao.domain(key)?.let(Json::parseToJsonElement)

    suspend fun store(key: String, value: JsonElement) = dao.putDomains(listOf(DomainRow(key, value.toString())))

    suspend fun apply(domains: Map<String, JsonElement>) {
        val pending = domains.filterKeys { it != "car_list" }
        val ratings = (domains["personal_ratings"] ?: domain("personal_ratings")).objectValue()
        dao.putDomains(pending.map { DomainRow(it.key, it.value.toString()) })
        val works = domains["car_list"] as? JsonArray
        if (works != null) {
            dao.clearWorks()
            dao.insertWorks(works.map { value ->
                val number = normalizeNumber(value.objectValue().string("carNum"))
                workRow(value, ratings[number].objectValue().number("rating")?.toInt())
            })
        } else if ("personal_ratings" in domains) {
            for (row in dao.works()) {
                val score = ratings[row.number].objectValue().number("rating")?.toInt()
                if (row.rating != score) dao.putWork(row.copy(rating = score))
            }
        }
    }

    suspend fun query(query: LibraryQuery): List<Work> {
        val terms = mutableListOf<String>()
        val args = mutableListOf<String>()
        val text = searchable(query.text.trim())
        if (text.isNotEmpty()) {
            if (text.codePointCount(0, text.length) >= 3) {
                terms += "position IN (SELECT rowid FROM works_fts WHERE works_fts MATCH ?)"
                args += "\"" + text.replace("\"", "\"\"") + "\""
            } else {
                terms += "instr(search, ?) > 0"
                args += text
            }
        }
        val flags = query.flags
        if (flags != 0) terms += "flags & $flags = $flags"
        if (query.unrated) terms += "rating IS NULL"
        if (query.rated) terms += "rating IS NOT NULL"
        query.collection?.let {
            terms += "EXISTS (SELECT 1 FROM json_each(collectionMembership) WHERE [key] = ? AND type = 'true')"
            args += it
        }
        val sort = when (query.sort) {
            LibrarySort.RECENT -> "modified DESC, position DESC"
            LibrarySort.RELEASE -> "released DESC, position DESC"
            LibrarySort.NUMBER -> "sortNumber, position"
        }
        val where = terms.takeIf(List<String>::isNotEmpty)?.joinToString(" AND ", " WHERE ").orEmpty()
        val limit = query.limit.coerceIn(1, 1_000)
        return dao.search(RoomRawQuery("SELECT * FROM works$where ORDER BY $sort LIMIT $limit") { statement ->
            args.forEachIndexed { index, arg -> statement.bindText(index + 1, arg) }
        }).map { savedWork(Json.parseToJsonElement(it.value).objectValue(), it.position, it.rating) }
    }

    suspend fun byNumbers(numbers: List<String>): Map<String, Work> =
        numbers.distinct().chunked(500).flatMap { dao.byNumbers(it) }.associate { row ->
            requireNotNull(row.number) to savedWork(Json.parseToJsonElement(row.value).objectValue(), row.position, row.rating)
        }

    suspend fun operations() = dao.operations()

    suspend fun collectionIds(): List<String> =
        dao.collectionIds(RoomRawQuery("SELECT DISTINCT j.[key] FROM works, json_each(works.collectionMembership) AS j WHERE j.type = 'true'"))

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
}
