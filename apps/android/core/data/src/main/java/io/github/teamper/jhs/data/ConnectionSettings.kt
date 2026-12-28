package io.github.teamper.jhs.data

import io.github.teamper.jhs.device.JhsDeviceStore
import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.TitleTranslationService
import io.github.teamper.jhs.parsers.TranslationFailure
import io.github.teamper.jhs.parsers.TranslationProblem
import io.github.teamper.jhs.parsers.TranslationProfile
import io.github.teamper.jhs.parsers.TranslationProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

interface ConnectionSettings {
    val translationVersion: StateFlow<Int>
    suspend fun serverConfig(kind: String): Pair<String, String>?
    suspend fun saveServer(kind: String, url: String, key: String)
    suspend fun translationProfiles(): List<TranslationProfile>
    suspend fun saveTranslation(profiles: List<TranslationProfile>)
    suspend fun translate(title: String, version: Int, retry: Boolean): String
}

class EncryptedConnectionSettings(
    private val credentials: JhsDeviceStore,
    translator: TitleTranslationService,
    scope: CoroutineScope,
) : ConnectionSettings {
    private val version = MutableStateFlow(0)
    private val servers = MutableStateFlow(0)
    val serverVersion = servers.asStateFlow()
    private val requests = TitleRequests(scope) { title ->
        val profiles = try { translationProfiles() }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { throw TranslationFailure(TranslationProblem.SETTINGS) }
        translator.translate(title, profiles)
    }
    override val translationVersion = version.asStateFlow()

    override suspend fun serverConfig(kind: String): Pair<String, String>? = withContext(Dispatchers.IO) {
        val data = credentials.get("jhs-native-media-$kind")?.let(Json::parseToJsonElement).objectValue()
        val url = data.string("url") ?: return@withContext null
        url to data.string("key").orEmpty()
    }

    override suspend fun saveServer(kind: String, url: String, key: String) = withContext(Dispatchers.IO) {
        credentials.set("jhs-native-media-$kind", buildJsonObject { put("url", url); put("key", key) }.toString())
        servers.update { it + 1 }
    }

    override suspend fun translationProfiles(): List<TranslationProfile> = withContext(Dispatchers.IO) {
        decodeTranslationProfiles(credentials.get(TRANSLATION_KEY))
    }

    override suspend fun saveTranslation(profiles: List<TranslationProfile>) {
        withContext(Dispatchers.IO + NonCancellable) {
            val normalized = profiles.map(TranslationProfile::normalized)
            credentials.set(TRANSLATION_KEY, JsonArray(normalized.map { profile ->
                buildJsonObject {
                    put("provider", profile.provider.name)
                    put("enabled", profile.enabled)
                    put("endpoint", profile.endpoint)
                    put("model", profile.model)
                    put("key", profile.apiKey)
                }
            }).toString())
            withContext(Dispatchers.Main.immediate) { version.value = requests.reset() }
        }
    }

    fun disableTranslation() {
        version.value = requests.reset(keepSuccesses = true)
    }

    override suspend fun translate(title: String, version: Int, retry: Boolean): String =
        withContext(Dispatchers.Main.immediate) { requests.read(title, version, retry) }

    private companion object { const val TRANSLATION_KEY = "jhs-native-translation-profiles" }
}

internal fun decodeTranslationProfiles(raw: String?): List<TranslationProfile> {
    // Only a new installation gets an enabled default. A saved subset is an explicit allowlist.
    if (raw == null) return TranslationProvider.entries.map { TranslationProfile(it) }
    val stored = Json.parseToJsonElement(raw).jsonArray.mapNotNull { value ->
        val item = value.jsonObject
        val provider = TranslationProvider.entries.firstOrNull { it.name == item.string("provider") } ?: return@mapNotNull null
        TranslationProfile(provider, item.bool("enabled"), item.string("endpoint") ?: provider.endpoint,
            item.string("model") ?: provider.model, item.string("key").orEmpty())
    }.distinctBy(TranslationProfile::provider)
    return stored + TranslationProvider.entries.filter { provider -> stored.none { it.provider == provider } }
        .map { TranslationProfile(it, enabled = false) }
}
