package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.parsers.CloudAccountProtocol
import io.github.teamper.jhs.parsers.scalar
import io.github.teamper.jhs.session.CloudSessionFailure
import io.github.teamper.jhs.session.CloudSessionStatus
import io.github.teamper.jhs.session.HttpResult
import io.github.teamper.jhs.session.JhsHttp
import java.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

internal fun cloudFailure(site: String, status: CloudSessionStatus): CloudSessionFailure =
    if (status == CloudSessionStatus.AUTH_EXPIRED) CloudAccessRequired(site) else CloudSessionFailure(status)

internal suspend fun cloudPayload(site: String, request: suspend () -> HttpResult): JsonObject {
    val response = try { request() } catch (_: IOException) {
        throw CloudSessionFailure(CloudSessionStatus.UNAVAILABLE)
    }
    if (response.code !in 200..299) throw cloudFailure(site, CloudSessionStatus.http(response.code))
    return runCatching { Json.parseToJsonElement(response.text) as? JsonObject }.getOrNull()
        ?: throw CloudSessionFailure(CloudSessionStatus.UNAVAILABLE)
}

internal fun JsonObject.checked(site: String, signing: Boolean = false): JsonObject {
    CloudAccountProtocol.failure(site, this, signing)?.let { throw cloudFailure(site, it) }
    return this
}

/** No signature or offline quota required to establish a file owner's identity. */
class CloudAccountProbe(private val http: JhsHttp) {
    private suspend fun read(url: String, generation: Int) = cloudPayload("one115") {
        http.session("one115", url, headers = mapOf("Cache-Control" to "no-cache"), expectedGeneration = generation)
    }

    suspend fun identity115(generation: Int = http.sessionGeneration("one115")): String {
        val data = read("https://webapi.115.com/offine/downpath", generation).checked("one115")
        return CloudAccountProtocol.identity115(data)
            ?: throw CloudSessionFailure(CloudSessionStatus.UNAVAILABLE, "115 未返回账号身份。")
    }

    internal suspend fun signature115(account: String, generation: Int) = readSignature115(account) {
        read("https://115.com/?ct=offline&ac=space&_=" + System.currentTimeMillis(), generation)
    }
}

internal class OfflineSignature(val sign: String, val time: String)

internal suspend fun readSignature115(account: String, read: suspend () -> JsonObject): OfflineSignature {
    repeat(2) {
        val payload = read().checked("one115", signing = true)
        val sign = CloudAccountProtocol.signature115(payload, account)
        if (sign != null) return OfflineSignature(sign, payload.scalar("time").orEmpty())
    }
    throw CloudSessionFailure(CloudSessionStatus.UNAVAILABLE, "115 未返回离线签名，请稍后重试。")
}
