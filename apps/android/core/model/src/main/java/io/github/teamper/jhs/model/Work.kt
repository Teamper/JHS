package io.github.teamper.jhs.model

import androidx.compose.runtime.Immutable
import java.text.Normalizer
import java.util.Locale
import kotlinx.serialization.json.*

enum class Source(val label: String, val origin: String) {
    JAVDB("JavDB", "https://javdb.com"),
    JAVBUS("JavBus", "https://www.javbus.com"),
    FC2("FC2", "https://javdb.com");

    val online: Boolean get() = this != JAVBUS
    val sessionSite: String get() = "javdb"
}

enum class Status(val bit: Int, val key: String, val label: String, val legacy: String) {
    FAVORITE(1, "favorite", "收藏", "favorite"),
    DOWNLOADED(2, "downloaded", "已下载", "hasDown"),
    WATCHED(4, "watched", "已看", "hasWatch"),
    BLOCKED(8, "blocked", "屏蔽", "filter"),
}

private val collectionId = Regex("[a-z][a-z0-9-]{0,31}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")
fun validCollectionId(id: String) = collectionId.matches(id)

enum class LibrarySort(val label: String) { RECENT("最近修改"), RELEASE("发行日期"), NUMBER("番号") }

@Immutable
data class LibraryQuery(
    val text: String = "",
    val flags: Int = 0,
    val collection: String? = null,
    val unrated: Boolean = false,
    val rated: Boolean = false,
    val sort: LibrarySort = LibrarySort.RECENT,
    val limit: Int = 60,
    val excludedFlags: Int = 0,
    val offset: Int = 0,
    val priorityNumber: String? = null,
    val exactNumber: Boolean = false,
)

@Immutable data class Stills(val url: String, val thumbnail: String? = null)
@Immutable data class Magnet(val uri: String, val title: String, val metadata: String = "", val subtitle: Boolean = false, val seeders: Int? = null)

@Immutable
data class Actor(
    val id: String,
    val name: String,
    val source: Source,
    val cover: String? = null,
    val classification: String? = null,
    val heightCm: Int? = null,
    val cup: String? = null,
) {
    val key: String get() = if (source == Source.JAVBUS) "javbus:$id" else id
}

data class PreviewRequest(val url: String, val token: String)

data class Work(
    val id: String,
    val source: Source,
    val number: String?,
    val title: String,
    val url: String? = null,
    val cover: String? = null,
    val releaseDate: String? = null,
    val cast: List<Actor> = emptyList(),
    val actorNames: List<String> = emptyList(),
    val publicRating: Double? = null,
    val votes: Int? = null,
    val subtitle: Boolean = false,
    val fields: List<Pair<String, String>> = emptyList(),
    val stills: List<Stills> = emptyList(),
    val trailer: String? = null,
    val previewRequest: PreviewRequest? = null,
    val magnets: List<Magnet> = emptyList(),
    val related: List<Work> = emptyList(),
    val flags: Int = 0,
    val collections: Set<String> = emptySet(),
    val note: String = "",
    val personalRating: Int? = null,
    val eligible: Boolean = eligibleNumber(number),
    val coverAlternates: List<String> = emptyList(),
    val comments: List<Comment> = emptyList(),
    val displayNumber: String? = null,
    val ratingOnly: Boolean = false,
) {
    val key: String get() = "$source:$id"
}

/** Desktop rows and catalog results may use the number itself as a placeholder title. */
fun Work.realTitle(): String? {
    val text = title.trim()
    if (text.isEmpty() || text == id) return null
    val normalized = normalizeNumber(text) ?: return null
    return text.takeUnless { normalized == normalizeNumber(number) || normalized == normalizeNumber(displayNumber) }
}

data class Facet(val key: String, val value: String, val label: String, val group: String = "")
class CatalogAccessRequired(val site: String) : IllegalStateException(
    "请在官方来源完成登录或验证。",
)

data class CatalogQuery(
    val source: Source = Source.JAVDB,
    val text: String = "",
    val actorSearch: Boolean = false,
    val category: String = "all",
    val ranking: String? = null,
    val period: String = "weekly",
    val tags: Map<String, String> = emptyMap(),
    val page: Int = 1,
    val facets: Boolean = false,
)
data class CatalogPage(
    val works: List<Work> = emptyList(),
    val actors: List<Actor> = emptyList(),
    val facets: List<Facet> = emptyList(),
    val nextPage: Int? = null,
    val actor: Actor? = null,
)

enum class FollowDisposition(val label: String) {
    PENDING("待处理"), HANDLED("已处理"), IGNORED("已忽略"), SNOOZED("已暂缓"),
}

data class FollowWork(val work: Work, val actor: Actor, val disposition: FollowDisposition = FollowDisposition.PENDING)
data class RemoteList(val id: String, val name: String, val url: String, val count: Int? = null)
data class DetailBatch<T>(val items: List<T>, val nextPage: Int? = null)
@Immutable data class Comment(
    val author: String, val text: String, val date: String,
    val id: String? = null, val stars: Int? = null, val likes: Int? = null,
) {
    val key: String get() = id ?: listOf(author, date, text).joinToString("\u0000")
}
enum class DownloadState(val label: String) {
    SUBMITTED("已投递"), DOWNLOADING("下载中"), COMPLETED("已完成"), FAILED("失败"), PENDING("待核实");
    val active: Boolean get() = this != COMPLETED && this != FAILED
}
@Immutable data class CloudTask(
    val id: String, val title: String, val state: String, val hash: String?,
    val progress: DownloadState = DownloadState.PENDING,
    val target115: TaskTarget115? = null,
)
@Immutable data class TaskTarget115(
    val taskId: String?, val fileId: String?, val parentId: String?,
    val sourceHash: String?, val ed2kSize: Long?,
)
@Immutable data class CloudFile(
    val id: String, val title: String, val pickCode: String?, val size: Long?, val folderId: String? = null,
    val sessionGeneration: Int? = null,
)
data class MediaHit(val title: String, val url: String)
data class Subtitle(val title: String, val url: String)

