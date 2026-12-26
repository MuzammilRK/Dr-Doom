package com.drdoom.mobile.devices

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.drdoom.mobile.MainActivity
import com.drdoom.mobile.R
import com.drdoom.mobile.automation.AppLauncher
import com.drdoom.mobile.contacts.CallManager
import com.drdoom.mobile.contacts.ContactResolver
import com.drdoom.mobile.files.FileStore
import com.drdoom.mobile.notifications.NotificationStore
import org.json.JSONArray
import org.json.JSONObject

/**
 * Owns the paired Windows connection independently of MainActivity.
 *
 * The same singleton DeviceGatewayClient is used by AppState and this
 * foreground service. That avoids two WebSockets competing for the same
 * paired device identity. The notification provides a clear Stop control.
 */
class DeviceConnectionService : Service() {
    companion object {
        const val ACTION_START = "com.drdoom.mobile.devices.START_CONNECTION"
        const val ACTION_STOP = "com.drdoom.mobile.devices.STOP_CONNECTION"
        private const val CHANNEL_ID = "drdoom_pc_connection"
        private const val NOTIFICATION_ID = 4102

        fun start(context: android.content.Context) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, DeviceConnectionService::class.java).setAction(ACTION_START),
            )
        }

        fun stop(context: android.content.Context) {
            context.startService(
                Intent(context, DeviceConnectionService::class.java).setAction(ACTION_STOP),
            )
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var store: PairingStore
    private lateinit var client: DeviceGatewayClient

    private val reconnect = object : Runnable {
        override fun run() {
            if (!::store.isInitialized || !::client.isInitialized) return
            if (!store.keepPcConnection() || !store.isPaired()) {
                stopSelf()
                return
            }
            if (!client.isConnected() && !client.isConnecting()) client.connect()
            handler.postDelayed(this, 12_000L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = PairingStore(applicationContext)
        client = DeviceGatewayClient.shared(applicationContext, store)
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action ?: ACTION_START) {
            ACTION_STOP -> {
                store.setKeepPcConnection(false)
                handler.removeCallbacks(reconnect)
                client.disconnect()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START -> {
                if (!store.isPaired()) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                store.setKeepPcConnection(true)
                startAsForeground("Keeping your paired Windows PC connection active")
                // Provide a descriptor even if the Activity has not been
                // created yet (for example after Android restores the service).
                val router = com.drdoom.mobile.devices.TaskRouter(applicationContext)
                client.deviceDescriptor = { router.descriptor(store) }
                if (!client.isConnected() && !client.isConnecting()) client.connect()
                handler.removeCallbacks(reconnect)
                handler.postDelayed(reconnect, 12_000L)
            }
        }
        return START_STICKY
    }

    private fun startAsForeground(text: String) {
        val notification = buildNotification(text)
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Dr Doom device connection",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Visible status for the user-enabled Windows companion connection."
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val openPending = PendingIntent.getActivity(
            this, 4201, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this, 4202,
            Intent(this, DeviceConnectionService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Dr Doom · Windows connection")
            .setContentText(text)
            .setContentIntent(openPending)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(0, "Stop connection", stopIntent)
            .build()
    }

    override fun onDestroy() {
        handler.removeCallbacks(reconnect)
        // Do not disconnect the shared client here: the UI may still be open.
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
