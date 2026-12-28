package io.github.teamper.jhs.parsers

import org.junit.Assert.*
import org.junit.Test

class SharedTextTest {
    @Test fun mixedLinesKeepTheFirstOccurrenceAndSeparateInvalidFromDuplicates() {
        val mixed = checkNotNull(javaClass.getResource("/shared-text.txt")).readText()
        val parsed = parseSharedText(mixed)
        assertNull(parsed.error)
        assertEquals(listOf("ABC-123", "IPX-001", "FC2-PPV-1234567", "HEYZO-1234", "1234567", "ABC-1",
            "JAVDB-VPKBR", "JAVDB-A_B", "ABC-2"), parsed.numbers)
        assertEquals(5, parsed.duplicates)
        assertEquals(listOf("STUDIO-NAME", "FC2", "FC2-PPV", "IPZZ", "BAD"), parsed.invalid)
        assertEquals(listOf("ABC-1"), parseSharedText("ABC-1 abc-1 bad").numbers)
        assertEquals(listOf("ABC-1", "ABC-2"), parseSharedText("番号：ABC-1\n番號: ABC-2").numbers)
        assertNotNull(parseSharedText("FC2 FC2PPV STUDIO-NAME 无效").error)
    }

    @Test fun browserAndChatLinksUseOnlyTheVerifiedMoviePath() {
        for (text in listOf("ABC-999\n不可作为元数据的标题\nhttps://javdb.com/v/Ab_1-",
            "作品标题：https://JAVDB.COM:443/v/Ab_1-/?locale=zh#reviews。",
            "https://javdb.com/v/Ab_1- 标题", "Title https://javdb.com/v/Ab_1-.")) {
            val parsed = parseSharedText(text)
            val work = requireNotNull(parsed.detail) { text }
            assertTrue(parsed.numbers.isEmpty())
            assertNull(work.number)
            assertFalse(work.eligible)
            assertEquals("Ab_1-", work.id)
            assertEquals("https://javdb.com/v/Ab_1-", work.url)
            assertTrue(JavDbTabs.supports(work))
        }
    }

    @Test fun rejectedLinksNeverFallBackToAnEmbeddedNumberOrPartialLink() {
        val urls = listOf("http://javdb.com/v/x", "https://javdb.com.evil.test/v/x", "https://evil.test@javdb.com/v/x",
            "https://javdb.com@evil.test/v/x", "https://javdb.com:8443/v/x", "https://javdb.com/actors/x",
            "https://javdb.com/v/a/b", "https://javdb.com/v/../v/x", "https://javdb.com/%2e%2e/v/x",
            "https://javdb.com/v/x/..", "https://javdb.com/v/x/.", "https://javdb.com/v/x/../v/y",
            "https://javdb.com/v/%78", "https://javdb.com/v/x%2Fz", "https://javdb.com/v/" + "a".repeat(65),
            "https://javdb.com/v/x?next=https://evil.test", "https://javdb.com/v/x https://javdb.com/v/y",
            "https://javdb.com/v/x https://evil.test", "javascript:alert(1)", "intent://javdb.com/v/x",
            "file:///x", "javdb.com/v/x", "https://javdb.com\\@other/v/x", "https://javdb.com/v/x\u202ey")
        for (url in urls) {
            val parsed = parseSharedText("ABC-123 $url")
            assertNotNull(url, parsed.error)
            assertNull(url, parsed.detail)
            assertTrue(url, parsed.numbers.isEmpty())
        }
    }

    @Test fun limitsRejectTheEntireInputEvenWhenTheExtraTokensAreDuplicates() {
        assertEquals(76, parseSharedText((1..76).joinToString(" ") { "ABC-$it" }).numbers.size)
        assertNull(parseSharedText("ABC-1 ".repeat(SHARE_ITEM_LIMIT)).error)
        for (text in listOf("ABC-1 ".repeat(SHARE_ITEM_LIMIT + 1), "ABC-1" + " ".repeat(SHARE_TEXT_LIMIT),
            "a.".repeat(SHARE_TEXT_LIMIT / 2), "㍿".repeat(SHARE_TEXT_LIMIT / 2))) {
            val parsed = parseSharedText(text)
            assertNotNull(parsed.error)
            assertTrue(parsed.numbers.isEmpty())
        }
    }
}
