package io.github.teamper.jhs.android

import android.content.Context
import android.net.Uri
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class SubtitleExportViewModel(private val context: Context, private val saved: SavedStateHandle) : ViewModel() {
    private val writer = Mutex()

    suspend fun prepare(bytes: ByteArray) = writer.withLock {
        check(saved.get<String>(PENDING) == null) { "已有字幕文件正在保存。" }
        val name = "jhs-subtitle-" + UUID.randomUUID() + ".tmp"
        val file = context.cacheDir.resolve(name)
        try {
            withContext(Dispatchers.IO) { file.writeBytes(bytes) }
            saved[PENDING] = name
        } catch (error: Exception) {
            withContext(NonCancellable + Dispatchers.IO) { file.delete() }
            throw error
        }
    }

    suspend fun complete(uri: Uri?): Boolean {
        val name = saved.remove<String>(PENDING) ?: return false
        check(NAME.matches(name))
        val file = context.cacheDir.resolve(name)
        try {
            if (uri == null) return false
            withContext(Dispatchers.IO) {
                val output = context.contentResolver.openOutputStream(uri, "wt") ?: error("无法保存字幕文件。")
                output.use { stream -> file.inputStream().use { it.copyTo(stream) } }
            }
            return true
        } finally {
            withContext(NonCancellable + Dispatchers.IO) { file.delete() }
        }
    }

    private companion object {
        const val PENDING = "subtitleExportFile"
        val NAME = Regex("jhs-subtitle-[A-Za-z0-9_-]+\\.tmp")
    }
}
