package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.session.CloudSessionStatus
import java.io.File
import java.util.Base64
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class CloudAccountProtocolTest {
    private fun fixture(name: String) = Json.parseToJsonElement(File(requireNotNull(System.getProperty("jhs.repository")),
        "tests/fixtures/integrations/one115/$name.json").readText()).jsonObject

    @Test fun identityAndSignatureComeFromDifferentResponses() {
        val paths = fixture("download-paths")
        val sign = fixture("offline-sign")
        assertEquals("12", CloudAccountProtocol.identity115(paths))
        assertNull(CloudAccountProtocol.identity115(sign))
        assertEquals("fixture-sign", CloudAccountProtocol.signature115(sign, "12"))
        assertEquals("fixture-sign", CloudAccountProtocol.signature115(JsonObject(sign + ("uid" to JsonPrimitive(12))), "12"))
        assertThrows(IllegalStateException::class.java) {
            CloudAccountProtocol.signature115(JsonObject(sign + ("uid" to JsonPrimitive("13"))), "12")
        }
        for (value in listOf("0", "-1", "1.0", "01", "", "false")) {
            val row = buildJsonObject {
                put("state", true)
                putJsonArray("data") { addJsonObject { put("user_id", value) } }
            }
            assertNull(CloudAccountProtocol.identity115(row))
        }
    }

    @Test fun classifyFailuresWithoutTreatingProviderErrorsAsLogouts() {
        val errors = fixture("offline-task-errors")
        assertEquals(CloudSessionStatus.AUTH_EXPIRED, CloudAccountProtocol.failure("one115", errors.getValue("login").jsonObject))
        assertEquals(CloudSessionStatus.UNAVAILABLE, CloudAccountProtocol.failure("one115", errors.getValue("busy").jsonObject))
        for ((code, expected) in mapOf("990001" to CloudSessionStatus.AUTH_EXPIRED, "911" to CloudSessionStatus.CHALLENGE,
            "429" to CloudSessionStatus.RATE_LIMITED, "NO_SPACE" to CloudSessionStatus.QUOTA, "500" to CloudSessionStatus.UNAVAILABLE)) {
            val row = buildJsonObject { put("state", false); put("errcode", code) }
            assertEquals(expected, CloudAccountProtocol.failure("one115", row))
        }
        for ((reason, expected) in mapOf("Token is expired" to CloudSessionStatus.AUTH_EXPIRED,
            "请求频繁" to CloudSessionStatus.RATE_LIMITED, "离线额度不足" to CloudSessionStatus.QUOTA,
            "请先验证" to CloudSessionStatus.CHALLENGE, "查询失败" to CloudSessionStatus.UNAVAILABLE)) {
            val row = buildJsonObject { put("code", 109); put("message", reason) }
            assertEquals(expected, CloudAccountProtocol.failure("pan123", row))
        }
        assertNull(CloudAccountProtocol.failure("pan123", buildJsonObject { put("code", 0) }))
    }

    @Test fun codeOnlyDenialsAreDistinctFromDuplicatesAndMissingResponses() {
        fun status(raw: String) = CloudDownloadProtocol.submission("one115", Json.parseToJsonElement(raw).jsonObject)
        assertEquals(SubmissionStatus.REJECTED, status("""{"errcode":990001}"""))
        assertEquals(SubmissionStatus.REJECTED, status("""{"code":"QUOTA_EXCEEDED"}"""))
        assertEquals(SubmissionStatus.UNKNOWN, status("""{"errcode":10008}"""))
        assertEquals(SubmissionStatus.UNKNOWN, status("""{"state":true,"errcode":911}"""))
        assertEquals(SubmissionStatus.UNKNOWN, status("{}"))
        assertEquals(SubmissionStatus.ACCEPTED, status("""{"state":true}"""))
    }

    @Test fun onlyUnambiguousNumericAccountClaimsSurviveRefresh() {
        fun hint(json: String) = CloudAccountProtocol.panAccountHint(
            "header." + Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray()) + ".signature")
        assertEquals("42", hint("""{"uid":42,"exp":1}"""))
        assertEquals("42", hint("""{"uid":"42","exp":2}"""))
        assertNull(hint("""{"uid":42,"userId":43}"""))
        assertNull(hint("""{"sub":"shared"}"""))
        assertNull(hint("not-json"))
        assertNull(CloudAccountProtocol.panAccountHint("opaque"))
    }
}
