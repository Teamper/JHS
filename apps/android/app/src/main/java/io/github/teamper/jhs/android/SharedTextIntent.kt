package io.github.teamper.jhs.android

import android.app.ActivityManager
import android.content.Intent
import io.github.teamper.jhs.discover.ShareInput
import io.github.teamper.jhs.parsers.SHARE_TEXT_LIMIT
import java.lang.ref.WeakReference

internal fun Intent.sharedText(restored: Boolean = false): ShareInput? {
    if (restored || flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0 ||
        action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return null
    val unsupported = ShareInput(error = "仅接收纯文本，请分享番号或 JavDB 作品链接。")
    val oversized = ShareInput(error = "分享文本不能超过 $SHARE_TEXT_LIMIT 个字符。")
    return try {
        if (action != Intent.ACTION_SEND || type != "text/plain" || data != null || hasExtra(Intent.EXTRA_STREAM))
            return unsupported
        val clip = clipData
        if (clip != null && (clip.itemCount != 1 || clip.getItemAt(0).let { it.uri != null || it.intent != null }))
            return unsupported
        // Never coerce a URI, dereference a stream, preserve spans or consult the clipboard.
        val raw = getCharSequenceExtra(Intent.EXTRA_TEXT) ?: clip?.getItemAt(0)?.text ?: return unsupported
        if (raw.length > SHARE_TEXT_LIMIT) return oversized
        val text = raw.toString()
        val title = if (text.trimStart().startsWith("https://", true))
            getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: getCharSequenceExtra(Intent.EXTRA_TITLE) else null
        if (title != null && title.length > SHARE_TEXT_LIMIT) return oversized
        if (title == null || title.isBlank() || title.toString() == text) ShareInput(text)
        else if (title.length > SHARE_TEXT_LIMIT - text.length - 1) oversized
        else ShareInput(title.toString() + "\n" + text)
    } catch (_: RuntimeException) { unsupported }
}

// Some senders launch in their own task. Deliver to the retained coordinator without using
// CLEAR_TOP or singleTask, either of which would destroy a login activity above MainActivity.
internal object ShareTask {
    private var owner = WeakReference<AppCoordinator>(null)
    private var taskId = -1

    fun bind(id: Int, coordinator: AppCoordinator) {
        owner = WeakReference(coordinator)
        taskId = id
    }

    fun unbind(coordinator: AppCoordinator) {
        if (owner.get() === coordinator) owner.clear()
    }

    fun forward(activity: MainActivity, input: ShareInput): Boolean {
        val active = owner.get() ?: return false
        if (activity.taskId == taskId) {
            active.receiveShare(input)
            return true
        }
        val task = activity.getSystemService(ActivityManager::class.java).appTasks
            .firstOrNull { it.taskInfo?.taskId == taskId } ?: return false
        active.receiveShare(input)
        // An OS task restriction can defer display until the owner is foregrounded.
        try { task.moveToFront() } catch (_: SecurityException) { }
        catch (_: IllegalArgumentException) { }
        return true
    }
}
