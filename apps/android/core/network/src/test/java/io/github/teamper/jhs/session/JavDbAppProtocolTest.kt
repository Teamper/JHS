package io.github.teamper.jhs.session

import org.junit.Assert.*
import org.junit.Test

class JavDbAppProtocolTest {
    private val key = AppCredential("fixture", "test-only-secret")
    private val nonce = "000102030405060708090a0b0c0d0e0f"

    @Test fun signsCanonicalQueryAndEmptyRegistrationForm() {
        val params = mapOf("z" to "two", "a" to "中 &+~*")
        val request = JavDbAppProtocol.request("/v2/search", params, key, "token", 1712345678, nonce)
        assertEquals("GET", request.method)
        assertEquals("https://jdforrepam.com/api/v2/search?a=%E4%B8%AD+%26%2B%7E*&z=two", request.url.toString())
        assertEquals("105bd6fcfb14f0a734acca5b6761d8c8adddbca6bebac69ba55b8d186053164e", request.headers["X-JD-Sign"])
        assertEquals("fixture", request.headers["X-JD-Device"])
        assertEquals("Bearer token", request.headers["Authorization"])
        assertNull(request.headers["X-JD-Key"])
        val post = JavDbAppProtocol.request("/v2/devices", params, key, null, 1712345678, nonce)
        assertEquals("POST", post.method)
        assertEquals("https://jdforrepam.com/api/v2/devices", post.url.toString())
        assertEquals("43794fe0ca6b85dbd1696b196190c89b2aebde2fb15fefc3385fdff05ceb86f0", post.headers["X-JD-Sign"])
        assertEquals("fixture", post.headers["X-JD-Key"])
        assertNull(post.headers["X-JD-Device"])
        assertEquals("application/x-www-form-urlencoded", post.headers["Content-Type"])
    }

    @Test fun bundlesOfficialApplicationCredentialAndProfile() {
        assertEquals("zgderkluz0", JavDbAppDefaults.application.id)
        assertTrue(validCredential(JavDbAppDefaults.application.secret))
        assertEquals("official", JavDbAppDefaults.profile["app_channel"])
        assertEquals("android", JavDbAppDefaults.profile["platform"])
        assertTrue(JavDbAppDefaults.profile.keys.none { it == "device_uuid" })
    }

    @Test fun acceptsOnlyCatalogReadsAndRejectsInvalidCredentials() {
        for (path in listOf("//host", "/v1/users", "/v2/devices", "/v4/movies/a?token", "/v4/movies/..",
            "/v1/movies/%2f/reviews", "/v1/movies/a/b/reviews", "/v1/movies/a/reviews#fragment")) {
            assertFalse(path, JavDbAppProtocol.readable(path))
        }
        for (value in listOf("", "a b", "a\n", "中")) assertFalse(validCredential(value))
        assertFalse(key.toString().contains(key.secret))
    }

    @Test fun classifiesActionsBeforeGenericHttpStatusWithoutReflectingRawMessages() {
        fun error(code: Int, action: String, register: Boolean = false): AppFailure {
            val result = assertThrows(JavDbAppException::class.java) {
                JavDbAppProtocol.response(code, """{"action":"$action","message":"sensitive"}""", register)
            }
            assertEquals(code, result.status)
            assertFalse(result.message.orEmpty().contains("sensitive"))
            return result.reason
        }
        assertEquals(AppFailure.DEVICE_EXPIRED, error(401, "DeviceExpired"))
        assertEquals(AppFailure.AUTH_REQUIRED, error(401, "DeviceExpired", true))
        assertEquals(AppFailure.PROTOCOL_REJECTED, error(403, "InvalidSignature"))
        assertEquals(AppFailure.RATE_LIMITED, error(429, "DeviceExpired"))
        assertEquals(AppFailure.RATE_LIMITED, error(400, "TooManyRequests"))
        assertEquals(AppFailure.UPGRADE_REQUIRED, error(426, ""))
        assertEquals(AppFailure.UPGRADE_REQUIRED, error(200, "AppVersionTooLow"))
        assertEquals(AppFailure.AUTH_REQUIRED, error(200, "TokenExpired"))
        assertEquals(AppFailure.RESOURCE_MISSING, error(404, ""))
        assertEquals(AppFailure.MALFORMED, error(200, "other"))
        for (invalid in listOf("not-json", """{"success":"1","data":{}}""", """{"success":true}""")) {
            assertThrows(JavDbAppException::class.java) { JavDbAppProtocol.response(200, invalid, false) }
        }
    }
}
