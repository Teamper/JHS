@file:OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)

package io.github.teamper.jhs.sync

import io.github.teamper.jhs.device.PortableCrypto
import io.github.teamper.jhs.diagnostics.DiagnosticsLogger
import io.github.teamper.jhs.diagnostics.SyncStage
import io.github.teamper.jhs.model.*
import java.io.File
import java.io.FilterOutputStream
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.DigestOutputStream
import java.security.MessageDigest
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.encoding.CompositeDecoder
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.decodeStructure
import kotlinx.serialization.json.*

internal class SyncTrace(private val logger: DiagnosticsLogger?) {
    private val start = System.nanoTime()
    fun mark(stage: SyncStage, bytes: Long? = null, records: Int? = null) {
        logger?.stage(stage, (System.nanoTime() - start) / 1_000_000, bytes, records)
    }
}

internal fun ByteArray.hex() = joinToString("") { "%02x".format(it.toInt() and 255) }

internal fun File.digest(): String {
    val digest = MessageDigest.getInstance("SHA-256")
    inputStream().use { input ->
        val block = ByteArray(32768)
        while (true) {
            val n = input.read(block)
            if (n < 0) break
            digest.update(block, 0, n)
        }
    }
    return digest.digest().hex()
}

internal data class PendingUpload(val file: SyncFile, val body: File) {
    fun metadata() = buildJsonObject {
        put("name", file.name)
        put("file", body.name)
        put("sha256", file.hash)
        put("schema", 1)
        put("dataVersion", PortableData.VERSION)
    }
}

internal class SyncFiles(private val directory: File) {
    private val pendingName = Regex("pending-[0-9a-f]{64}\\.enc")

    fun cleanup(keep: String?) {
        directory.listFiles()?.forEach {
            if (it.name != keep && (pendingName.matches(it.name) ||
                    it.name.startsWith("dav-") && it.name.endsWith(".tmp"))) it.delete()
        }
    }

    fun temporary(): File {
        directory.mkdirs()
        return File.createTempFile("dav-", ".tmp", directory)
    }

    fun encrypt(fields: JsonObject, name: (String) -> SyncFile) = write(name) { output ->
        PortableCrypto.encryptTo(output) { Json.encodeToStream(JsonObject.serializer(), fields, it) }
    }

    private fun write(name: (String) -> SyncFile, encode: (OutputStream) -> Unit): PendingUpload {
        val tmp = temporary()
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            tmp.outputStream().use { file ->
                // Base64 closes its downstream sink when writing padding. Sync the descriptor afterwards.
                val sink = object : FilterOutputStream(file) {
                    override fun close() = flush()
                    override fun write(b: ByteArray, off: Int, len: Int) = out.write(b, off, len)
                }
                DigestOutputStream(sink, digest).buffered().use(encode)
                file.fd.sync()
            }
            val hash = digest.digest().hex()
            val snapshot = name(hash)
            require(hash == snapshot.hash)
            val target = directory.resolve("pending-$hash.enc")
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            return PendingUpload(snapshot, target)
        } finally { tmp.delete() }
    }

    fun recover(pending: JsonObject, trace: SyncTrace): PendingUpload {
        val file = SyncFile.parse(requireNotNull(pending.string("name")))
        if ("schema" in pending) require(pending.number("schema") == 1L)
        if ("dataVersion" in pending) require(pending.number("dataVersion") in 0L..PortableData.VERSION.toLong())
        val content = pending.string("content")
        if (content != null) {
            val migrated = write({ file }) { it.writer().use { writer -> writer.write(content) } }
            // A legacy embedded payload has no locally generated version attestation.
            decodeSnapshot(file, migrated.body, trace) { _, _ -> }
            return migrated
        }
        val target = directory.resolve("pending-${file.hash}.enc")
        require(pending.number("schema") == 1L && pending.number("dataVersion") != null &&
            pending.string("file") == target.name && pending.string("sha256") == file.hash &&
            target.isFile && target.digest() == file.hash) { "待上传快照缺失或校验失败。" }
        return PendingUpload(file, target)
    }
}

// Decode just one records entry at a time using the same JSON decoder as backup import.
// A remote record goes straight to the accumulator, never into a second full model.
private class ObjectReader(
    private val child: (String) -> DeserializationStrategy<JsonObject>? = { null },
    private val consume: ((String, JsonElement) -> Unit)? = null,
    private val finish: (JsonObject) -> JsonObject = { it },
) : DeserializationStrategy<JsonObject> {
    override val descriptor = MapSerializer(String.serializer(), JsonElement.serializer()).descriptor
    override fun deserialize(decoder: Decoder): JsonObject = decoder.decodeStructure(descriptor) {
        val result = linkedMapOf<String, JsonElement>()
        val seen = if (consume != null) hashSetOf<String>() else null
        while (true) {
            val keyIndex = decodeElementIndex(descriptor)
            if (keyIndex == CompositeDecoder.DECODE_DONE) break
            val key = decodeStringElement(descriptor, keyIndex)
            require(seen?.add(key) ?: (key !in result)) { "同步数据包含重复字段。" }
            val index = decodeElementIndex(descriptor)
            require(index == keyIndex + 1)
            val value = decodeSerializableElement(descriptor, index, child(key) ?: JsonElement.serializer())
            if (consume == null) result[key] = value else consume.invoke(key, value)
        }
        finish(JsonObject(result))
    }
}

