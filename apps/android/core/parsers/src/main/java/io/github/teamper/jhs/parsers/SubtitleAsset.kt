package io.github.teamper.jhs.parsers

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.util.Locale
import okhttp3.HttpUrl

class SubtitleAsset internal constructor(val extension: String, val bytes: ByteArray)

object SubtitleFormat {
    const val maxBytes = 2 * 1024 * 1024
    private val suffixes = setOf("srt", "ass", "ssa", "vtt")
    private val probeEncodings = listOf("UTF-8", "GB18030", "Shift_JIS", "Big5", "EUC-JP")
    private val timecode = Regex("""(?m)^[\t ]*\d{1,2}:\d{2}:\d{2}[,.]\d{3}[\t ]*-->[\t ]*\d{1,2}:\d{2}:\d{2}[,.]\d{3}""")
    private val scriptInfo = Regex("""(?im)^\s*\[(?:Script Info|Events)]""")
    private val dialogue = Regex("""(?im)^Dialogue\s*:""")
    private val captions = Regex("""^WEBVTT(?:\s|$)""")
    private val invalidFileChar = Regex("""[\\/:*?"<>|\p{Cntrl}]""")

    fun extension(url: HttpUrl): String? =
        url.pathSegments.last().substringAfterLast('.', "").lowercase(Locale.ROOT).takeIf { it in suffixes }

    fun parse(extension: String, bytes: ByteArray, contentType: String? = null): SubtitleAsset {
        require(extension in suffixes && bytes.size in 1..maxBytes) { "字幕为空、格式不支持或超过大小限制。" }
        val type = contentType?.substringBefore(';').orEmpty()
        require(listOf("html", "xml", "json").none { type.contains(it, ignoreCase = true) }) { "来源返回了错误页面。" }
        val mark = bytes.take(2)
        val encodings = when (mark) {
            listOf(0xff.toByte(), 0xfe.toByte()) -> listOf("UTF-16LE")
            listOf(0xfe.toByte(), 0xff.toByte()) -> listOf("UTF-16BE")
            else -> probeEncodings
        }
        val text = encodings.firstNotNullOfOrNull { encoding ->
            try { Charset.forName(encoding).newDecoder().decode(ByteBuffer.wrap(bytes)).toString() }
            catch (_: CharacterCodingException) { null }
        }?.removePrefix("\uFEFF")?.trimStart() ?: error("字幕编码无效。")
        require(text.isNotEmpty() && text.first() !in "<{" && '\u0000' !in text) { "来源返回的内容不是字幕。" }
        val valid = when (extension) {
            "vtt" -> captions.containsMatchIn(text)
            "ass", "ssa" -> scriptInfo.containsMatchIn(text) && dialogue.containsMatchIn(text)
            else -> timecode.containsMatchIn(text)
        }
        require(valid) { "字幕格式校验失败。" }
        return SubtitleAsset(extension, bytes)
    }

    fun filename(stem: String, extension: String): String {
        require(extension in suffixes && stem.isNotBlank() && stem.last() != '.' && stem.last() != ' ' &&
            !invalidFileChar.containsMatchIn(stem)) { "目标字幕文件名无效。" }
        val filename = "$stem.$extension"
        require(filename.encodeToByteArray().size <= 255) { "目标字幕文件名过长。" }
        return filename
    }
}
