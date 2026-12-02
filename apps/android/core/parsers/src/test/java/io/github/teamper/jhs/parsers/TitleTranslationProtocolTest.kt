package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.objectValue
import io.github.teamper.jhs.model.string
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class TitleTranslationProtocolTest {
    @Test fun readsAllSupportedResponseShapes() {
        val chat = """{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"译文"}}]}"""
        val cases = mapOf(
            TranslationProvider.GOOGLE to """[[["译文","original"]]]""",
            TranslationProvider.DEEPSEEK to chat,
            TranslationProvider.OPENAI to chat,
            TranslationProvider.GEMINI to """{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"internal","thought":true},{"text":"译文"}]}}]}""",
            TranslationProvider.DEEPL to """{"translations":[{"text":"译文"}]}""",
            TranslationProvider.DEEPLX to """{"code":200,"data":"译文"}""",
        )
        for ((provider, payload) in cases) assertEquals(provider.name, "译文", TitleTranslationProtocol.parse(provider, payload))
    }

    @Test fun rejectsRefusalsIncompleteResultsAndUnsafeEndpoints() {
        val chat = """{"choices":[{"finish_reason":"length","message":{"content":"部分结果"}}]}"""
        val gemini = """{"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"部分结果"}]}}]}"""
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.OPENAI, chat) }
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.GEMINI, gemini) }
        assertThrows(IllegalArgumentException::class.java) { TitleTranslationProtocol.parse(TranslationProvider.DEEPLX, """{"code":429,"data":"假译文"}""") }
        for (url in listOf("http://translate.example/v1", "https://user@translate.example/v1",
            "https://translate.example:444/v1", "https://translate.example/v1?key=secret")) {
            assertThrows(IllegalArgumentException::class.java) { TranslationProfile(TranslationProvider.OPENAI, endpoint = url).normalized() }
        }
    }

    @Test fun credentialsStayInProviderHeadersAndGoogleNeedsNoConfiguration() {
        val title = "测试 ABC-100"
        val google = TitleTranslationProtocol.request(TranslationProfile(TranslationProvider.GOOGLE), title)
        assertNull(google.body)
        assertTrue(google.headers.isEmpty())
        assertEquals(title, google.url.queryParameter("q"))
        val gemini = TranslationProfile(TranslationProvider.GEMINI, enabled = true, apiKey = "fixture-key").normalized()
        val request = TitleTranslationProtocol.request(gemini, title)
        assertTrue(request.url.encodedPath.endsWith("/models/" + gemini.model + ":generateContent"))
        assertFalse(request.url.toString().contains("fixture-key"))
        assertEquals("fixture-key", request.headers["x-goog-api-key"])
        val deepL = TitleTranslationProtocol.request(TranslationProfile(TranslationProvider.DEEPL, apiKey = "fixture-key"), title)
        assertEquals("DeepL-Auth-Key fixture-key", deepL.headers["Authorization"])
        assertEquals("ZH-HANS", Json.parseToJsonElement(requireNotNull(deepL.body)).objectValue().string("target_lang"))
    }
}
