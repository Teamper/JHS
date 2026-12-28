package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.Source
import io.github.teamper.jhs.model.Work
import io.github.teamper.jhs.model.eligibleNumber
import io.github.teamper.jhs.model.normalizeNumber
import io.github.teamper.jhs.session.SessionBoundary
import java.text.Normalizer

const val SHARE_TEXT_LIMIT = 8192
const val SHARE_ITEM_LIMIT = 300

data class SharedText(
    val numbers: List<String> = emptyList(),
    val duplicates: Int = 0,
    val invalid: List<String> = emptyList(),
    val detail: Work? = null,
    val error: String? = null,
)

private val forbidden = Regex("""[\p{Cc}&&[^\t\n\r]]|[\u202a-\u202e\u2066-\u2069]""")
private val linkStart = Regex("""(?i)https?://""")
private val otherAddress = Regex("""(?i)://|//|\\|(?:^|[\s(<【])(?:https?|intent|javascript|data|file|content|magnet|mailto):|[a-z0-9-]{1,63}\.[a-z]{2,63}(?:\b|/)""")
private val separators = Regex("""[\s\p{Z},;、|【】\[\]<>《》()「」]+""")
private val numberLabel = Regex("""(?:番号|番號|识别码|識別碼)\s*:\s*""")
private val code = Regex("""[A-Z0-9]+(?:-[A-Z0-9]+)*|JAVDB-[A-Z0-9_-]{2,64}""")
private val fc2Code = Regex("""FC2-?(?:PPV-?)?([0-9]{1,12})""")
private val spacedFc2 = Regex("""(?<![A-Z0-9_-])FC2[-_ ]*(?:PPV[-_ ]*)?([0-9]{1,12})(?![A-Z0-9_-])""")

fun sharedNumber(raw: String): String? {
    val number = normalizeNumber(raw)?.takeIf { it.length <= 70 && code.matches(it) && eligibleNumber(it) }
        ?: return null
    if (!number.startsWith("FC2")) return number
    return fc2Code.matchEntire(number)?.let { "FC2-PPV-" + it.groupValues[1] }
}

// Validate the original authority and path before allowing a URL parser to collapse dot segments.
// Neither share titles, tracking parameters nor fragments become part of a catalog request or record.
private fun sharedDetail(raw: String): Work? {
    val url = SessionBoundary.url("javdb", raw) ?: return null
    val original = raw.substring(8).substringBefore('?').substringBefore('#')
    if (original.substringBefore('/').lowercase() !in setOf(url.host, url.host + ":443") ||
        original.substringAfter('/', "") != url.encodedPath.removePrefix("/")) return null
    val id = url.encodedPath.removeSuffix("/").substringAfterLast('/')
    val seed = Work(id, Source.JAVDB, null, "JavDB 作品", url.toString())
    if (!JavDbTabs.supports(seed)) return null
    return seed.copy(url = Source.JAVDB.origin + "/v/" + id)
}

fun parseSharedText(text: String): SharedText {
    if (text.length > SHARE_TEXT_LIMIT) return SharedText(error = "分享文本不能超过 $SHARE_TEXT_LIMIT 个字符。")
    if (text.isBlank()) return SharedText(error = "请输入番号或 JavDB 作品链接。")
    if (forbidden.containsMatchIn(text)) return SharedText(error = "文本含有不可见的控制字符，请修改后重试。")
    val start = linkStart.find(text)?.range?.first
    val badLink = "仅支持一个来自 https://javdb.com/v/ 的作品链接，请检查分享内容。"
    if (start != null) {
        val token = text.substring(start).takeWhile { !it.isWhitespace() && it !in "，。！？、；）】」》>)]\"" }
            .trimEnd(',', '!')
        val raw = if (token.endsWith("/.")) token else token.removeSuffix(".")
        val rest = text.removeRange(start, start + raw.length)
        if (start > 0 && text[start - 1].let { it.isLetterOrDigit() || it in "@./_-=" } ||
            otherAddress.containsMatchIn(rest) || otherAddress.containsMatchIn(raw.drop(8).substringAfter('/', "")))
            return SharedText(error = badLink)
        return sharedDetail(raw)?.let { SharedText(detail = it) } ?: SharedText(error = badLink)
    }

    val folded = Normalizer.normalize(text, Normalizer.Form.NFKC).uppercase()
    if (folded.length > SHARE_TEXT_LIMIT) return SharedText(error = "规范化文本超过 $SHARE_TEXT_LIMIT 个字符，请分次分享。")
    if (otherAddress.containsMatchIn(folded) || '/' in folded) return SharedText(error = badLink)
    val unique = linkedSetOf<String>()
    val invalid = mutableListOf<String>()
    var duplicates = 0
    val tokens = spacedFc2.replace(numberLabel.replace(folded, " "), "FC2-PPV-$1").splitToSequence(separators)
    for (token in tokens.filter(String::isNotBlank)) {
        if (unique.size + invalid.size + duplicates >= SHARE_ITEM_LIMIT)
            return SharedText(error = "每次最多接收 $SHARE_ITEM_LIMIT 项，请分次分享。")
        val number = sharedNumber(token)
        if (number == null) invalid += token
        else if (!unique.add(number)) duplicates++
    }
    return SharedText(unique.toList(), duplicates, invalid,
        error = if (unique.isEmpty()) "未识别到有效番号，请检查分享内容。" else null)
}
