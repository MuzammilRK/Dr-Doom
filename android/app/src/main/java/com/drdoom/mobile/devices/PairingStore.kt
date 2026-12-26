package com.drdoom.mobile.devices

import android.content.Context
import android.os.Build

data class DeviceIdentity(val deviceId: String, val privateKeyB64: String, val publicKeyB64: String)

/**
 * Local device identity and the pinned PC public key.
 *
 * The private key stays in this app's private storage. It is never sent to
 * another device and never leaves the phone.
 */
class PairingStore(context: Context) {
    private val prefs = context.getSharedPreferences("victor_device", Context.MODE_PRIVATE)

    fun ensureIdentity(): DeviceIdentity {
        var id = prefs.getString("deviceId", null)
        if (id.isNullOrBlank()) {
            id = "android-${DeviceProtocol.randomHex(6)}"
            prefs.edit().putString("deviceId", id).apply()
        }
        var priv = prefs.getString("privateKey", null)
        var pub = prefs.getString("publicKey", null)
        if (priv == null || pub == null) {
            val pair = DeviceProtocol.newKeyPair()
            priv = DeviceProtocol.privateB64(pair.private)
            pub = DeviceProtocol.publicB64(pair.public)
            prefs.edit().putString("privateKey", priv).putString("publicKey", pub).apply()
        }
        return DeviceIdentity(id, priv, pub)
    }

    fun deviceName(): String {
        val saved = prefs.getString("deviceName", null)
        if (!saved.isNullOrBlank()) return saved
        val built = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        return built.ifEmpty { "Android Phone" }
    }

    fun host(): String? = prefs.getString("host", null)
    fun port(): Int = prefs.getInt("port", 47822)
    fun serverKey(): String? = prefs.getString("serverKey", null)
    fun serverDeviceId(): String? = prefs.getString("serverDeviceId", null)
    fun serverName(): String? = prefs.getString("serverName", null)
    fun isPaired(): Boolean = !serverKey().isNullOrBlank() && !host().isNullOrBlank()

    fun alwaysListenEnabled(): Boolean = prefs.getBoolean("alwaysListenEnabled", false)
    fun setAlwaysListenEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("alwaysListenEnabled", enabled).apply()
    }

    // Once a phone is paired, keep the encrypted PC link alive by default.
    // The user can turn this off in Devices or Settings.
    fun keepPcConnection(): Boolean = prefs.getBoolean("keepPcConnection", true)
    fun setKeepPcConnection(enabled: Boolean) {
        prefs.edit().putBoolean("keepPcConnection", enabled).apply()
    }

    fun savePairing(host: String, port: Int, serverKey: String, serverDeviceId: String, serverName: String) {
        prefs.edit()
            .putString("host", host)
            .putInt("port", port)
            .putString("serverKey", serverKey)
            .putString("serverDeviceId", serverDeviceId)
            .putString("serverName", serverName)
            .apply()
    }

    fun forgetServer() {
        prefs.edit()
            .remove("host")
            .remove("port")
            .remove("serverKey")
            .remove("serverDeviceId")
            .remove("serverName")
            .apply()
    }
}
