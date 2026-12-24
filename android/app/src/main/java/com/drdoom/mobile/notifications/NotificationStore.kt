package com.drdoom.mobile.notifications

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

data class NoticeItem(val packageName: String, val title: String, val text: String, val time: Long)

/**
 * Recent notifications that the user allowed Dr Doom to read through
 * Notification Access. The list stays on this phone and keeps only the
 * newest 30 rows. Nothing is recorded until the user turns access on.
 */
object NotificationStore {
    private fun prefs(context: Context) = context.getSharedPreferences("victor_notifications", Context.MODE_PRIVATE)

    @Synchronized
    fun add(context: Context, item: NoticeItem) {
        val list = list(context).toMutableList()
        list.add(0, item)
        val array = JSONArray()
        list.take(30).forEach {
            array.put(
                JSONObject()
                    .put("pkg", it.packageName)
                    .put("title", it.title)
                    .put("text", it.text)
                    .put("time", it.time),
            )
        }
        prefs(context).edit().putString("items", array.toString()).apply()
    }

    fun list(context: Context): List<NoticeItem> {
        val raw = prefs(context).getString("items", null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { index ->
                val item = array.optJSONObject(index) ?: return@mapNotNull null
                NoticeItem(
                    item.optString("pkg"),
                    item.optString("title"),
                    item.optString("text"),
                    item.optLong("time"),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun clear(context: Context) {
        prefs(context).edit().remove("items").apply()
    }

    fun accessEnabled(context: Context): Boolean {
        val enabled = try {
            Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        } catch (_: Exception) {
            null
        } ?: return false
        return enabled.split(":").any { it.contains(context.packageName) }
    }

    fun canPost(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    fun post(context: Context, title: String, text: String): Boolean {
        if (!canPost(context)) return false
        return try {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return false
            manager.createNotificationChannel(
                NotificationChannel("victor_tasks", "Victor tasks", NotificationManager.IMPORTANCE_DEFAULT),
            )
            val notification = Notification.Builder(context, "victor_tasks")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title.take(80))
                .setContentText(text.take(200))
                .setAutoCancel(true)
                .build()
            manager.notify((System.currentTimeMillis() % 100000).toInt(), notification)
            true
        } catch (_: Exception) {
            false
        }
    }
}
