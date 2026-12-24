package com.drdoom.mobile.devices

import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Cryptography for the Victor device protocol.
 *
 * These functions match electron/devices/protocol.cjs byte for byte:
 * ECDH P-256 for the session key, HKDF-SHA256 for key derivation,
 * HMAC-SHA256 for pairing proofs, ECDSA for reconnect and AES-256-GCM for
 * every message after the handshake.
 */
object DeviceProtocol {
    const val PROTOCOL_VERSION = 1
    private const val CURVE = "secp256r1"
    private val random = SecureRandom()

    fun b64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    fun unb64(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)
    fun randomBytes(n: Int): ByteArray {
        val out = ByteArray(n)
        random.nextBytes(out)
        return out
    }
    fun randomHex(n: Int): String = randomBytes(n).joinToString("") { "%02x".format(it) }

    fun sha256Hex(text: String): String = sha256HexBytes(text.toByteArray(Charsets.UTF_8))

    fun sha256HexBytes(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun hmacRaw(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    fun hmacB64(key: ByteArray, text: String): String = b64(hmacRaw(key, text.toByteArray(Charsets.UTF_8)))

    fun hkdf(shared: ByteArray, salt: ByteArray, info: ByteArray, length: Int = 32): ByteArray {
        val realSalt = if (salt.isEmpty()) ByteArray(32) else salt
        val prk = hmacRaw(realSalt, shared)
        var out = ByteArray(0)
        var block = ByteArray(0)
        var counter = 1
        while (out.size < length) {
            block = hmacRaw(prk, block + info + byteArrayOf(counter.toByte()))
            out += block
            counter += 1
        }
        return out.copyOf(length)
    }

    fun sessionKey(shared: ByteArray, clientNonce: String, serverNonce: String): ByteArray =
        hkdf(shared, "$clientNonce.$serverNonce".toByteArray(Charsets.UTF_8), "drdoom-session-v1".toByteArray(Charsets.UTF_8))

    fun pskKey(code: String): ByteArray =
        hkdf(code.trim().uppercase().toByteArray(Charsets.UTF_8), "drdoom-pairing-v1".toByteArray(Charsets.UTF_8), "psk".toByteArray(Charsets.UTF_8))

    fun newKeyPair(): KeyPair {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec(CURVE))
        return gen.generateKeyPair()
    }

    fun publicB64(key: PublicKey): String = b64(key.encoded)
    fun privateB64(key: PrivateKey): String = b64(key.encoded)

    fun loadPublic(text: String): PublicKey =
        KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(unb64(text)))

    fun loadPrivate(text: String): PrivateKey =
        KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(unb64(text)))

    fun ecdh(privateKey: PrivateKey, peerPublicB64: String): ByteArray {
        val agreement = KeyAgreement.getInstance("ECDH")
        agreement.init(privateKey)
        agreement.doPhase(loadPublic(peerPublicB64), true)
        return agreement.generateSecret()
    }

    fun sign(privateKey: PrivateKey, text: String): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey)
        signer.update(text.toByteArray(Charsets.UTF_8))
        return b64(signer.sign())
    }

    fun verify(publicKey: PublicKey, text: String, signatureB64: String): Boolean {
        return try {
            val signer = Signature.getInstance("SHA256withECDSA")
            signer.initVerify(publicKey)
            signer.update(text.toByteArray(Charsets.UTF_8))
            signer.verify(unb64(signatureB64))
        } catch (_: Exception) {
            false
        }
    }

    /** Returns (nonceB64, ciphertextWithTagB64). */
    fun seal(key: ByteArray, plainText: String, aad: String): Pair<String, String> {
        val iv = randomBytes(12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val body = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        return b64(iv) to b64(body)
    }

    fun open(key: ByteArray, nonceB64: String, dataB64: String, aad: String): String {
        val iv = unb64(nonceB64)
        val body = unb64(dataB64)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return String(cipher.doFinal(body), Charsets.UTF_8)
    }

    // Handshake text. The Windows gateway signs and checks the same strings.
    fun pairRequestTranscript(deviceId: String, deviceKey: String, ephemeralKey: String, nonce: String): String =
        "drdoom-pair-v1|$deviceId|$deviceKey|$ephemeralKey|$nonce"

    fun pairAcceptTranscript(deviceId: String, serverKey: String, serverEphemeral: String, serverNonce: String, sessionHash: String): String =
        "drdoom-pair-accept-v1|$deviceId|$serverKey|$serverEphemeral|$serverNonce|$sessionHash"

    fun authTranscript(deviceId: String, ephemeralKey: String, nonce: String): String =
        "drdoom-auth-v1|$deviceId|$ephemeralKey|$nonce"

    fun authOkTranscript(deviceId: String, serverEphemeral: String, serverNonce: String): String =
        "drdoom-auth-ok-v1|$deviceId|$serverEphemeral|$serverNonce"
}
