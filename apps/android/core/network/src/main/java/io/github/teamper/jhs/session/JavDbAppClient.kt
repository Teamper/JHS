package io.github.teamper.jhs.session

import android.os.Build
import io.github.teamper.jhs.device.JhsDeviceStore
import java.io.Closeable
import java.io.InterruptedIOException
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

fun interface JavDbAppReader {
    suspend fun read(path: String, params: Map<String, String>, authenticated: Boolean): JsonObject
}

internal interface AppCredentials {
    fun application(): AppCredential?
    fun device(): AppCredential?
    fun save(device: AppCredential)
    fun token(): String?
}

// These records stay in the install's Keystore-backed store, outside Room and portable backups.
private class EncryptedAppCredentials(private val store: JhsDeviceStore) : AppCredentials {
    private fun credential(value: String?): AppCredential? {
        if (value.isNullOrBlank()) return null
        return try { AppCredential.from(Json.parseToJsonElement(value) as? JsonObject) }
        catch (_: IllegalArgumentException) { null }
    }

    // Only an application credential issued for this integration can authorize new registrations.
    override fun application() = credential(store.get("jhs-native-javdb-application"))
    override fun device() = credential(store.readCompatible("jhs_javdb_app_device"))
    override fun save(device: AppCredential) {
        val record = buildJsonObject { put("id", device.id); put("secret", device.secret) }
        store.set("jhs_javdb_app_device", JsonPrimitive(record.toString()).toString())
    }

    override fun token() = store.readCompatible("jhs_appAuthorization")?.trim()
        ?.replaceFirst(Regex("^Bearer\\s+", RegexOption.IGNORE_CASE), "")?.takeIf(::validCredential)
}

/** Anonymous HTTP transport, never the web login's CookieManager. Only registration may POST. */
class JavDbAppClient internal constructor(
    private val http: JhsHttp,
    private val credentials: AppCredentials,
    private val profile: Map<String, String>,
) : JavDbAppReader, Closeable {
    constructor(http: JhsHttp, store: JhsDeviceStore, version: String, versionCode: Int) : this(
        http, EncryptedAppCredentials(store), mapOf(
            "platform" to "android", "app_channel" to "jhs", "app_version" to version,
            "app_version_number" to versionCode.toString(), "system_version" to Build.VERSION.RELEASE,
            "device_model" to Build.MODEL, "device_name" to Build.DEVICE, "device_uuid" to UUID.randomUUID().toString(),
        ),
    )

    private val registration = Mutex()
    private val active = mutableSetOf<Job>()
    private var closed = false
    private var current: AppCredential? = null
    private var expired: AppCredential? = null

    override fun close() = retire(close = true)

    fun invalidate() = retire(close = false)

    private fun retire(close: Boolean) {
        val jobs = synchronized(active) {
            if (close) {
                closed = true
                expired = null
            }
            current = null
            active.toList().also { active.clear() }
        }
        jobs.forEach { it.cancel() }
    }

    private fun Job.checkActive() {
        ensureActive()
        if (this !in active) throw CancellationException("JavDB App 会话已更新")
    }

    override suspend fun read(path: String, params: Map<String, String>, authenticated: Boolean): JsonObject {
        require(JavDbAppProtocol.readable(path) && params.keys.none { it in profile })
        return withContext(Dispatchers.IO) {
            val owner = coroutineContext.job
            synchronized(active) {
                if (closed) throw CancellationException("JavDB App 已关闭")
                active.add(owner)
            }
            try {
                val token = if (authenticated) credentials.token() ?: throw JavDbAppException(AppFailure.AUTH_REQUIRED) else null
                val data = try { get(path, params, token) }
                catch (error: JavDbAppException) {
                    if (authenticated || error.reason != AppFailure.AUTH_REQUIRED) throw error
                    get(path, params, credentials.token() ?: throw error)
                }
                synchronized(active) { owner.checkActive() }
                data
            } catch (error: Exception) {
                synchronized(active) { owner.checkActive() }
                throw when (error) {
                    is CancellationException, is JavDbAppException -> error
                    is InterruptedIOException -> JavDbAppException(AppFailure.TIMEOUT)
                    is java.io.IOException -> JavDbAppException(AppFailure.NETWORK)
                    else -> JavDbAppException(AppFailure.UNAVAILABLE)
                }
            } finally {
                synchronized(active) { active.remove(owner) }
            }
        }
    }

    private suspend fun get(path: String, params: Map<String, String>, token: String?): JsonObject {
        repeat(2) { attempt ->
            val device = acquire()
            try {
                return send(path, profile + params, device, token)
            } catch (error: JavDbAppException) {
                if (error.reason != AppFailure.DEVICE_EXPIRED) throw error
                val owner = currentCoroutineContext().job
                synchronized(active) {
                    owner.checkActive()
                    if (device === current) {
                        expired = device
                        current = null
                    }
                }
                if (attempt == 1) throw error
            }
        }
        error("设备已失效。")
    }

    // Concurrent first reads share the winning registration. A cancelled owner releases the mutex.
    private suspend fun acquire(): AppCredential = registration.withLock {
        val owner = currentCoroutineContext().job
        val stale = synchronized(active) {
            owner.checkActive()
            current?.let { return it }
            expired
        }
        val cached = credentials.device()?.takeUnless { it.matches(stale) }
        val device = cached ?: run {
            val key = credentials.application() ?: throw JavDbAppException(AppFailure.UNAVAILABLE)
            val data = send(JavDbAppProtocol.registration, emptyMap(), key, null)
            AppCredential.from(data, "device_")?.takeUnless { it.matches(stale) }
                ?: throw JavDbAppException(AppFailure.MALFORMED)
        }
        synchronized(active) {
            owner.checkActive()
            if (cached == null) credentials.save(device)
            owner.checkActive()
            current = device
            expired = null
        }
        device
    }

    private suspend fun send(path: String, params: Map<String, String>, key: AppCredential, token: String?): JsonObject {
        val request = JavDbAppProtocol.request(path, params, key, token)
        val owner = currentCoroutineContext().job
        synchronized(active) { owner.checkActive() }
        val result = http.request(request.url, { it == request.url }, request.method, request.headers)
        synchronized(active) { owner.checkActive() }
        if (result.url != request.url || result.code in 300..399) throw JavDbAppException(AppFailure.PROTOCOL_REJECTED)
        return JavDbAppProtocol.response(result.code, result.text, path == JavDbAppProtocol.registration)
    }
}
