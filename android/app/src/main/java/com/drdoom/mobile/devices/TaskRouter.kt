package com.drdoom.mobile.devices

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.drdoom.mobile.automation.AppLauncher
import com.drdoom.mobile.contacts.CallManager
import com.drdoom.mobile.contacts.ContactResolver
import com.drdoom.mobile.files.FileStore
import com.drdoom.mobile.notifications.NotificationStore
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

data class PermissionInfo(val id: String, val title: String, val why: String, val release: String)

/**
 * The phone's own capability registry and local task executor.
 *
 * Only the capabilities in `capabilityIds()` are registered with the PC.
 * A task for anything else is refused, even if the PC sent it. Sensitive and
 * high-risk tasks are approved by the user in AppState before they reach
 * `execute()`.
 */
class TaskRouter(private val context: Context) {
    private val launcher = AppLauncher(context)
    val contacts = ContactResolver(context)
    val calls = CallManager(context)
    val files = FileStore(context)

    val runtimePermissions = listOf(
        PermissionInfo(Manifest.permission.RECORD_AUDIO, "Microphone", "Voice input in the Victor screen.", "Release 2"),
        PermissionInfo(Manifest.permission.READ_CONTACTS, "Contacts", "Contact lookup for calls and messages.", "Release 2"),
        PermissionInfo(Manifest.permission.CALL_PHONE, "Phone calls", "Place a call you approved.", "Release 2"),
        PermissionInfo(Manifest.permission.READ_PHONE_STATE, "Phone state", "Read the SIM list and the default calling account.", "Release 2"),
        PermissionInfo(Manifest.permission.POST_NOTIFICATIONS, "Notifications", "Show task results and Victor notifications.", "Release 2"),
        PermissionInfo(Manifest.permission.CAMERA, "Camera", "Camera preview and gesture control.", "Release 3"),
    )

    fun capabilityIds(): List<String> = listOf(
        "device.status",
        "app.open",
        "app.list",
        "contact.find",
        "call.dial",
        "file.search",
        "file.read",
        "notification.list",
        "notification.post",
    )

    /** Risk levels match shared/contracts/capabilities.json. */
    fun riskOf(capability: String): String = when (capability) {
        "contact.find", "file.search", "file.read", "notification.list" -> "sensitive"
        "call.dial" -> "high"
        else -> "routine"
    }

    fun permissionState(): Map<String, Boolean> =
        runtimePermissions.associate { info ->
            val granted = if (info.id == Manifest.permission.POST_NOTIFICATIONS && Build.VERSION.SDK_INT < 33) {
                true
            } else {
                ContextCompat.checkSelfPermission(context, info.id) == android.content.pm.PackageManager.PERMISSION_GRANTED
            }
            shortName(info.id) to granted
        }

    fun shortName(permission: String): String = permission.substringAfterLast('.')

    fun batteryLevel(): Int? {
        return try {
            val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            if (level >= 0 && scale > 0) (level * 100 / scale) else null
        } catch (_: Exception) {
            null
        }
    }

