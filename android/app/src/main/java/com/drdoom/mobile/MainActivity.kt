package com.drdoom.mobile

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.core.content.ContextCompat
import com.drdoom.mobile.ui.DrDoomTheme
import com.drdoom.mobile.ui.VictorApp
import com.drdoom.mobile.voice.VictorWakeService

class MainActivity : ComponentActivity() {
    private lateinit var appState: AppState
    private var receiverRegistered = false

    private val wakeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                VictorWakeService.ACTION_WAKE_DETECTED -> {
                    val keyword = intent.getStringExtra("keyword").orEmpty()
                    if (::appState.isInitialized) appState.onWakeWordDetected(keyword)
                }
                VictorWakeService.ACTION_WAKE_ERROR -> {
                    val message = intent.getStringExtra("message").orEmpty()
                    if (::appState.isInitialized) appState.onWakeWordError(message)
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        appState = AppState(applicationContext)
        registerWakeReceiver()
        setContent {
            DrDoomTheme {
                val state = remember { appState }
                LaunchedEffect(Unit) {
                    state.refreshApps()
                    state.refreshPermissions()
                }
                VictorApp(state)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::appState.isInitialized) appState.refreshBackgroundSettings()
    }

    private fun registerWakeReceiver() {
        if (receiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(VictorWakeService.ACTION_WAKE_DETECTED)
            addAction(VictorWakeService.ACTION_WAKE_ERROR)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(wakeReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(wakeReceiver, filter)
        }
        receiverRegistered = true
    }

    override fun onDestroy() {
        if (receiverRegistered) {
            try { unregisterReceiver(wakeReceiver) } catch (_: Exception) { }
            receiverRegistered = false
        }
        // Do not stop the user-enabled foreground services when the Activity
        // is closed. The notification actions provide explicit Stop controls.
        super.onDestroy()
    }
}
