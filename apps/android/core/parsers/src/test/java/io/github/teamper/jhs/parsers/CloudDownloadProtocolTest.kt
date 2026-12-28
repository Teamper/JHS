package io.github.teamper.jhs.parsers

import io.github.teamper.jhs.model.*
import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class CloudDownloadProtocolTest {
    private fun fixture(name: String) = File(requireNotNull(System.getProperty("jhs.repository")),
        "tests/fixtures/integrations/$name.json").readText()
    private val one = Json.parseToJsonElement(fixture("one115/android-ed2k")).objectValue()

    @Test fun ed2kTaskAndFileEvidenceAreKeptSeparate() {
        val task = ProviderParser.cloudTasks("one115", one["page"].toString()).single()
        assertEquals("c".repeat(40), task.hash)
        assertEquals(TaskTarget115("504", "810", "43", "abcdefabcd0123456789abcdef012345", 87654321), task.target115)
        assertEquals(SubmissionStatus.UNKNOWN, ProviderParser.submission("one115", one["duplicate"].objectValue()))
        assertEquals(SubmissionStatus.ACCEPTED, ProviderParser.submission("one115", one["accepted"].objectValue()))
        val file = CloudDownloadProtocol.details(one["details"].toString(), "810", "17")
        assertEquals(file, CloudDownloadProtocol.directory(one["parent"].toString(), "43", "17").entries.first())
        assertThrows(IllegalArgumentException::class.java) { CloudDownloadProtocol.details(one["details"].toString(), "810", "18") }
        assertThrows(IllegalArgumentException::class.java) { CloudDownloadProtocol.details(one["details"].toString(), "812", "17") }
        assertThrows(IllegalArgumentException::class.java) { CloudDownloadProtocol.directory(one["parent"].toString(), "99", "17") }
    }

    @Test fun strictEd2kLinkHasOneSafeFilenameAndPositiveSize() {
        val link = "ed2k://|file|a%20b+c.mkv|12345|" + "A".repeat(32) + "|/"
        assertEquals(Ed2kFile("a b+c.mkv", "a".repeat(32), 12345), CloudDownloadProtocol.ed2k(link))
        for (invalid in listOf(link + "other", link.dropLast(1), link.replace("a%20", "%2F"),
            link.replace("a%20", "%0A"), link.replace("12345", "0"), link.replace("12345", "9007199254740992"),
            link.replace("file", "server"), link + "\r\n", link.replace("AAA", "A"))) {
            assertNull(CloudDownloadProtocol.ed2k(invalid))
        }
    }

    @Test fun taskAndResourceIdentitiesStayDistinctOnRetry() {
        val tasks = ProviderParser.cloudTasks("pan123", fixture("pan123/android-retry"))
        assertEquals(listOf("9001", "9002", "9003"), tasks.map { it.id })
        assertEquals(listOf("42", "42", "43"), tasks.map { it.hash })
        assertEquals(listOf(DownloadState.FAILED, DownloadState.COMPLETED, DownloadState.PENDING), tasks.map { it.progress })
        val duplicate = Json.parseToJsonElement("""{"code":112,"message":"任务已存在"}""").objectValue()
        assertEquals(SubmissionStatus.UNKNOWN, ProviderParser.submission("pan123", duplicate))
    }

    @Test fun retrySubmitsNewlyResolvedResourceAndFileIdsWithTheirOriginalJsonTypes() {
        val initial = fixture("pan123/resolve")
        fun request(json: String) = CloudDownloadProtocol.submit123(
            ProviderParser.resolve123(Json.parseToJsonElement(json).objectValue()))
        assertEquals(Json.parseToJsonElement("""{"resource_list":[{"resource_id":42,"select_file_id":[101,102]}]}"""),
            request(initial))
        val changed = initial.replace("42", "\"new-id\"").replace("101", "\"file-1\"")
        assertEquals(Json.parseToJsonElement("""{"resource_list":[{"resource_id":"new-id","select_file_id":["file-1",102]}]}"""),
            request(changed))
        assertThrows(IllegalArgumentException::class.java) { request(initial.replace("102", "101")) }
    }
}
