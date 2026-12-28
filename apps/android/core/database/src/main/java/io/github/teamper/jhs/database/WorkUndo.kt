package io.github.teamper.jhs.database

import io.github.teamper.jhs.model.*
import java.time.Instant
import kotlinx.serialization.json.*

private const val conflict = "作品已有更新，请先检查最新状态。"
private const val membership = "collectionMembership"

// Derive the write set from the snapshots, including operations logged before field-level undo.
internal fun changedWorkFields(before: JsonObject?, after: JsonObject?): List<String> = buildList {
    if (after == null) {
        if (before != null) add("record")
        return@buildList
    }
    val flags = (before?.let(::recordFlags) ?: 0) xor recordFlags(after)
    for (status in Status.entries) if (flags and status.bit != 0) add("stateFlags." + status.key)
    val old = before?.get(membership).objectValue()
    val new = after[membership].objectValue()
    for (key in old.keys + new.keys) if (old[key] != new[key]) add("$membership.$key")
    // Metadata seeded on first save must survive when a later edit still needs the row.
    val fields = if (before == null) setOf("remark") else before.keys + after.keys
    for (key in fields - setOf("updateDate", "stateFlags", "status", membership)) {
        if (before?.get(key) != after[key]) add(key)
    }
}

internal fun undoDomain(change: JsonObject, key: String, domain: MutableMap<String, JsonElement>, number: String) {
    val before = change[key + "Before"] ?: JsonNull
    val after = change[key + "After"] ?: JsonNull
    if (before == after) return
    check((domain[number] ?: JsonNull) == after) { conflict }
    if (before == JsonNull) domain.remove(number) else domain[number] = before
}

internal fun undoWork(before: JsonObject?, after: JsonObject?, current: JsonObject?): JsonObject? {
    if (before == after) return current
    if (after == current) return before
    check(after != null && current != null) { conflict }
    val fields = changedWorkFields(before, after)
    check(fields.isNotEmpty()) { conflict }
    val result = current.toMutableMap()
    val oldFlags = before?.let(::recordFlags) ?: 0
    val mask = oldFlags xor recordFlags(after)
    if (mask != 0) {
        val bits = recordFlags(current)
        check((bits xor recordFlags(after)) and mask == 0) { conflict }
        result.putAll(writeFlags(current, bits xor mask))
    }
    val members = current[membership].objectValue().toMutableMap()
    for (field in fields) {
        when {
            field.startsWith("stateFlags.") -> continue
            field.startsWith("$membership.") -> {
                val id = field.substringAfter('.')
                check(members[id] == after[membership].objectValue()[id]) { conflict }
                val old = before?.get(membership).objectValue()[id]
                if (old == null) members.remove(id) else members[id] = old
                if (members.isEmpty() && before?.get(membership) == null) result.remove(membership)
                else result[membership] = JsonObject(members)
            }
            else -> {
                check(current[field] == after[field]) { conflict }
                val old = before?.get(field)
                if (old == null) result.remove(field) else result[field] = old
            }
        }
    }
    result["updateDate"] = JsonPrimitive(Instant.now().toString())
    return JsonObject(result)
}
