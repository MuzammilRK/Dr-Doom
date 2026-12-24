package com.drdoom.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import com.drdoom.mobile.ui.DrDoomTheme
import com.drdoom.mobile.ui.VictorApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            DrDoomTheme {
                val state = remember { AppState(applicationContext) }
                LaunchedEffect(Unit) {
                    state.refreshApps()
                    state.refreshPermissions()
                }
                VictorApp(state)
            }
        }
    }
}
