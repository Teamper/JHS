package io.github.teamper.jhs.device

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

object PortableCrypto {
    private const val PORTABLE_SECRET = "x7k9p3"
    private const val NONCE_SIZE = 12
    private val random = SecureRandom()
    private val portableKey by lazy { key(PORTABLE_SECRET) }

    fun encrypt(text: String): String = encrypt(text, ByteArray(NONCE_SIZE).also(random::nextBytes))

    fun encrypt(text: String, installationSecret: String): String =
        seal(text, ByteArray(NONCE_SIZE).also(random::nextBytes), key(installationSecret))

    internal fun encrypt(text: String, nonce: ByteArray): String = seal(text, nonce, portableKey)

    private fun seal(text: String, nonce: ByteArray, key: SecretKeySpec): String {
        val output = ByteArrayOutputStream()
        seal(output, nonce, key) { stream -> stream.writer().use { it.write(text) } }
        return output.toString("US-ASCII")
    }

    fun encryptTo(output: OutputStream, write: (OutputStream) -> Unit) =
        seal(output, ByteArray(NONCE_SIZE).also(random::nextBytes), portableKey, write)

    private fun seal(output: OutputStream, nonce: ByteArray, key: SecretKeySpec, write: (OutputStream) -> Unit) {
        require(nonce.size == NONCE_SIZE)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce))
        Base64.getEncoder().wrap(output).use { encoded ->
            encoded.write(nonce)
            // Explicit doFinal propagates authentication/provider failures. Keep the v1 nonce/cipher/tag layout.
            val plaintext = object : OutputStream() {
                override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
                override fun write(b: ByteArray, off: Int, len: Int) {
                    cipher.update(b, off, len)?.let(encoded::write)
                }
            }.buffered(32768)
            write(plaintext)
            plaintext.flush()
            encoded.write(cipher.doFinal())
        }
    }

    fun decrypt(text: String, installationSecret: String? = null): String {
        val clean = if (text.any(Char::isWhitespace)) text.filterNot(Char::isWhitespace) else text
        val bytes = Base64.getDecoder().decode(clean)
        return open(bytes, bytes.size, installationSecret).decodeToString(throwOnInvalidSequence = true)
    }

    // Authenticate before handing any plaintext to the JSON decoder. No plaintext staging files.
    fun decrypt(file: File): ByteArray {
        val length = file.length()
        require(length in 1..64L * 1024 * 1024)
        val bytes = ByteArray((length / 4 * 3 + 3).toInt())
        val reader = file.reader()
        val input = object : InputStream() {
            private val block = CharArray(16384)
            private var current = 0
            private var end = 0
            override fun read(): Int {
                while (true) {
                    if (current >= end) {
                        end = reader.read(block)
                        current = 0
                        if (end < 0) return -1
                    }
                    val next = block[current++]
                    if (next.isWhitespace()) continue
                    require(next.code <= 127)
                    return next.code
                }
            }
            override fun close() = reader.close()
        }
        var size = 0
        Base64.getDecoder().wrap(input).use { decoded ->
            while (size < bytes.size) {
                val count = decoded.read(bytes, size, bytes.size - size)
                if (count < 0) break
                size += count
            }
            require(input.read() == -1) { "备份密文格式异常。" }
        }
        return open(bytes, size, null)
    }

    private fun open(bytes: ByteArray, size: Int, installationSecret: String?): ByteArray {
        require(size >= NONCE_SIZE + 16) { "备份密文不完整。" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, installationSecret?.let(::key) ?: portableKey, GCMParameterSpec(128, bytes, 0, NONCE_SIZE))
        return cipher.doFinal(bytes, NONCE_SIZE, size - NONCE_SIZE)
    }

    private fun key(secret: String): SecretKeySpec {
        val spec = PBEKeySpec("$secret.jhs.v1".toCharArray(), "jhs-backup".encodeToByteArray(), 100_000, 256)
        return try {
            SecretKeySpec(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded, "AES")
        } finally {
            spec.clearPassword()
        }
    }
}