private val simplePrefixes = setOf(
    "ABC", "ABP", "ADN", "ATID", "BF", "CAWD", "DLDSS", "DVAJ", "FSDSS", "HEYZO", "HMN",
    "IPX", "IPZZ", "JUQ", "JUL", "JUX", "MEYD", "MIAA", "MIDE", "MIDV", "MIMK",
    "MIRD", "NIMA", "PRED", "RBD", "SDDE", "SONE", "SSIS", "SSNI", "STARS", "URE",
    "VEC", "WAAA", "WANZ", "XVSR",
)
private val missingNumbers = Regex("^(?:N/?A|NONE|UNKNOWN|UNDEFINED|NULL|未知|暂无|无|[-?]+)$")
private val javDbKey = Regex("JAVDB-[A-Z0-9_-]{2,64}")
private val simpleNumber = Regex("^([A-Z]{2,8})([0-9]{2,7})$")
private val dashes = Regex("[‐‑‒–—―﹘﹣－]")
private val separators = Regex("[\\s_\\p{Z}]+")
private val runs = Regex("-+")

fun normalizeNumber(raw: String?): String? {
    val input = raw?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) && !it.equals("undefined", true) }
        ?: return null
    val canonical = Normalizer.normalize(input, Normalizer.Form.NFKC).uppercase(Locale.ROOT)
    if (javDbKey.matches(canonical)) return canonical
    val value = canonical.replace(dashes, "-").replace(separators, "-").replace(runs, "-").trim('-')
    val match = simpleNumber.matchEntire(value)
    if (match != null && match.groupValues[1] in simplePrefixes) return match.groupValues.drop(1).joinToString("-")
    return value.ifEmpty { null }
}

private fun hasIdentity(number: String): Boolean = !missingNumbers.matches(number) &&
    number !in simplePrefixes && number !in setOf("FC2", "FC2PPV", "FC2-PPV")

fun eligibleNumber(number: String?): Boolean = number != null && hasIdentity(number) &&
    (number.any { it in '0'..'9' } || javDbKey.matches(number))

fun isLabelOnly(number: String): Boolean = hasIdentity(number) && !eligibleNumber(number)

fun JsonElement?.objectValue(): JsonObject = this as? JsonObject ?: JsonObject(emptyMap())
fun JsonElement?.arrayValue(): JsonArray = this as? JsonArray ?: JsonArray(emptyList())
fun JsonElement?.stringValue(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
fun JsonObject.string(key: String): String? = get(key).stringValue()
fun JsonObject.number(key: String): Long? = (get(key) as? JsonPrimitive)?.longOrNull
fun JsonObject.bool(key: String): Boolean = get(key) == JsonPrimitive(true)

fun recordFlags(record: JsonObject): Int {
    val flags = record["stateFlags"] as? JsonObject
    if (flags == null) return Status.entries.find { it.legacy == record.string("status") }?.bit ?: 0
    return Status.entries.fold(0) { bits, status -> bits or (if (flags.bool(status.key)) status.bit else 0) }
}

fun writeFlags(record: JsonObject, bits: Int): JsonObject = JsonObject(record + mapOf(
    "stateFlags" to buildJsonObject { Status.entries.forEach { put(it.key, bits and it.bit != 0) } },
    "status" to JsonPrimitive(Status.entries.lastOrNull { bits and it.bit != 0 }?.legacy.orEmpty()),
))

fun Work.portableFields(): JsonObject = buildJsonObject {
    number?.let { put("carNum", it) }
    url?.let { put("url", it) }
    put("names", title)
    put("title", title)
    cover?.let { put("coverUrl", it) }
    releaseDate?.let { put("publishTime", it) }
    if (actorNames.isNotEmpty()) put("actorNames", JsonArray(actorNames.map(::JsonPrimitive)))
}

fun sourceOf(url: String?, number: String?): Source = when {
    url.orEmpty().contains("javbus", ignoreCase = true) -> Source.JAVBUS
    url.orEmpty().contains("123av", ignoreCase = true) || number.orEmpty().startsWith("FC2") -> Source.FC2
    else -> Source.JAVDB
}

fun savedWork(row: JsonObject, position: Long = 0, rating: Int? = null): Work {
    val number = normalizeNumber(row.string("carNum"))
    val url = row.string("url")
    val actors = row["actorNames"]
    val names = if (actors is JsonArray) actors.mapNotNull { it.stringValue() }
        else actors.stringValue()?.split('、', ',', '，')?.map(String::trim).orEmpty()
    val id = url?.substringBefore('?')?.trimEnd('/')?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
    return Work(
        id = id ?: number ?: "saved:$position",
        source = sourceOf(url, number),
        number = number,
        title = row.string("title")?.takeIf(String::isNotBlank) ?: row.string("names")?.takeIf(String::isNotBlank)
            ?: number ?: "未识别的作品",
        url = url,
        cover = row.string("coverUrl"),
        releaseDate = row.string("releaseDate") ?: row.string("publishTime"),
        actorNames = names,
        flags = recordFlags(row),
        collections = row["collectionMembership"].objectValue().filterValues { it == JsonPrimitive(true) }.keys,
        note = row.string("remark").orEmpty(),
        personalRating = rating,
        eligible = eligibleNumber(number) && row["stateEligibility"].objectValue()["eligible"] != JsonPrimitive(false),
    )
}
