package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.session.CloudSessionFailure
import io.github.teamper.jhs.session.CloudSessionStatus
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AcceptedDownloadEffectTest {
    private fun draft(site: String, state: String, ed2k: Boolean = false) = buildJsonObject {
        put("providerId", site)
        put("state", state)
        put("attemptId", "original")
        put("accountBinding", "mine")
        put("submissionOutcome", "confirmed")
        put("carNum", "ABC-123")
        put("work", Work("a", Source.JAVDB, "ABC-123", "样本").portableFields())
        put("resource", if (ed2k) "ed2k://|file|a.mkv|12345|" + "a".repeat(32) + "|/"
            else "magnet:?xt=urn:btih:" + "a".repeat(40))
    }

    @Test fun onlyNewlyConfirmedSubmissionsAcquireAnIntent() {
        for ((site, ed2k) in listOf("one115" to true, "one115" to false, "pan123" to false)) {
            for (state in listOf("submitted", "downloading", "completed")) {
                val row = draft(site, state, ed2k)
                assertNull(AcceptedDownloadEffect.from(row))
                val accepted = row.withAcceptedEffect(DownloadState.PENDING)
                assertEquals("original", AcceptedDownloadEffect.from(accepted)?.attempt)
                val acknowledged = JsonObject(accepted - ACCEPTED_EFFECT)
                for (old in DownloadState.entries - DownloadState.PENDING) {
                    assertNull(AcceptedDownloadEffect.from(acknowledged.withAcceptedEffect(old)))
                }
                for (key in listOf("attemptId", "accountBinding", "work", "resource", "submissionOutcome")) {
                    assertNull(AcceptedDownloadEffect.from(JsonObject(accepted - key)))
                }
                for (outcome in listOf("rejected", "unknown")) {
                    assertNull(AcceptedDownloadEffect.from(JsonObject(accepted + ("submissionOutcome" to JsonPrimitive(outcome)))))
                }
                assertNull(AcceptedDownloadEffect.from(JsonObject(accepted + ("attemptId" to JsonPrimitive("retry")))))
            }
            for (state in listOf("failed", "pending")) {
                assertNull(AcceptedDownloadEffect.from(draft(site, state, ed2k).withAcceptedEffect(DownloadState.PENDING)))
            }
        }
    }

    @Test fun missingSignatureGetsOneRetryButNoSecondDispatchOrAuthPrompt() {
        val empty = buildJsonObject {}
        val signed = buildJsonObject { put("sign", "s"); put("time", 42) }
        var calls = 0
        val result = runBlocking { readSignature115("12") { if (++calls == 1) empty else signed } }
        assertEquals(2, calls)
        assertEquals("42", result.time)
        assertEquals("s", result.sign)
        calls = 0
        val failure = assertThrows(CloudSessionFailure::class.java) {
            runBlocking { readSignature115("12") { calls++; empty } }
        }
        assertEquals(2, calls)
        assertEquals(CloudSessionStatus.UNAVAILABLE, failure.status)
        calls = 0
        assertThrows(CloudAccessRequired::class.java) {
            runBlocking { readSignature115("12") { calls++; buildJsonObject { put("errno", 990001) } } }
        }
        assertEquals(1, calls)
    }

    @Test fun typedFailuresSeparateExplicitDenialsFromAmbiguousDispatch() {
        for (status in CloudSessionStatus.entries) {
            val failure = cloudFailure("pan123", status)
            assertEquals(status == CloudSessionStatus.AUTH_EXPIRED, failure is CloudAccessRequired)
            val thrown = assertThrows(CloudSessionFailure::class.java) {
                runBlocking { submissionResponse("pan123") { throw failure } }
            }
            assertEquals(if (status == CloudSessionStatus.UNAVAILABLE) CloudSessionStatus.UNCERTAIN_DISPATCH else status,
                thrown.status)
        }
    }
}
