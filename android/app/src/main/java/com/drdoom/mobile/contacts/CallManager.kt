package com.drdoom.mobile.contacts

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.SubscriptionManager
import androidx.core.content.ContextCompat

data class SimInfo(val subscriptionId: Int, val slotIndex: Int, val label: String)

/**
 * Calling with a SIM preference.
 *
 * "system" uses TelecomManager.getDefaultOutgoingPhoneAccount("tel") (the
 * public Android API) instead of assuming SIM 1. "ask" opens the dialler so
 * the user picks a SIM. A direct call needs CALL_PHONE. The result reports
 * only the dial request, not a connected call.
 *
 * SubscriptionManager.getDefaultVoiceSubscriptionId() and getPhoneAccount()
 * are system APIs, not public SDK calls, so this app does not use them.
 */
class CallManager(private val context: Context) {
    private val prefs = context.getSharedPreferences("victor_calls", Context.MODE_PRIVATE)

    fun simPreference(): String = prefs.getString("simPref", "system") ?: "system"
    fun setSimPreference(value: String) {
        prefs.edit().putString("simPref", value).apply()
    }

    fun hasPhoneStatePermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED
    fun hasCallPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED

    fun sims(): List<SimInfo> {
        if (!hasPhoneStatePermission()) return emptyList()
        return try {
            val sm = context.getSystemService(SubscriptionManager::class.java) ?: return emptyList()
            sm.activeSubscriptionInfoList.orEmpty().map {
                SimInfo(it.subscriptionId, it.simSlotIndex, it.displayName?.toString() ?: "SIM ${it.simSlotIndex + 1}")
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** The subscription id of Android's default outgoing phone account, if any. */
    private fun defaultVoiceSubscriptionId(): Int? {
        return try {
            val telecom = context.getSystemService(TelecomManager::class.java) ?: return null
            val handle = telecom.getDefaultOutgoingPhoneAccount("tel") ?: return null
            handle.id?.toIntOrNull()
        } catch (_: Exception) {
            null
        }
    }

    fun placeCall(number: String, contactName: String = ""): Pair<Boolean, String> {
        val clean = number.replace(Regex("[^0-9+]"), "")
        if (clean.length < 3) return false to "That phone number is not valid."
        val label = if (contactName.isNotBlank()) "$contactName ($clean)" else clean
        val pref = simPreference()

        // No call permission, or the user chose "ask every time": use the dialler.
        if (pref == "ask" || !hasCallPermission()) {
            val note = if (!hasCallPermission()) "Call permission is not granted. Opened the dialler instead." else "Opened the dialler to choose a SIM."
            return try {
                context.startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", clean, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true to "$note Number: $clean."
            } catch (err: Exception) {
                false to "Could not open the dialler: ${err.message}"
            }
        }

        val sims = sims()
        val chosen: SimInfo? = when (pref) {
            "sim1" -> sims.firstOrNull { it.slotIndex == 0 } ?: sims.getOrNull(0)
            "sim2" -> sims.firstOrNull { it.slotIndex == 1 } ?: sims.getOrNull(1)
            else -> {
                val defId = defaultVoiceSubscriptionId()
                sims.firstOrNull { defId != null && it.subscriptionId == defId } ?: sims.firstOrNull()
            }
        }
        val via = chosen?.label ?: if (pref == "system") "the system default account" else "the chosen SIM"

        return try {
            val telecom = context.getSystemService(TelecomManager::class.java)
            // The telephony connection service uses the subscription id as the
            // phone account handle id.
            val handle = chosen?.let {
                PhoneAccountHandle(
                    ComponentName("com.android.phone", "com.android.services.telephony.TelephonyConnectionService"),
                    it.subscriptionId.toString(),
                )
            }
            if (telecom != null && handle != null) {
                val extras = Bundle().apply { putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle) }
                telecom.placeCall(Uri.fromParts("tel", clean, null), extras)
            } else {
                val intent = Intent(Intent.ACTION_CALL, Uri.fromParts("tel", clean, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            }
            true to "Calling $label using $via."
        } catch (err: Exception) {
            false to "Android refused the call: ${err.message}"
        }
    }
}
