package io.github.teamper.jhs.device

import java.util.Base64
import javax.crypto.AEADBadTagException
import org.junit.Assert.*
import org.junit.Test

class PortableCryptoTest {
    @Test fun matchesDesktopWebCryptoBytes() {
        val clear = """{"data_version":4,"car_list":[],"setting":{"name":"portable"}}"""
        val wire = "AAECAwQFBgcICQoLPH+Z6LSPLLs/dkMJG0l/aIEwFpUgbNAKKed+b5AulGF5KyQg3gDtX+alOwMg5GYJNEm6U1clZe/wG46KSHRgGugpUQE875H7H6p7CWPB"
        assertEquals(wire, PortableCrypto.encrypt(clear, ByteArray(12) { it.toByte() }))
        assertEquals(clear, PortableCrypto.decrypt(wire))
        assertNotEquals(PortableCrypto.encrypt(clear), PortableCrypto.encrypt(clear))
        val edited = Base64.getDecoder().decode(wire).apply { this[lastIndex] = (last().toInt() xor 1).toByte() }
        assertThrows(AEADBadTagException::class.java) { PortableCrypto.decrypt(Base64.getEncoder().encodeToString(edited)) }
    }
}
