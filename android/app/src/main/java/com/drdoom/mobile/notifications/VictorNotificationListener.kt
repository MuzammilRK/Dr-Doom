package com.drdoom.mobile.notifications

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Reads posted notifications only while the user has turned on
 * Notification Access for Dr Doom in Android settings.
 */
class VictorNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val extras = sbn.notification.extras
        val title = extras.getCharSequence("android.title")?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence("android.text")?.toString()?.trim().orEmpty()
        if (title.isBlank() && text.isBlank()) return
        NotificationStore.add(
            applicationContext,
            NoticeItem(sbn.packageName, title.take(120), text.take(240), sbn.postTime),
        )
    }
}
