package io.github.teamper.jhs.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.github.teamper.jhs.model.bool
import io.github.teamper.jhs.model.number
import io.github.teamper.jhs.model.string
import io.github.teamper.jhs.model.stringValue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class JhsDeviceStore(context: Context) {
  private val credentialStore = context.applicationContext.getSharedPreferences("jhs-credentials", Context.MODE_PRIVATE)

  fun get(name: String): String? = credentialStore.getString(name, null)?.let { decrypt(name, it) }

  fun set(name: String, json: String?) {
    require(name.isNotBlank() && name.length <= 512) { "设置键无效。" }
    val editor = credentialStore.edit()
    if (json == null) editor.remove(name)
    else editor.putString(name, encrypt(name, json))
    check(editor.commit()) { "设置保存失败。" }
  }

  fun keys(): Set<String> = credentialStore.all.keys

  fun readCompatible(name: String): String? {
    val record = get(name)?.let(Json::parseToJsonElement) ?: return null
    if (record is JsonObject) {
      require(record.number("schema") == 2L && record.string("id") != null) { "旧凭证版本无效。" }
      if (record.bool("deleted")) return ""
      val secret = record.string("secret") ?: error("旧凭证缺少密钥。")
      val ciphertext = record.string("ciphertext") ?: error("旧凭证缺少密文。")
      return PortableCrypto.decrypt(ciphertext, secret)
    }
    val value = record.stringValue() ?: error("旧凭证格式无效。")
    if (!value.startsWith("AES:")) return value
    val secret = get("jhs_credential_install_secret")?.let(Json::parseToJsonElement).stringValue()
    return if (secret == null) PortableCrypto.decrypt(value.drop(4)) else try {
      PortableCrypto.decrypt(value.drop(4), secret)
    } catch (_: javax.crypto.AEADBadTagException) {
      PortableCrypto.decrypt(value.drop(4))
    }
  }

  // Use the existing package-local wrapping key and encoded values from V28.
  private fun key(create: Boolean): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey("jhs-values", null) as? SecretKey)?.let { return it }
    check(create) { "连接密钥不可用。" }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(KeyGenParameterSpec.Builder("jhs-values", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
    }.generateKey()
  }

  @Synchronized
  private fun encrypt(name: String, value: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key(true))
    cipher.updateAAD(name.encodeToByteArray())
    return listOf(cipher.iv, cipher.doFinal(value.encodeToByteArray())).joinToString(":") { Base64.encodeToString(it, Base64.NO_WRAP) }
  }

  private fun decrypt(name: String, value: String): String {
    val parts = value.split(':', limit = 2)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(parts[0], Base64.DEFAULT)))
    cipher.updateAAD(name.encodeToByteArray())
    return cipher.doFinal(Base64.decode(parts[1], Base64.DEFAULT)).decodeToString()
  }
}
