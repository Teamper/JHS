package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.arrayValue
import io.github.teamper.jhs.model.number
import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.session.CloudSessionStatus
import java.util.Base64
import kotlinx.serialization.json.*

object CloudAccountProtocol {
    private val id = Regex("[1-9][0-9]{0,39}")
    private val auth = Regex("未登[录陆]|请(?:先|重新)?登[录陆]|(?:登[录陆](?:状态|信息|凭证)?|授权|令牌|token)(?:已)?(?:失效|过期|超时|无效)|need[ _-]?login|login[ _-]?(?:required|expired)|not logged in|please (?:log in|login|sign in)|unauthorized|(?:token|authorization|session) (?:is )?(?:expired|invalid)|invalid token", RegexOption.IGNORE_CASE)
    private val challenge = Regex("验证码|安全验证|手[工动]验证|验证账号|需要验证|请先验证|captcha|verification required|cf-chl-", RegexOption.IGNORE_CASE)
    private val rate = Regex("频繁|频率过高|限流|too many requests|rate.limit", RegexOption.IGNORE_CASE)
    private val quota = Regex("(?:空间|容量|配额|额度|次数)(?:已)?(?:不足|满|用完|超限|耗尽)|quota|(?:insufficient|not enough|no) (?:disk |storage )?space|disk full", RegexOption.IGNORE_CASE)

    /** A successful signing response may omit both state and uid. All other reads need an explicit success. */
    fun failure(site: String, payload: JsonObject, signing: Boolean = false): CloudSessionStatus? {
        val codes = listOfNotNull(payload.scalar("errcode"), payload.scalar("errno"), payload.scalar("code"))
            .map { it.uppercase() }.filterNot { it == "0" }
        val message = listOf("error_msg", "error", "msg", "message").mapNotNull(payload::string).joinToString(" ")
        return when {
            codes.any { it in setOf("911", "403", "CAPTCHA_REQUIRED", "VERIFICATION_REQUIRED") } || challenge.containsMatchIn(message) ->
                CloudSessionStatus.CHALLENGE
            codes.any { it == "429" || it == "RATE_LIMITED" } || rate.containsMatchIn(message) -> CloudSessionStatus.RATE_LIMITED
            codes.any { it in setOf("QUOTA_EXCEEDED", "NO_SPACE", "INSUFFICIENT_SPACE") } || quota.containsMatchIn(message) ->
                CloudSessionStatus.QUOTA
            codes.any { it in setOf("401", "AUTH_REQUIRED", "TOKEN_EXPIRED") || site == "one115" && it == "990001" } ||
                auth.containsMatchIn(message) -> CloudSessionStatus.AUTH_EXPIRED
            codes.isNotEmpty() -> CloudSessionStatus.UNAVAILABLE
            site == "pan123" -> if (payload.number("code") == 0L) null else CloudSessionStatus.UNAVAILABLE
            ProviderParser.truth(payload["state"]) || signing && "state" !in payload -> null
            else -> CloudSessionStatus.UNAVAILABLE
        }
    }

    fun identity115(payload: JsonObject): String? {
        if (failure("one115", payload) != null) return null
        val paths = payload["data"].arrayValue()
        val account = paths.firstOrNull().objectValue().scalar("user_id")?.takeIf(id::matches) ?: return null
        return account.takeIf { paths.all { it.objectValue().scalar("user_id") == account } }
    }

    fun signature115(payload: JsonObject, account: String): String? {
        val uid = payload["uid"]
        check(id.matches(account) && (uid == null || uid == JsonNull || uid == JsonPrimitive("") || payload.scalar("uid") == account)) {
            "账号已切换，请重新核对云盘任务。"
        }
        if (failure("one115", payload, signing = true) != null) return null
        return payload.string("sign")?.takeIf { it.isNotBlank() }
    }

    // A local correlation hint only. Never use claims to authorize an operation. All 123
    // reads and mutations still require the full current token and a successful provider reply.
    fun panAccountHint(token: String): String? {
        val parts = token.split('.', limit = 4)
        if (parts.size != 3 || parts.any(String::isBlank)) return null
        val claims = runCatching {
            Json.parseToJsonElement(Base64.getUrlDecoder().decode(parts[1]).decodeToString()).objectValue()
        }.getOrNull() ?: return null
        val keys = listOf("uid", "userId", "user_id", "sub").filter(claims::containsKey)
        return keys.map { claims.scalar(it)?.takeIf(id::matches) ?: return null }.distinct().singleOrNull()
    }
}
