package io.github.teamper.jhs.session

import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.json.*
import okhttp3.HttpUrl

enum class AppFailure {
    DEVICE_EXPIRED, AUTH_REQUIRED, RESOURCE_MISSING, RATE_LIMITED, UPGRADE_REQUIRED, PROTOCOL_REJECTED,
    MALFORMED, NETWORK, TIMEOUT, UNAVAILABLE,
}

class JavDbAppException(val reason: AppFailure, val status: Int? = null) : IOException(when (reason) {
    AppFailure.AUTH_REQUIRED -> "请先登录 JavDB App。"
    AppFailure.DEVICE_EXPIRED -> "JavDB App 设备已失效。"
    AppFailure.RESOURCE_MISSING -> "JavDB App 未找到对应内容。"
    AppFailure.RATE_LIMITED -> "JavDB App 请求过于频繁，请稍后再试。"
    AppFailure.UPGRADE_REQUIRED -> "JavDB App 需要升级。"
    AppFailure.PROTOCOL_REJECTED -> "JavDB App 协议被拒绝。"
    AppFailure.MALFORMED -> "JavDB App 响应异常。"
    AppFailure.TIMEOUT -> "JavDB App 请求超时。"
    else -> "JavDB App 暂不可用。"
})

internal fun validCredential(value: String?) = !value.isNullOrEmpty() && value.all { it in '!'..'~' }

// Deliberately no generated toString() for credentials or signed requests.
internal class AppCredential(val id: String, val secret: String) {
    fun matches(other: AppCredential?) = id == other?.id && secret == other.secret

    companion object {
        fun from(data: JsonObject?, prefix: String = ""): AppCredential? {
            fun field(name: String) = (data?.get(prefix + name) as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?.takeIf(::validCredential)
            return AppCredential(field("id") ?: return null, field("secret") ?: return null)
        }
    }
}

internal class AppRequest(val url: HttpUrl, val method: String, val headers: Map<String, String>)

internal object JavDbAppDefaults {
    // Application registration credentials from FlanChanXwO/javdb-cli (64886ce),
    // internal/javdb/protocol/signature/sign.go. MIT License.
    val application = AppCredential(
        id = "zgderkluz0",
        secret = "e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6",
    )
    val profile: Map<String, String> = mapOf(
        "app_channel" to "official",
        "app_version" to "1.9.44",
        "app_version_number" to "10944",
        "platform" to "android",
        "system_version" to "13",
        "device_model" to "Pixel 6",
        "device_name" to "Pixel",
    )
}

internal object JavDbAppProtocol {
    const val registration = "/v2/devices"
    private const val host = "jdforrepam.com"
    private val random = SecureRandom()
    private val movie = Regex("/v1/movies/[A-Za-z0-9_-]{1,64}/(reviews|magnets)|/v4/movies/[A-Za-z0-9_-]{1,64}")

    fun readable(path: String) = path == "/v1/lists/related" || path == "/v2/search" || movie.matches(path)

    fun request(
        path: String, params: Map<String, String>, credential: AppCredential, token: String?,
        seconds: Long = System.currentTimeMillis() / 1000,
        nonce: String = ByteArray(16).also(random::nextBytes).toHexString(),
    ): AppRequest {
        val register = path == registration
        require(register || readable(path))
        require(token == null || !register && validCredential(token))
        val method = if (register) "POST" else "GET"
        fun encode(value: String) = URLEncoder.encode(value, "UTF-8")
        val query = if (register) "" else params.toSortedMap().entries.joinToString("&") { (key, value) ->
            encode(key) + "=" + encode(value)
        }
        val base = requireNotNull(SessionBoundary.publicUrl("https://$host/api$path", setOf(host)))
        val url = if (query.isEmpty()) base else base.newBuilder().encodedQuery(query).build()
        // Registration is an empty form. GET parameters are signed exactly as sent on the wire.
        val digest = MessageDigest.getInstance("SHA-256").digest(byteArrayOf()).toHexString()
        val canonical = listOf("JD2", method, url.encodedPath, url.encodedQuery.orEmpty(), digest,
            seconds.toString(), nonce, credential.id).joinToString("\n")
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(credential.secret.encodeToByteArray(), mac.algorithm))
        return AppRequest(url, method, buildMap {
            put("Accept", "application/json")
            put("Accept-Language", "zh-CN")
            put(if (register) "X-JD-Key" else "X-JD-Device", credential.id)
            put("X-JD-Ts", seconds.toString())
            put("X-JD-Nonce", nonce)
            put("X-JD-Sign", mac.doFinal(canonical.encodeToByteArray()).toHexString())
            if (register) put("Content-Type", "application/x-www-form-urlencoded")
            if (token != null) put("Authorization", "Bearer $token")
        })
    }

    fun response(status: Int, text: String, registering: Boolean): JsonObject {
        val payload = try { Json.parseToJsonElement(text) as? JsonObject } catch (_: IllegalArgumentException) { null }
        val action = (payload?.get("action") as? JsonPrimitive)?.content
        val failure = when {
            status == 429 || action == "RateLimited" || action == "TooManyRequests" -> AppFailure.RATE_LIMITED
            status == 426 || action in upgrades -> AppFailure.UPGRADE_REQUIRED
            action in rejected -> AppFailure.PROTOCOL_REJECTED
            !registering && action == "DeviceExpired" -> AppFailure.DEVICE_EXPIRED
            status == 401 || status == 403 || action in auth -> AppFailure.AUTH_REQUIRED
            status == 404 || action == "ResourceNotFound" -> AppFailure.RESOURCE_MISSING
            status >= 500 -> AppFailure.NETWORK
            status in 200..299 && (payload?.get("success") == JsonPrimitive(true) || payload?.get("success") == JsonPrimitive(1)) ->
                return payload["data"] as? JsonObject ?: throw JavDbAppException(AppFailure.MALFORMED, status)
            else -> AppFailure.MALFORMED
        }
        throw JavDbAppException(failure, status)
    }

    private val auth = setOf("JWTVerificationError", "Unauthorized", "LoginRequired", "TokenInvalid", "TokenExpired")
    private val upgrades = setOf("UpgradeRequired", "UpdateRequired", "AppUpgradeRequired", "AppVersionTooLow", "VersionTooLow", "ForceUpdate")
    private val rejected = setOf("InvalidSignature", "SignatureInvalid", "SignatureError", "InvalidAppKey", "ProtocolRejected", "InvalidSign")
}
