package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.CloudFile
import io.github.teamper.jhs.model.TaskTarget115
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.parsers.CloudDownloadProtocol
import io.github.teamper.jhs.parsers.ProviderParser
import io.github.teamper.jhs.parsers.RemoteFile115
import java.text.Normalizer
import java.util.Locale

/** A blank template follows the web client's code + suffix default. */
object Rename115 {
    const val DEFAULT = "\${code}\${suffix}"
    private val field = Regex("""\$\{(code|title|actors|suffix)\}""")
    private val forbidden = Regex("""[/\\:*?"<>|\p{Cc}\p{Cf}\p{Cs}]""")
    private val reserved = Regex("""(?i)(?:COM[1-9]|LPT[1-9]|CON|AUX|NUL|PRN)(?:\..*)?""")
    private val disc = Regex("""(?i)(?:^|[._ -])((?:CD|DISC|PART)[_ -]*\d+)(?=$|[._ -])""")
    private val tags = Regex("""(?i)-(?:UC|U|C|4K|8K|H265|HEVC|LTX|CN|CHS|CHT)\b""")
    private val preview = Regex("""(?i)(?:sample|trailer|preview|预告|试看|花絮)""")
    private val otherCode = Regex("""(?i)(?<![A-Z0-9])(?!(?:PART|CD|DISC|HEVC)[-_. ]?\d)[A-Z]{2,8}[-_. ]?\d{2,7}(?![A-Z0-9])""")

    fun preview(template: String) = filename(template, "ABC-123", "作品标题", "演员", "ABC-123-CD1-4K.mp4")

    private fun normalized(text: String) = Normalizer.normalize(text, Normalizer.Form.NFKC)
    private fun comparable(text: String) = normalized(text).trim().trimEnd('.').lowercase(Locale.ROOT)

    // The playback WebView can change the signed-in account while the rename form remains open.
    internal fun selectionGeneration(file: CloudFile, current: Int): Int =
        file.sessionGeneration?.takeIf { it == current } ?: error("115 账号已切换，请重新匹配视频。")

    internal fun filename(template: String, number: String, title: String, actors: String, original: String): String? {
        val pattern = template.trim().ifEmpty { DEFAULT }
        if (pattern.length > 180 || "\${code}" !in pattern ||
            field.replace(pattern, "").any { it in "{}$" } || !ProviderParser.videoSuffix.containsMatchIn(original)) return null
        val ext = "." + original.substringAfterLast('.')
        val stem = normalized(original.substringBeforeLast('.'))
        val discs = disc.findAll(stem).toList()
        if (discs.size > 1) return null
        val part = discs.singleOrNull()?.groupValues?.get(1)?.uppercase(Locale.ROOT)?.replace(Regex("[_ ]+"), "-")
            ?: Regex("""(?i)${Regex.escape(number)}[._ -]+(\d{1,2})(?=$|[._ -])""").find(stem)?.groupValues?.get(1)
        val keep = part?.let { "-$it" }.orEmpty()
        val suffix = keep + tags.findAll(stem).map { it.value.uppercase(Locale.ROOT) }.distinct().joinToString("")
        val ending = when {
            pattern.endsWith("\${suffix}") -> suffix
            "\${suffix}" !in pattern -> keep
            else -> ""
        }
        val values = mapOf("code" to number, "title" to title, "actors" to actors, "suffix" to suffix)
        val name = field.replace(pattern.removeSuffix("\${suffix}")) { values.getValue(it.groupValues[1]) }
        var base = normalized(name).replace(forbidden, "").replace(Regex("""\(\s*\)|\[\s*]|【\s*】"""), "")
            .replace(Regex("""\s+"""), " ").trim(' ', '.', '-', '_')
        val budget = 240 - (ending + ext).toByteArray().size
        base = base.take(180).trimEnd { it.isHighSurrogate() }
        while (base.isNotEmpty() && base.toByteArray().size > budget) {
            base = base.dropLast(if (base.last().isLowSurrogate()) 2 else 1)
        }
        base = base.trimEnd(' ', '.', '-', '_')
        if (base.isBlank() || reserved.matches(base) || !base.contains(number, ignoreCase = true)) return null
        val result = base + ending + ext
        return result.takeIf { keep in it && !forbidden.containsMatchIn(it) }
    }

    internal fun plan(
        task: TaskTarget115, work: Work, resource: String, template: String,
        output: RemoteFile115, entries: List<RemoteFile115>,
    ): RenamePlan? {
        val number = work.number?.takeIf { work.eligible } ?: return null
        if (task.fileId != output.id || task.parentId == output.id ||
            task.parentId != null && task.parentId != output.parent) return null
        val folder = if (output.folder) output.id else output.parent
        if (entries.any { it.parent != folder || it.id == folder } || entries.distinctBy { it.id }.size != entries.size) return null
        val ed2k = CloudDownloadProtocol.ed2k(resource)
        val target = if (output.folder) {
            if (ed2k != null || task.parentId == null || entries.any { it.folder }) return null
            entries.singleOrNull { ProviderParser.videoSuffix.containsMatchIn(it.name) && !preview.containsMatchIn(it.name) }
        } else entries.singleOrNull { it.id == output.id && !it.folder && it.name == output.name &&
            (output.size == null || output.size == it.size) }
        target ?: return null
        if ((target.size ?: 0) <= 0 || ed2k != null && target.size != ed2k.size) return null
        val code = number.split('-').joinToString("""[._\s-]*""") { Regex.escape(it) }
        val exact = Regex("""(?i)(?<![A-Z0-9])$code(?![A-Z0-9])""")
        val stem = normalized(target.name).substringBeforeLast('.')
        if (!exact.containsMatchIn(stem) || preview.containsMatchIn(stem) ||
            otherCode.containsMatchIn(exact.replace(stem, " "))) return null
        val next = filename(template, number, work.title, work.actorNames.joinToString("、"), target.name) ?: return null
        if (entries.any { it.id != target.id && comparable(it.name) == comparable(next) }) return null
        return RenamePlan(target, next)
    }
}

internal data class RenamePlan(val file: RemoteFile115, val next: String) {
    // Listing, mutation, and readback must refer to one unchanged file in the same account.
    suspend fun execute(
        detail: suspend (String) -> RemoteFile115,
        checkAccount: suspend () -> Unit,
        enabled: suspend () -> Boolean,
        edit: suspend (String, String) -> Unit,
    ): RenameResult {
        if (file.name == next) return RenameResult.UNCHANGED
        val before = detail(file.id)
        if (before.copy(size = before.size ?: file.size) != file) return RenameResult.SKIPPED
        checkAccount()
        if (!enabled()) return RenameResult.SKIPPED
        edit(file.id, next)
        val after = detail(file.id)
        checkAccount()
        return if (after.copy(size = after.size ?: file.size) == file.copy(name = next)) RenameResult.RENAMED
            else RenameResult.UNCONFIRMED
    }
}