// Many fields share the same Lamport pair. Bound this per-snapshot cache even for untrusted inputs.
private class Versions {
    private val pool = hashMapOf<JsonElement, JsonElement>()
    private fun share(version: JsonElement): JsonElement =
        if (version !is JsonArray || version.size != 2 || pool.size >= 4096) version
        else pool.getOrPut(version) { version }

    private val names = hashMapOf<String, String>()
    private fun name(key: String) = if (names.size < 512 && key.length <= 64) names.getOrPut(key) { key } else key

    fun compact(value: JsonElement): JsonObject {
        val record = value as JsonObject
        val result = LinkedHashMap<String, JsonElement>(6)
        for ((key, entry) in record) {
            result[name(key)] = when (key) {
                "birth", "generation", "death" -> share(entry)
                "fields" -> JsonObject((entry as JsonObject).entries.associate { (field, wrapper) ->
                    val values = LinkedHashMap<String, JsonElement>(3)
                    for ((k, v) in wrapper.jsonObject) values[name(k)] = if (k == "v") share(v) else v
                    name(field) to JsonObject(values)
                })
                else -> entry
            }
        }
        return JsonObject(result)
    }

    // The shadow repeats the visible model values, except for absent flags and local projections.
    fun shadow(row: JsonElement, record: JsonElement?): JsonObject {
        val fields = record.objectValue()["fields"].objectValue()
        return JsonObject(row.jsonObject.entries.associate { (key, value) ->
            val stored = fields[key].objectValue()["value"]
            name(key) to (stored?.takeIf { it == value } ?: value)
        })
    }
}

private fun payloadReader(modelKey: String, consume: ((String, JsonElement) -> Unit)?): ObjectReader {
    val versions = Versions()
    val records = linkedMapOf<String, JsonElement>()
    val reader = ObjectReader(consume = { key, value ->
        SyncModel.validateRecord(key, value)
        val compact = versions.compact(value)
        if (consume != null) consume(key, compact) else records[key] = compact
    })
    val model = ObjectReader(child = { if (it == "records") reader else null }) { parsed ->
        SyncModel.validate(parsed) // records already validated individually
        JsonObject(parsed + ("records" to JsonObject(records)))
    }
    val shadow = linkedMapOf<String, JsonElement>()
    val projection = ObjectReader(consume = { key, value -> shadow[key] = versions.shadow(value, records[key]) }) {
        JsonObject(shadow)
    }
    return ObjectReader(child = {
        when {
            it == modelKey -> model
            it == "shadow" && modelKey == "model" -> projection
            else -> null
        }
    })
}

internal fun decodeSnapshot(
    file: SyncFile, body: File, trace: SyncTrace, consume: ((String, JsonElement) -> Unit)? = null,
): JsonObject {
    trace.mark(SyncStage.DECRYPT, body.length())
    val plaintext = PortableCrypto.decrypt(body)
    trace.mark(SyncStage.PARSE, plaintext.size.toLong())
    val decoded = Json.decodeFromStream(payloadReader("state", consume), plaintext.inputStream())
    require(decoded.number("schema") == 1L && decoded.number("dataVersion") in 0L..PortableData.VERSION.toLong()) {
        "同步快照来自不支持的数据版本。"
    }
    require(decoded.string("replicaId") == file.replicaId && decoded.number("seq") == file.sequence &&
        decoded.string("createdAt") == file.createdAt && decoded["state"] is JsonObject) { "同步文件名与内容不一致。" }
    return decoded
}

internal fun decodeState(encoded: ByteArray): JsonObject =
    Json.decodeFromStream(payloadReader("model", null), encoded.inputStream()).also {
        if ("schema" in it) require(it.number("schema") == 1L)
        if ("dataVersion" in it) require(it.number("dataVersion") in 0L..PortableData.VERSION.toLong())
    }

// Room binds one UTF-8 blob. Measure it first so that filling it never needs a second full-size array.
internal fun encodeState(state: JsonObject): ByteArray {
    class Sink(val bytes: ByteArray? = null) : OutputStream() {
        var size = 0
        override fun write(b: Int) {
            if (bytes != null) bytes[size] = b.toByte()
            size++
        }
        override fun write(b: ByteArray, off: Int, len: Int) {
            if (bytes != null) b.copyInto(bytes, size, off, off + len)
            size = Math.addExact(size, len)
        }
    }
    val count = Sink()
    Json.encodeToStream(JsonObject.serializer(), state, count)
    return ByteArray(count.size).also { Json.encodeToStream(JsonObject.serializer(), state, Sink(it)) }
}
