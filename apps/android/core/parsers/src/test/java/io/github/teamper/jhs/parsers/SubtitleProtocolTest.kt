package io.github.teamper.jhs.parsers

import org.junit.Assert.*
import org.junit.Test

class SubtitleProtocolTest {
    @Test fun validatesSubtitleBytesWithoutChangingTheirEncoding() {
        val srt = "1\r\n00:00:01,000 --> 00:00:03,000\r\n简体字幕\r\n"
        val fixture = srt.toByteArray(charset("GB18030"))
        assertArrayEquals(fixture, SubtitleFormat.parse("srt", fixture, "application/x-subrip").bytes)
        assertEquals("ABC-123.part1.srt", SubtitleFormat.filename("ABC-123.part1", "srt"))
        assertEquals("vtt", SubtitleFormat.parse("vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n样本".encodeToByteArray()).extension)
        assertThrows(IllegalArgumentException::class.java) { SubtitleFormat.parse("srt", fixture, "text/html;charset=UTF-8") }
        assertThrows(IllegalArgumentException::class.java) { SubtitleFormat.parse("srt", "<html>error</html>".encodeToByteArray()) }
        assertThrows(IllegalArgumentException::class.java) { SubtitleFormat.filename("../字幕", "srt") }
    }

    @Test fun keepsMatchedVideoDirectoryAndReadsUploadEvidence() {
        val data = """{"state":true,"data":[{"fid":"23","pid":"45","n":"ABC-123.part1.mkv"},{"fid":52,"cid":"45","n":"ABC-1234.mkv"},{"fid":34,"pid":"invalid","n":"ABC-123.mp4"}]}"""
        val files = ProviderParser.files115(data, "ABC-123")
        assertEquals(listOf("23", "34"), files.map { it.id })
        assertEquals("45", files.first().folderId)
        assertNull(files.last().folderId)
        val folder = Cloud115SubtitleProtocol.directory("""{"state":1,"count":2,"data":[{"fid":23,"n":"ABC-123.mkv","s":125},{"cid":24,"n":"子目录"}]}""", 100)
        assertEquals(2, folder.count)
        assertEquals(125L, requireNotNull(folder.files.single().size))
        assertEquals("23", Cloud115SubtitleProtocol.uploadedId("""{"state":true,"data":{"file_id":23}}"""))
        assertNull(Cloud115SubtitleProtocol.uploadedId("""{"state":true}"""))
    }

    @Test fun uploadFormOnlyAcceptsTheTrustedOssRoot() {
        fun payload(host: String) = """{"state":true,"host":"$host","object":"folder/asset","policy":"p","accessid":"a","callback":"c","signature":"s"}"""
        val trusted = "https://bucket.oss-cn-shenzhen.aliyuncs.com"
        val form = Cloud115SubtitleProtocol.uploadForm(payload(trusted))
        assertEquals("$trusted/", form.target.toString())
        assertEquals("folder/asset", form.fields["key"])
        for (host in listOf(
            "$trusted.evil.test", "$trusted/?token=no", "$trusted:8443/", "$trusted/other",
            "http://bucket.oss-cn-shenzhen.aliyuncs.com", "https://user@bucket.oss-cn-shenzhen.aliyuncs.com",
        )) assertThrows(IllegalArgumentException::class.java) { Cloud115SubtitleProtocol.uploadForm(payload(host)) }
    }

    @Test fun magnetMetadataAndSubtitleBadgesAreParsedIndependently() {
        val base = okhttp3.HttpUrl.Builder().scheme("https").host("example.test").build()
        val uri = "magnet:?xt=urn:btih:" + "a".repeat(40)
        val html = """<table><tr><td><a href="$uri">ABC-123 内嵌中字</a></td><td>1.5 GiB</td><td>2026-11-01</td></tr></table>"""
        val row = ProviderParser.externalMagnets(html, base).single()
        assertTrue(row.subtitle)
        assertEquals("1.5 GiB · 2026-11-01", row.metadata)
        assertFalse(ProviderParser.externalMagnets(html.replace("内嵌中字", "无字幕"), base).single().subtitle)
    }
}