    /** The device block the PC shows in Devices. */
    fun descriptor(store: PairingStore): JSONObject {
        val identity = store.ensureIdentity()
        val permissions = JSONObject()
        permissionState().forEach { (key, value) -> permissions.put(key, value) }
        val caps = JSONArray()
        capabilityIds().forEach { caps.put(it) }
        return JSONObject()
            .put("id", identity.deviceId)
            .put("name", store.deviceName())
            .put("platform", "android")
            .put("osVersion", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            .put("appVersion", "1.1.0")
            .put("capabilities", caps)
            .put("permissions", permissions)
    }

    fun updatePatch(store: PairingStore): JSONObject {
        val descriptor = descriptor(store)
        return JSONObject()
            .put("capabilities", descriptor.getJSONArray("capabilities"))
            .put("permissions", descriptor.getJSONObject("permissions"))
            .put("battery", batteryLevel() ?: JSONObject.NULL)
            .put("name", descriptor.getString("name"))
            .put("appVersion", descriptor.getString("appVersion"))
    }

    /** Executes one task that the user allowed. Returns the task.result fields. */
    fun execute(task: JSONObject): JSONObject {
        val taskId = task.optString("taskId", "")
        val capability = task.optString("capability", "")
        val parameters = task.optJSONObject("parameters") ?: JSONObject()
        val result = JSONObject().put("type", "task.result").put("taskId", taskId)

        if (!capabilityIds().contains(capability)) {
            return result.put("status", "denied").put("detail", "This phone does not support $capability yet.").put("data", JSONObject.NULL)
        }
        val expiresAt = task.optString("expiresAt", "")
        if (expiresAt.isNotBlank()) {
            val expiry = try {
                Instant.parse(expiresAt)
            } catch (_: Exception) {
                null
            }
            if (expiry != null && expiry.isBefore(Instant.now())) {
                return result.put("status", "failed").put("detail", "This task expired before it ran.").put("data", JSONObject.NULL)
            }
        }
        return when (capability) {
            "device.status" -> result
                .put("status", "done")
                .put("detail", "Android phone is online.")
                .put(
                    "data",
                    JSONObject()
                        .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
                        .put("sdk", Build.VERSION.SDK_INT)
                        .put("battery", batteryLevel() ?: JSONObject.NULL),
                )
            "app.list" -> {
                val apps = JSONArray()
                launcher.launcherApps().forEach { apps.put(JSONObject().put("label", it.label).put("package", it.packageName)) }
                result.put("status", "done").put("detail", "${apps.length()} apps found.").put("data", JSONObject().put("apps", apps))
            }
            "app.open" -> {
                val (ok, detail) = launcher.open(parameters.optString("app", ""))
                result.put("status", if (ok) "done" else "failed").put("detail", detail).put("data", JSONObject.NULL)
            }
            "contact.find" -> findContact(parameters.optString("name", ""), result)
            "call.dial" -> dialContact(parameters.optString("contact", ""), result)
            "file.search" -> {
                val query = parameters.optString("query", "").trim()
                val hits = files.search(query)
                if (hits.isEmpty()) {
                    result
                        .put("status", "done")
                        .put("detail", "No files in the approved folders match $query.")
                        .put("data", JSONObject().put("files", JSONArray()))
                } else {
                    val names = JSONArray()
                    hits.take(8).forEach { names.put(JSONObject().put("name", it.name).put("mime", it.mime).put("size", it.size)) }
                    result
                        .put("status", "done")
                        .put("detail", "${hits.size} files match $query on the phone: ${hits.take(8).joinToString(", ") { it.name }}.")
                        .put("data", JSONObject().put("files", names))
                }
            }
            "file.read" -> {
                val (ok, text) = files.readText(parameters.optString("name", ""))
                result.put("status", if (ok) "done" else "failed").put("detail", text.take(900)).put("data", JSONObject.NULL)
            }
            "notification.list" -> {
                if (!NotificationStore.accessEnabled(context)) {
                    result
                        .put("status", "failed")
                        .put("detail", "Notification access is not enabled. Turn it on in Settings.")
                        .put("data", JSONObject.NULL)
                } else {
                    val rows = NotificationStore.list(context)
                    if (rows.isEmpty()) {
                        result.put("status", "done").put("detail", "No recent notifications.").put("data", JSONObject().put("notifications", JSONArray()))
                    } else {
                        val data = JSONArray()
                        rows.take(10).forEach { data.put(JSONObject().put("app", it.packageName).put("title", it.title).put("text", it.text)) }
                        val summary = rows.take(5).joinToString("; ") { "${it.title.ifBlank { it.packageName }}: ${it.text.take(80)}" }
                        result.put("status", "done").put("detail", "${rows.size} recent notifications: $summary").put("data", JSONObject().put("notifications", data))
                    }
                }
            }
            "notification.post" -> {
                val title = parameters.optString("title", "Victor")
                val text = parameters.optString("text", "")
                val posted = NotificationStore.post(context, title, text)
                result
                    .put("status", if (posted) "done" else "failed")
                    .put("detail", if (posted) "Notification shown." else "Notification permission is not granted, or Android blocked it.")
                    .put("data", JSONObject.NULL)
            }
            else -> result.put("status", "denied").put("detail", "Unknown capability.").put("data", JSONObject.NULL)
        }
    }

    private fun findContact(name: String, result: JSONObject): JSONObject {
        if (!contacts.hasPermission()) {
            return result.put("status", "failed").put("detail", "Contacts permission is not granted. Open Settings to grant it.").put("data", JSONObject.NULL)
        }
        val matches = contacts.search(name)
        return when {
            matches.isEmpty() -> result.put("status", "failed").put("detail", "I did not find $name in the contacts on this phone.").put("data", JSONObject.NULL)
            matches.size > 1 -> result
                .put("status", "failed")
                .put("detail", "More than one contact matches $name: ${matches.take(4).joinToString(", ") { it.name }}. Say the full name.")
                .put("data", JSONObject.NULL)
            else -> result
                .put("status", "done")
                .put("detail", "Found ${matches[0].name}: ${matches[0].numbers.joinToString(", ")}.")
                .put("data", JSONObject().put("name", matches[0].name).put("numbers", JSONArray(matches[0].numbers)))
        }
    }

    private fun dialContact(contact: String, result: JSONObject): JSONObject {
        val direct = Regex("^[+0-9 ]{3,}$").matches(contact.trim())
        if (direct) {
            val (ok, detail) = calls.placeCall(contact.trim())
            return result.put("status", if (ok) "done" else "failed").put("detail", detail).put("data", JSONObject.NULL)
        }
        if (!contacts.hasPermission()) {
            return result.put("status", "failed").put("detail", "Contacts permission is not granted. Open Settings to grant it.").put("data", JSONObject.NULL)
        }
        val matches = contacts.search(contact)
        return when {
            matches.isEmpty() -> result.put("status", "failed").put("detail", "I did not find $contact in the contacts on this phone.").put("data", JSONObject.NULL)
            matches.size > 1 -> result
                .put("status", "failed")
                .put("detail", "More than one contact matches $contact: ${matches.take(4).joinToString(", ") { it.name }}. Say the full name.")
                .put("data", JSONObject.NULL)
            matches[0].numbers.isEmpty() -> result.put("status", "failed").put("detail", "${matches[0].name} has no saved number.").put("data", JSONObject.NULL)
            else -> {
                val (ok, detail) = calls.placeCall(matches[0].numbers[0], matches[0].name)
                result.put("status", if (ok) "done" else "failed").put("detail", detail).put("data", JSONObject.NULL)
            }
        }
    }

    /** Executes a local phone command without the PC. */
    fun executeLocalOpen(app: String, onTask: (taskId: String, title: String, status: String, detail: String) -> Unit): Pair<Boolean, String> {
        val taskId = "local-${DeviceProtocol.randomHex(4)}"
        val (ok, detail) = launcher.open(app)
        onTask(taskId, "Open $app on phone", if (ok) "done" else "failed", detail)
        return ok to detail
    }
}
