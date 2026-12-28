package io.github.teamper.jhs.cloud

import io.github.teamper.jhs.model.*
import io.github.teamper.jhs.parsers.RemoteFile115
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class Rename115Test {
    private val work = Work("abc", Source.JAVDB, "ABC-123", "作品/标题", actorNames = listOf("示例"))
    private val file = RemoteFile115("810", "43", "ABC-123 HD.mkv", 87654321L, false)
    private val task = TaskTarget115("504", "810", "43", "a".repeat(32), 87654321)
    private val ed2k = "ed2k://|file|ABC-123%20HD.mkv|87654321|" + "a".repeat(32) + "|/"

    @Test fun manualRenameIsAlsoBoundToTheSessionThatFoundTheFile() {
        val selected = CloudFile(file.id, file.name, null, file.size, file.parent, sessionGeneration = 7)
        assertEquals(7, Rename115.selectionGeneration(selected, 7))
        assertThrows(IllegalStateException::class.java) { Rename115.selectionGeneration(selected, 8) }
        assertThrows(IllegalStateException::class.java) { Rename115.selectionGeneration(selected.copy(sessionGeneration = null), 7) }
    }

    @Test fun templateKeepsCodeDiscSuffixAndExtensionAndLimitsUtf8() {
        assertEquals("ABC-123-CD1-4K.mp4", Rename115.preview(""))
        assertEquals("ABC-123 作品标题-CD1.mp4", Rename115.preview("\${code} \${title}"))
        assertEquals("ABC-123 示例.mkv", Rename115.filename("\${code} \${actors}", "ABC-123", "", "示例", file.name))
        assertNull(Rename115.preview("\${title}"))
        assertNull(Rename115.preview("\${code} \${unknown}"))
        val result = Rename115.filename("\${code} \${title}\${suffix}", "ABC-123", "/\n|?*<>:..\u202e" + "汉".repeat(100),
            "", "ABC-123-CD2-4K.MKV")!!
        assertTrue(result.startsWith("ABC-123"))
        assertTrue(result.endsWith("-CD2-4K.MKV"))
        assertTrue(result.toByteArray().size <= 240)
        assertFalse(result.any { it.isISOControl() || it in "/\\|?*<>:\u202e" })
    }

    @Test fun directFileNeedsTaskIdentitySameFolderSameSizeAndNoCollision() {
        fun plan(output: RemoteFile115, entries: List<RemoteFile115>) =
            Rename115.plan(task, work, ed2k, "", output, entries)
        assertEquals("ABC-123.mkv", plan(file, listOf(file))?.next)
        val other = file.copy(id = "811")
        assertNull(plan(other, listOf(other)))
        assertNull(plan(file, listOf(file, file)))
        assertNull(plan(file, listOf(file.copy(size = 5L))))
        assertNull(plan(file, listOf(file, other.copy(name = "ＡＢＣ-123.MKV"))))
        assertNull(plan(file, listOf(file, other.copy(parent = "6"))))
        for (bad in listOf(file.copy(name = "ABC-1234.mp4"), file.copy(name = "ABC-123 ABC-456.mp4"),
            file.copy(name = "ABC-123-sample.mp4"), file.copy(name = "ABC-123.exe"), file.copy(size = 1), file.copy(parent = "99"))) {
            assertNull(plan(bad, listOf(bad)))
        }
    }

    @Test fun onlyAnUnambiguousVideoInTheExactTaskDirectoryCanBeChanged() {
        val directory = RemoteFile115("43", "10", "ABC-123", null, true)
        val torrent = task.copy(fileId = directory.id, parentId = directory.parent, ed2kSize = null)
        val magnet = "magnet:?xt=urn:btih:" + "a".repeat(40)
        fun plan(entries: List<RemoteFile115>) = Rename115.plan(torrent, work, magnet, "", directory, entries)
        assertEquals(file.id, plan(listOf(file))?.file?.id)
        assertNull(plan(listOf(file, file.copy(id = "811", name = "ABC-123-CD2.mp4"))))
        assertNull(plan(listOf(file, directory.copy(id = "987", parent = "43"))))
        assertNull(Rename115.plan(torrent, work, ed2k, "", directory, listOf(file)))
    }

    @Test fun finalReadAndLiveSettingsGateTheSingleEditAndReadbackConfirmsIt() = runBlocking {
        val plan = RenamePlan(file, "ABC-123.mkv")
        var edits = 0
        var accountChecks = 0
        var remote = file
        suspend fun attempt(enabled: Boolean = true, confirm: Boolean = true) = plan.execute(
            { id -> assertEquals(file.id, id); remote }, { accountChecks++ }, { enabled },
        ) { id, name ->
            assertEquals(file.id, id)
            edits++
            if (confirm) remote = file.copy(name = name)
        }
        remote = file.copy(parent = "500")
        assertEquals(RenameResult.SKIPPED, attempt())
        remote = file
        assertEquals(RenameResult.SKIPPED, attempt(enabled = false))
        assertEquals(0, edits)
        assertEquals(RenameResult.UNCONFIRMED, attempt(confirm = false))
        assertEquals(1, edits)
        assertEquals(RenameResult.RENAMED, attempt())
        assertEquals(2, edits)
        assertEquals(5, accountChecks)
    }

    @Test fun accountSwitchJustBeforePostingBlocksTheWrite() {
        var edits = 0
        assertThrows(IllegalStateException::class.java) {
            runBlocking {
                RenamePlan(file, "ABC-123.mkv").execute({ file }, { error("switched") }, { true }) { _, _ -> edits++ }
            }
        }
        assertEquals(0, edits)
    }
}
