package io.github.teamper.jhs.data

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import io.github.teamper.jhs.model.LibraryQuery
import io.github.teamper.jhs.model.LibrarySort
import io.github.teamper.jhs.model.Status
import io.github.teamper.jhs.model.validCollectionId
import java.util.UUID
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.*

sealed interface LibraryTab {
    val id: String
    val label: String
}

enum class LibraryCategory(override val label: String, val required: Int, val excluded: Int = 0) : LibraryTab {
    ALL("全部", 0), FAVORITE("收藏", Status.FAVORITE.bit), DOWNLOADED("已下载", Status.DOWNLOADED.bit),
    WATCHED("已看", Status.WATCHED.bit), TO_WATCH("下载未看", Status.DOWNLOADED.bit, Status.WATCHED.bit),
    TO_DOWNLOAD("收藏未下", Status.FAVORITE.bit, Status.DOWNLOADED.bit);

    override val id get() = name
}

data class SmartView(
    override val id: String = UUID.randomUUID().toString(),
    override val label: String = "",
    val query: LibraryQuery,
) : LibraryTab {
    fun nameError(tabs: List<LibraryTab> = emptyList()): String? = when {
        label.isBlank() -> "请输入视图名称。"
        label.trim().length > 32 || label.any(Char::isISOControl) -> "名称最多 32 个字符，不能包含换行或控制字符。"
        tabs.any { it.id != id && it.label.equals(label.trim(), ignoreCase = true) } -> "这个名称已被使用。"
        else -> null
    }
}

data class LibraryShelves(
    val tabs: List<LibraryTab> = LibraryCategory.entries,
    val error: String? = null,
)

/** One device-local preference. A draft replaces the complete ordered list in one DataStore edit. */
class LibraryShelfStore(private val store: DataStore<Preferences>) {
    val values = store.data.map { it[key] }.distinctUntilChanged().map(::decode)
        .catch { emit(LibraryShelves(error = "无法读取常用分类，请稍后重试。")) }

    suspend fun save(original: LibraryShelves, tabs: List<LibraryTab>) {
        require(original.error == null)
        val encoded = encode(tabs)
        store.edit { prefs ->
            check(decode(prefs[key]) == original) { "常用分类已更改，请重新打开管理面板。" }
            prefs[key] = encoded
        }
    }

    private companion object {
        val key = stringPreferencesKey("libraryShelves")
        const val VERSION = 1
        val mask = Status.entries.fold(0) { bits, status -> bits or status.bit }

        fun validate(tabs: List<LibraryTab>) {
            require(tabs.firstOrNull() == LibraryCategory.ALL && tabs.containsAll(LibraryCategory.entries))
            require(tabs.distinctBy { it.id }.size == tabs.size)
            val names = sortedSetOf(String.CASE_INSENSITIVE_ORDER)
            require(tabs.all { names.add(it.label) })
            for (tab in tabs.filterIsInstance<SmartView>()) {
                require(UUID.fromString(tab.id).toString() == tab.id)
                require(tab.label == tab.label.trim() && tab.nameError() == null)
                with(tab.query) {
                    require(collection?.let(::validCollectionId) != false)
                    require((flags or excludedFlags) and mask.inv() == 0 && flags and excludedFlags == 0)
                    require(!(rated && unrated) && !exactNumber && priorityNumber == null)
                    require(offset == 0 && limit == LibraryQuery().limit)
                }
            }
        }

        fun encode(tabs: List<LibraryTab>): String {
            validate(tabs)
            return buildJsonObject {
                put("version", VERSION)
                putJsonArray("tabs") {
                    for (tab in tabs) when (tab) {
                        is LibraryCategory -> add(tab.id)
                        is SmartView -> addJsonObject {
                            put("id", tab.id)
                            put("name", tab.label)
                            with(tab.query) {
                                put("text", text)
                                put("flags", flags)
                                put("excludedFlags", excludedFlags)
                                put("collection", collection)
                                put("rating", when { rated -> "rated"; unrated -> "unrated"; else -> "any" })
                                put("sort", sort.name)
                            }
                        }
                    }
                }
            }.toString()
        }

        // Missing or unknown criteria must never turn a restricted view into a broader one.
        fun decode(raw: String?): LibraryShelves {
            if (raw == null) return LibraryShelves()
            return try {
                val root = Json.parseToJsonElement(raw).jsonObject
                if (root.number("version") != VERSION) return LibraryShelves(error = "此版本不支持已保存的分类，原数据已保留。")
                require(root.keys == setOf("version", "tabs"))
                val tabs = root.getValue("tabs").jsonArray.map { item ->
                    if (item is JsonPrimitive && item.isString) LibraryCategory.valueOf(item.content)
                    else view(item.jsonObject)
                }
                validate(tabs)
                LibraryShelves(tabs)
            } catch (_: Exception) {
                LibraryShelves(error = "常用分类数据异常，已保留原数据，暂时仅显示内置分类。")
            }
        }

        fun view(row: JsonObject): SmartView {
            require(row.keys == setOf("id", "name", "text", "flags", "excludedFlags", "collection", "rating", "sort"))
            val rating = row.text("rating")
            require(rating in setOf("any", "rated", "unrated"))
            return SmartView(row.text("id"), row.text("name"), LibraryQuery(
                text = row.text("text"), flags = row.number("flags"), excludedFlags = row.number("excludedFlags"),
                collection = if (row["collection"] == JsonNull) null else row.text("collection"),
                rated = rating == "rated", unrated = rating == "unrated", sort = LibrarySort.valueOf(row.text("sort")),
            ))
        }

        fun JsonObject.number(key: String) = getValue(key).jsonPrimitive.also { require(!it.isString) }.int
        fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.also { require(it.isString) }.content
    }
}
