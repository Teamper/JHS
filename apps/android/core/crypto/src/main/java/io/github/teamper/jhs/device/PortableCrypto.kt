package io.github.teamper.jhs.device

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
        require(nonce.size == NONCE_SIZE)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce))
        return Base64.getEncoder().encodeToString(nonce + cipher.doFinal(text.encodeToByteArray()))
    }

    fun decrypt(text: String, installationSecret: String? = null): String {
        val bytes = Base64.getDecoder().decode(text.trim().filterNot(Char::isWhitespace))
        require(bytes.size >= NONCE_SIZE + 16) { "备份密文不完整。" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, installationSecret?.let(::key) ?: portableKey, GCMParameterSpec(128, bytes, 0, NONCE_SIZE))
        return cipher.doFinal(bytes, NONCE_SIZE, bytes.size - NONCE_SIZE).decodeToString(throwOnInvalidSequence = true)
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
