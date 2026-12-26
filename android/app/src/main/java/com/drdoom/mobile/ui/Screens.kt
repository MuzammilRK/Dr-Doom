package com.drdoom.mobile.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import com.google.zxing.BinaryBitmap
import com.google.zxing.MultiFormatReader
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.drdoom.mobile.AppState
import com.drdoom.mobile.devices.DeviceGatewayClient
import com.drdoom.mobile.devices.PermissionInfo
import com.drdoom.mobile.voice.VoiceController
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private enum class Tab(val label: String, val icon: ImageVector) {
    HOME("Home", Icons.Filled.Home),
    VICTOR("Victor", Icons.Filled.Person),
    TASKS("Tasks", Icons.Filled.List),
    APPS("Apps", Icons.Filled.Menu),
    DEVICES("Devices", Icons.Filled.Phone),
    FILES("Files", Icons.Filled.Search),
    MEMORY("Memory", Icons.Filled.Info),
    NOTIFICATIONS("Notifications", Icons.Filled.Notifications),
    SETTINGS("Settings", Icons.Filled.Settings),
}

private val NAV_TABS = listOf(Tab.HOME, Tab.VICTOR, Tab.TASKS, Tab.APPS, Tab.DEVICES)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VictorApp(state: AppState) {
    var tab by remember { mutableStateOf(Tab.HOME) }
    val context = LocalContext.current

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { state.refreshPermissions() }
    val appSettingsLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { state.refreshPermissions() }
    val folderPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocumentTree(),
    ) { uri -> if (uri != null) state.addFolder(uri) }
    val voicePermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted -> if (granted) state.startVoice() }

    val wakePermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { results ->
        val microphoneGranted = ContextCompat.checkSelfPermission(
            context, Manifest.permission.RECORD_AUDIO,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (microphoneGranted) {
            state.setAlwaysListening(true)
        } else {
            state.onWakeWordError("Microphone permission is required for Always listen.")
        }
        state.refreshPermissions()
    }

    val requestAlwaysListen: (Boolean) -> Unit = { enabled ->
        if (!enabled) {
            state.setAlwaysListening(false)
        } else {
            val required = buildList {
                add(Manifest.permission.RECORD_AUDIO)
                if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
            }
            val missing = required.filter {
                ContextCompat.checkSelfPermission(context, it) != android.content.pm.PackageManager.PERMISSION_GRANTED
            }
            if (missing.isEmpty()) state.setAlwaysListening(true) else wakePermission.launch(missing.toTypedArray())
        }
    }

    // Approval for sensitive and high-risk actions on this phone.
    state.pendingApproval?.let { pending ->
        AlertDialog(
            onDismissRequest = { state.approvePending(false) },
            title = { Text(pending.title) },
            text = { Text(pending.question) },
            confirmButton = {
                Button(
                    onClick = { state.approvePending(true) },
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text("Allow") }
            },
            dismissButton = { TextButton(onClick = { state.approvePending(false) }) { Text("Deny") } },
        )
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.White),
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Surface(color = DoomOrange, shape = RoundedCornerShape(8.dp), modifier = Modifier.width(16.dp).height(16.dp)) {}
                        Spacer(Modifier.width(10.dp))
                        Text("DR DOOM", fontWeight = FontWeight.ExtraBold, letterSpacing = 3.sp, fontSize = 15.sp, color = DoomInk)
                    }
                },
                actions = {
                    IconButton(onClick = { tab = Tab.SETTINGS }) {
                        Icon(Icons.Filled.Settings, contentDescription = "Settings", tint = DoomInk)
                    }
                },
            )
        },
        bottomBar = {
            NavigationBar(containerColor = Color.White) {
                NAV_TABS.forEach { entry ->
                    NavigationBarItem(
                        selected = tab == entry,
                        onClick = { tab = entry },
                        icon = { Icon(entry.icon, contentDescription = entry.label) },
                        label = { Text(entry.label, fontSize = 11.sp) },
                        colors = androidx.compose.material3.NavigationBarItemDefaults.colors(
                            selectedIconColor = DoomOrangeDeep,
                            selectedTextColor = DoomOrangeDeep,
                            indicatorColor = DoomOrangeSoft,
                        ),
                    )
                }
            }
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { tab = Tab.VICTOR },
                containerColor = DoomOrange,
                contentColor = Color.White,
            ) {
                Icon(Icons.Filled.PlayArrow, contentDescription = "Open Victor")
            }
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when (tab) {
                Tab.HOME -> HomeScreen(state, onOpenTab = { tab = it })
                Tab.VICTOR -> VictorScreen(
                    state,
                    onSpeak = {
                        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
                        if (state.voiceState == VoiceController.VoiceState.LISTENING) state.stopVoice()
                        else if (granted) state.startVoice()
                        else voicePermission.launch(Manifest.permission.RECORD_AUDIO)
                    },
                    onAlwaysListenChange = requestAlwaysListen,
                )
                Tab.TASKS -> TasksScreen(state)
                Tab.APPS -> AppsScreen(state)
                Tab.DEVICES -> DevicesScreen(state)
                Tab.FILES -> FilesScreen(state, onPickFolder = { folderPicker.launch(null) })
                Tab.MEMORY -> MemoryScreen(state, onSync = { state.requestSync() })
                Tab.NOTIFICATIONS -> NotificationsScreen(
                    state,
                    onOpenNotificationSettings = {
                        context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                    },
                )
                Tab.SETTINGS -> SettingsScreen(
                    state,
                    onGrant = { info -> permissionLauncher.launch(info.id) },
                    onOpenAppSettings = {
                        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
                        appSettingsLauncher.launch(intent)
                    },
                    onOpenNotificationSettings = {
                        context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                    },
                    onAlwaysListenChange = requestAlwaysListen,
                )
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(text, fontWeight = FontWeight.Bold, fontSize = 13.sp, color = DoomMuted, modifier = Modifier.padding(top = 6.dp, bottom = 2.dp))
}

@Composable
private fun DrCard(modifier: Modifier = Modifier, background: Color = Color.White, content: @Composable () -> Unit) {
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = background),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
        shape = RoundedCornerShape(16.dp),
    ) {
        Column(Modifier.padding(14.dp)) { content() }
    }
}

@Composable
private fun StatusPill(text: String, color: Color) {
    Surface(color = color.copy(alpha = 0.14f), shape = RoundedCornerShape(20.dp)) {
        Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp))
    }
}

private fun statusColor(status: String): Color = when (status.lowercase()) {
    "done", "connected", "online" -> DoomGreen
    "failed", "denied", "error", "timeout" -> DoomRed
    "sent", "connecting", "waiting-approval" -> DoomPurple
    else -> DoomMuted
}

@Composable
private fun HomeScreen(state: AppState, onOpenTab: (Tab) -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        DrCard(background = DoomOrangeSoft) {
            Text("VICTOR · ANDROID COMPANION", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = DoomOrangeDeep, letterSpacing = 1.4.sp)
            Spacer(Modifier.height(6.dp))
            val callMe = state.sharedMemory.callMe
            Text(
                if (callMe.isNotBlank()) "Victor is ready, $callMe." else "Victor is ready on your phone.",
                fontSize = 22.sp,
                fontWeight = FontWeight.ExtraBold,
                color = DoomInk,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                when {
                    state.connection == DeviceGatewayClient.State.CONNECTED -> "Connected to ${state.serverName.ifBlank { "your PC" }}."
                    state.paired -> "PC ${state.serverName.ifBlank { "not connected" }}: ${state.statusLine}"
                    else -> "No PC is paired yet. Select Devices to connect one."
                },
                color = DoomMuted,
                fontSize = 13.sp,
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
                onClick = { onOpenTab(Tab.VICTOR) },
                modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
            ) { Text("Talk to Victor") }
            OutlinedButton(onClick = { onOpenTab(Tab.DEVICES) }, modifier = Modifier.weight(1f)) { Text("Devices") }
        }

        SectionTitle("On this phone")
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SmallAction("Applications", "${state.apps.size} apps", Modifier.weight(1f)) { onOpenTab(Tab.APPS) }
            SmallAction("Tasks", "${state.tasks.size} in history", Modifier.weight(1f)) { onOpenTab(Tab.TASKS) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SmallAction("Files", "${state.approvedFolders.size} approved folders", Modifier.weight(1f)) { onOpenTab(Tab.FILES) }
            SmallAction("Notifications", if (state.noticeAccess) "${state.notices.size} recent" else "access off", Modifier.weight(1f)) { onOpenTab(Tab.NOTIFICATIONS) }
        }
        SmallAction("Memory", if (state.sharedMemory.facts.isEmpty()) "sync your PC memory" else "${state.sharedMemory.facts.size} shared facts", Modifier.fillMaxWidth()) { onOpenTab(Tab.MEMORY) }

        SectionTitle("Device")
        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(state.store.deviceName(), fontWeight = FontWeight.Bold)
                    Text("This phone · ${state.router.capabilityIds().size} capabilities reported", fontSize = 12.sp, color = DoomMuted)
                    Text("Voice replies: ${if (state.voiceReplies) "on" else "off"} · SIM: ${simLabel(state.simPref)}", fontSize = 12.sp, color = DoomMuted)
                }
                StatusPill(if (state.paired) "Paired" else "Not paired", if (state.paired) DoomGreen else DoomMuted)
            }
        }

        Text("Dr Doom 1.1.0 · Release 2 · one Victor, two devices", fontSize = 11.sp, color = DoomMuted, modifier = Modifier.padding(top = 4.dp))
    }
}

private fun simLabel(pref: String): String = when (pref) {
    "sim1" -> "SIM 1"
    "sim2" -> "SIM 2"
    "ask" -> "ask every time"
    else -> "system default"
}

@Composable
private fun SmallAction(title: String, sub: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Card(
        modifier = modifier.clickable { onClick() },
        colors = CardDefaults.cardColors(containerColor = Color.White),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
        shape = RoundedCornerShape(16.dp),
    ) {
        Column(Modifier.padding(14.dp)) {
            Text(title, fontWeight = FontWeight.Bold)
            Text(sub, fontSize = 12.sp, color = DoomMuted)
        }
    }
}

@Composable
private fun VictorScreen(
    state: AppState,
    onSpeak: () -> Unit,
    onAlwaysListenChange: (Boolean) -> Unit,
) {
    var draft by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().padding(12.dp)) {
        if (state.chat.isEmpty()) {
            DrCard(background = DoomOrangeSoft) {
                Text("Hi boss, I'm listening.", fontWeight = FontWeight.Bold, color = DoomOrangeDeep)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Try “open WhatsApp”, “call Rahul”, “find file report”, “read notifications” or “open Chrome on my PC”. Tap Speak to talk and show a command, or type it below.",
                    fontSize = 13.sp,
                    color = DoomInk,
                )
            }
            Spacer(Modifier.height(8.dp))
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(vertical = 6.dp)) {
            items(state.chat) { line ->
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = if (line.fromUser) Arrangement.End else Arrangement.Start,
                ) {
                    Surface(
                        color = if (line.fromUser) DoomOrange else Color.White,
                        contentColor = if (line.fromUser) Color.White else DoomInk,
                        shape = RoundedCornerShape(14.dp),
                        shadowElevation = if (line.fromUser) 0.dp else 1.dp,
                    ) {
                        Text(line.text, Modifier.padding(horizontal = 12.dp, vertical = 8.dp), fontSize = 14.sp)
                    }
                }
            }
        }
        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Always listen for Victor", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.alwaysListening) "Local wake-word detection is active. Say “Victor” to start a command." else "Off. Turn this on to wake Victor without pressing Speak.",
                        fontSize = 12.sp,
                        color = DoomMuted,
                    )
                }
                Switch(
                    checked = state.alwaysListening,
                    onCheckedChange = onAlwaysListenChange,
                )
            }
            if (state.alwaysListening) {
                Text("A persistent Android notification is shown while the microphone service is active. Use its Stop action to disable it.", fontSize = 11.sp, color = DoomPurple)
            }
        }
        if (state.voiceMessage.isNotBlank()) {
            Text(state.voiceMessage, fontSize = 12.sp, color = DoomOrangeDeep, modifier = Modifier.padding(vertical = 2.dp))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text("Ask Victor…") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            IconButton(
                onClick = {
                    if (draft.isNotBlank()) {
                        state.sendChat(draft)
                        draft = ""
                    }
                },
            ) {
                Icon(Icons.Filled.Send, contentDescription = "Send", tint = DoomOrange)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.voiceState == VoiceController.VoiceState.LISTENING) {
                Button(
                    onClick = onSpeak,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomPurple, contentColor = Color.White),
                ) { Text("Stop listening") }
            } else {
                Button(
                    onClick = onSpeak,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text("Speak") }
            }
            Text(
                when (state.voiceState) {
                    VoiceController.VoiceState.LISTENING -> "Listening… speak now."
                    VoiceController.VoiceState.UNAVAILABLE -> "Speech input is not available on this phone."
                    else -> "Tap Speak, then give your command."
                },
                fontSize = 12.sp,
                color = DoomMuted,
            )
        }
    }
}

@Composable
private fun TasksScreen(state: AppState) {
    val formatter = remember { DateTimeFormatter.ofPattern("dd MMM HH:mm").withZone(ZoneId.systemDefault()) }
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Text("Shared task history", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Tasks sent to your PC and tasks received from it. Status is the real result.", fontSize = 12.sp, color = DoomMuted)
        Spacer(Modifier.height(10.dp))
        if (state.tasks.isEmpty()) {
            DrCard {
                Text("No tasks yet.", fontWeight = FontWeight.Bold)
                Text("Say “open WhatsApp” on the phone, or send a task from Windows to see it here.", fontSize = 13.sp, color = DoomMuted)
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(state.tasks) { task ->
                    DrCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(task.title, fontWeight = FontWeight.Bold)
                                Text("${task.direction} · ${formatTime(task.time, formatter)}", fontSize = 12.sp, color = DoomMuted)
                                if (task.detail.isNotBlank()) Text(task.detail, fontSize = 12.sp, color = DoomInk, modifier = Modifier.padding(top = 2.dp))
                            }
                            StatusPill(task.status, statusColor(task.status))
                        }
                    }
                }
            }
        }
    }
}

private fun formatTime(iso: String, formatter: DateTimeFormatter): String = try {
    formatter.format(Instant.parse(iso))
} catch (_: Exception) {
    iso.take(16).replace("T", " ")
}

@Composable
private fun AppsScreen(state: AppState) {
    var query by remember { mutableStateOf("") }
    val context = LocalContext.current
    val shown = state.apps.filter {
        query.isBlank() || it.label.lowercase().contains(query.lowercase()) || it.packageName.lowercase().contains(query.lowercase())
    }
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Applications", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
                Text("${state.apps.size} apps this phone shows to Dr Doom", fontSize = 12.sp, color = DoomMuted)
            }
            IconButton(onClick = { state.refreshApps() }) {
                Icon(Icons.Filled.Refresh, contentDescription = "Refresh app list")
            }
        }
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search apps…") },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
        )
        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(shown) { app ->
                DrCard(modifier = Modifier.clickable { state.openApp(app) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(app.label, fontWeight = FontWeight.Bold)
                            Text(app.packageName, fontSize = 11.sp, color = DoomMuted)
                        }
                        StatusPill("Open", DoomOrangeDeep)
                    }
                }
            }
        }
    }
}

@Composable
private fun FilesScreen(state: AppState, onPickFolder: () -> Unit) {
    var query by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Files", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Victor reads only folders you approve with Android's folder picker. Other storage stays private.", fontSize = 12.sp, color = DoomMuted)

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Approved folders", fontWeight = FontWeight.Bold)
                    Text("${state.approvedFolders.size} selected", fontSize = 12.sp, color = DoomMuted)
                }
                Button(
                    onClick = onPickFolder,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text("Add folder") }
            }
            state.approvedFolders.forEach { (uri, name) ->
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(name.ifBlank { "Folder" }, modifier = Modifier.weight(1f), fontSize = 13.sp)
                    TextButton(onClick = { state.removeFolder(uri) }) { Text("Remove") }
                }
            }
            if (state.approvedFolders.isEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text("No approved folders yet.", fontSize = 12.sp, color = DoomMuted)
            }
        }

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("File name…") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            Button(onClick = { state.searchFiles(query) }) { Text("Search") }
        }

        if (state.fileMessage.isNotBlank()) {
            DrCard(background = DoomOrangeSoft) {
                Text(state.fileMessage, fontSize = 13.sp, color = DoomInk)
            }
        }

        state.fileHits.forEach { hit ->
            DrCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(hit.name, fontWeight = FontWeight.Bold)
                        Text(
                            "${hit.mime.ifBlank { "file" }} · ${if (hit.size > 0) "${hit.size / 1024} KB" else "size unknown"}",
                            fontSize = 11.sp,
                            color = DoomMuted,
                        )
                    }
                    TextButton(onClick = { state.readHit(hit) }) { Text("Read") }
                    TextButton(onClick = { state.openHit(hit) }) { Text("Open") }
                }
            }
        }
        Text("Only approved folders can be searched. Text files can be read; other types open in their own app.", fontSize = 11.sp, color = DoomMuted)
    }
}

@Composable
private fun MemoryScreen(state: AppState, onSync: () -> Unit) {
    val memory = state.sharedMemory
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Memory", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Shared from your PC. Only safe preferences and approved facts arrive here.", fontSize = 12.sp, color = DoomMuted)

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Shared profile", fontWeight = FontWeight.Bold)
                    Text("Preferred name: ${memory.callMe.ifBlank { "not set" }}", fontSize = 13.sp)
                    Text("Response style: ${memory.responseStyle.ifBlank { "not set" }}", fontSize = 13.sp)
                    Text("Language: ${memory.language.ifBlank { "not set" }}", fontSize = 13.sp)
                    Text(
                        if (memory.syncedAt.isBlank()) "Not synced yet." else "Last synced: ${memory.syncedAt.take(19).replace("T", " ")}",
                        fontSize = 11.sp,
                        color = DoomMuted,
                    )
                }
                IconButton(onClick = onSync) {
                    Icon(Icons.Filled.Refresh, contentDescription = "Sync from PC")
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = onSync,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text("Ask PC to sync") }
                OutlinedButton(onClick = { state.clearMemory() }) { Text("Clear local copy") }
            }
        }

        DrCard {
            Text("Approved facts (${memory.facts.size})", fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            if (memory.facts.isEmpty()) {
                Text("No shared facts yet. Approve facts on your PC and connect to sync.", fontSize = 12.sp, color = DoomMuted)
            } else {
                memory.facts.forEach { fact ->
                    Text("• $fact", fontSize = 13.sp, color = DoomInk, modifier = Modifier.padding(vertical = 2.dp))
                }
            }
        }

        Text(
            "Device permissions, keys, contacts, audio and files stay on this phone. They are never sent to the PC by this screen.",
            fontSize = 11.sp,
            color = DoomMuted,
        )
    }
}

@Composable
private fun NotificationsScreen(state: AppState, onOpenNotificationSettings: () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Notifications", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Dr Doom reads notifications only after you turn on Notification Access in Android settings.", fontSize = 12.sp, color = DoomMuted)

        DrCard(background = if (state.noticeAccess) Color.White else DoomOrangeSoft) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Notification access", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.noticeAccess) "On. The newest 30 notifications stay on this phone." else "Off. Dr Doom cannot read notifications.",
                        fontSize = 12.sp,
                        color = DoomMuted,
                    )
                }
                StatusPill(if (state.noticeAccess) "On" else "Off", if (state.noticeAccess) DoomGreen else DoomPurple)
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = onOpenNotificationSettings,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text(if (state.noticeAccess) "Change access" else "Enable access") }
                OutlinedButton(onClick = { state.refreshNotices() }) { Text("Refresh") }
                if (state.notices.isNotEmpty()) {
                    TextButton(onClick = { state.clearNotices() }) { Text("Clear") }
                }
            }
        }

        DrCard {
            Text("Recent notifications (${state.notices.size})", fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            if (state.notices.isEmpty()) {
                Text(
                    if (state.noticeAccess) "No notifications recorded yet." else "Turn on Notification Access to see notifications here.",
                    fontSize = 12.sp,
                    color = DoomMuted,
                )
            } else {
                state.notices.forEach { item ->
                    Column(Modifier.padding(vertical = 4.dp)) {
                        Text(item.title.ifBlank { item.packageName }, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        if (item.text.isNotBlank()) Text(item.text, fontSize = 12.sp, color = DoomInk)
                        Text(item.packageName, fontSize = 10.sp, color = DoomMuted)
                    }
                }
            }
        }
        Text("The list is local. Only a task you approve can share its content with your PC.", fontSize = 11.sp, color = DoomMuted)
    }
}

@Composable
private fun DevicesScreen(state: AppState) {
    var host by remember { mutableStateOf(state.serverHost) }
    var port by remember { mutableStateOf(state.store.port().toString()) }
    var code by remember { mutableStateOf("") }
    var pcAction by remember { mutableStateOf("app.open") }
    var pcValue by remember { mutableStateOf("") }
    var scanMessage by remember { mutableStateOf("") }
    val cameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { bitmap ->
        if (bitmap == null) {
            scanMessage = "No photo captured."
            return@rememberLauncherForActivityResult
        }
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        try {
            val source = RGBLuminanceSource(bitmap.width, bitmap.height, pixels)
            val reader = MultiFormatReader()
            val result = reader.decode(BinaryBitmap(HybridBinarizer(source)))
            scanMessage = state.pairFromLink(result.text)
        } catch (e: Exception) {
            scanMessage = "Could not read a QR code. Try again or type the code."
        }
    }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) cameraLauncher.launch(null) else scanMessage = "Camera permission is needed to scan."
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Devices", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Pair with your Windows PC. Commands travel through the encrypted device link. Local pairing currently requires the same reachable network.", fontSize = 12.sp, color = DoomMuted)

        if (!state.paired) {
            DrCard {
                Text("Pair a PC", fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(value = host, onValueChange = { host = it }, label = { Text("PC address (for example 192.168.1.5)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = port, onValueChange = { port = it.filter { ch -> ch.isDigit() } }, label = { Text("Port") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = code, onValueChange = { code = it.uppercase() }, label = { Text("Pairing code from the PC") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = { state.pair(host.trim(), port.toIntOrNull() ?: 47822, code.trim()) },
                    enabled = host.isNotBlank() && code.trim().isNotEmpty() && state.connection != DeviceGatewayClient.State.CONNECTING,
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text(if (state.connection == DeviceGatewayClient.State.CONNECTING) "Pairing…" else "Pair") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { permissionLauncher.launch(android.Manifest.permission.CAMERA) }) { Text("Scan QR code") }
                if (scanMessage.isNotBlank()) Text(scanMessage, fontSize = 12.sp, color = DoomMuted)
            }
        } else {
            DrCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(state.serverName.ifBlank { "Windows PC" }, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text("${state.serverHost}:${state.store.port()}", fontSize = 12.sp, color = DoomMuted)
                        Text(
                            when (state.connection) {
                                DeviceGatewayClient.State.CONNECTED -> "Connected · encrypted"
                                DeviceGatewayClient.State.CONNECTING -> "Connecting…"
                                DeviceGatewayClient.State.ERROR -> "Offline · ${state.lastError.ifBlank { "PC is not reachable" }}"
                                else -> "Offline"
                            },
                            fontSize = 12.sp,
                            color = if (state.connection == DeviceGatewayClient.State.CONNECTED) DoomGreen else DoomMuted,
                        )
                    }
                    StatusPill(
                        if (state.connection == DeviceGatewayClient.State.CONNECTED) "Online" else "Offline",
                        if (state.connection == DeviceGatewayClient.State.CONNECTED) DoomGreen else DoomMuted,
                    )
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { state.reconnect() },
                        colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                    ) { Text("Reconnect") }
                    OutlinedButton(onClick = { state.disconnect() }) { Text("Disconnect") }
                    OutlinedButton(onClick = { state.forgetPc() }) { Text("Forget PC") }
                }
            }

            DrCard {
                Text("Send a task to the PC", fontWeight = FontWeight.Bold)
                Text("The PC runs the action and sends the real result. Sensitive actions ask for approval on the PC.", fontSize = 12.sp, color = DoomMuted)
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PcActionButton("Open app", pcAction == "app.open") { pcAction = "app.open"; pcValue = "" }
                    PcActionButton("Find file", pcAction == "file.search") { pcAction = "file.search"; pcValue = "" }
                    PcActionButton("Ask Victor", pcAction == "chat.ask") { pcAction = "chat.ask"; pcValue = "" }
                }
                Spacer(Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PcActionButton("Website", pcAction == "pc.url.open") { pcAction = "pc.url.open"; pcValue = "" }
                    PcActionButton("Media", pcAction == "pc.media.control") { pcAction = "pc.media.control"; pcValue = "play-pause" }
                    PcActionButton("Shortcut", pcAction == "pc.keyboard.shortcut") { pcAction = "pc.keyboard.shortcut"; pcValue = "copy" }
                    PcActionButton("PC status", pcAction == "device.status") { pcAction = "device.status"; pcValue = "" }
                }
                if (pcAction != "device.status") {
                    Spacer(Modifier.height(6.dp))
                    OutlinedTextField(
                        value = pcValue,
                        onValueChange = { pcValue = it },
                        label = {
                            Text(
                                when (pcAction) {
                                    "app.open" -> "Application name on the PC"
                                    "file.search" -> "File name to find on the PC"
                                    "pc.url.open" -> "Website URL (https://...)"
                                    "pc.media.control" -> "play-pause, next-track, previous-track, mute, volume-up, volume-down"
                                    "pc.keyboard.shortcut" -> "copy, paste, select-all, undo, save, enter, escape, alt-tab"
                                    else -> "Question for Victor on the PC"
                                },
                            )
                        },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(8.dp))
                if (pcAction == "pc.keyboard.shortcut") {
                    Text("Keyboard shortcuts are sent only after you approve the request on the PC.", fontSize = 11.sp, color = DoomPurple)
                }
                Button(
                    onClick = { state.sendToPc(pcAction, pcValue) },
                    enabled = state.connection == DeviceGatewayClient.State.CONNECTED && (pcAction == "device.status" || pcValue.isNotBlank()),
                    colors = ButtonDefaults.buttonColors(containerColor = DoomOrange, contentColor = Color.White),
                ) { Text("Send to PC") }
                if (state.deviceMessage.isNotBlank()) {
                    Text(state.deviceMessage, fontSize = 12.sp, color = DoomInk, modifier = Modifier.padding(top = 6.dp))
                }
            }

            DrCard {
                Text("Capabilities this phone reports", fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(6.dp))
                state.router.capabilityIds().forEach { cap ->
                    Text("• $cap", fontSize = 13.sp, color = DoomInk)
                }
                Spacer(Modifier.height(6.dp))
                Text("Only these capabilities can run on this phone.", fontSize = 12.sp, color = DoomMuted)
            }

            DrCard {
                Text("Task history", fontWeight = FontWeight.Bold)
                Text("${state.tasks.size} tasks saved on this phone. Open the Tasks tab to see them.", fontSize = 12.sp, color = DoomMuted)
            }
        }

        if (state.lastError.isNotBlank()) {
            DrCard(background = Color(0xFFFFF1F1)) {
                Text(state.lastError, color = DoomRed, fontSize = 13.sp)
            }
        }
    }
}

@Composable
private fun PcActionButton(label: String, selected: Boolean, onClick: () -> Unit) {
    if (selected) {
        Button(
            onClick = onClick,
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            colors = ButtonDefaults.buttonColors(containerColor = DoomOrangeSoft, contentColor = DoomOrangeDeep),
        ) { Text(label, fontSize = 12.sp) }
    } else {
        OutlinedButton(
            onClick = onClick,
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
        ) { Text(label, fontSize = 12.sp) }
    }
}

@Composable
private fun SettingsScreen(
    state: AppState,
    onGrant: (PermissionInfo) -> Unit,
    onOpenAppSettings: () -> Unit,
    onOpenNotificationSettings: () -> Unit,
    onAlwaysListenChange: (Boolean) -> Unit,
) {
    var showSims by remember { mutableStateOf(false) }
    val sims = remember(showSims, state.permissions) { if (showSims) state.router.calls.sims() else emptyList() }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Settings", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = DoomInk)
        Text("Permission Center · Dr Doom", fontWeight = FontWeight.Bold, fontSize = 13.sp, color = DoomMuted)

        state.router.runtimePermissions.forEach { info ->
            val granted = state.permissions[state.router.shortName(info.id)] == true
            DrCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(info.title, fontWeight = FontWeight.Bold)
                        Text(info.why, fontSize = 12.sp, color = DoomMuted)
                        Text("Feature used in ${info.release}", fontSize = 11.sp, color = DoomPurple)
                    }
                    StatusPill(if (granted) "Granted" else "Not granted", if (granted) DoomGreen else DoomMuted)
                }
                if (!granted) {
                    val systemHandled = info.id == Manifest.permission.POST_NOTIFICATIONS && Build.VERSION.SDK_INT < 33
                    Spacer(Modifier.height(8.dp))
                    if (systemHandled) {
                        Text("Allowed by this Android version. No prompt is needed.", fontSize = 11.sp, color = DoomMuted)
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = { onGrant(info) }) { Text("Grant") }
                            TextButton(onClick = onOpenAppSettings) { Text("App settings") }
                        }
                    }
                }
            }
        }

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Notification access", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.noticeAccess) "On. Dr Doom can read the newest notifications." else "Off. Turn it on in Android settings.",
                        fontSize = 12.sp,
                        color = DoomMuted,
                    )
                }
                StatusPill(if (state.noticeAccess) "Granted" else "Not granted", if (state.noticeAccess) DoomGreen else DoomMuted)
            }
            Spacer(Modifier.height(6.dp))
            OutlinedButton(onClick = onOpenNotificationSettings) { Text("Notification access settings") }
        }

        DrCard {
            Text("Calling", fontWeight = FontWeight.Bold)
            Text("Which SIM Victor uses for a call. System default follows Android's voice account.", fontSize = 12.sp, color = DoomMuted)
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                PcActionButton("System default", state.simPref == "system") { state.setSimPreference("system") }
                PcActionButton("SIM 1", state.simPref == "sim1") { state.setSimPreference("sim1") }
                PcActionButton("SIM 2", state.simPref == "sim2") { state.setSimPreference("sim2") }
            }
            Spacer(Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                PcActionButton("Ask every time", state.simPref == "ask") { state.setSimPreference("ask") }
                TextButton(onClick = { showSims = true }) { Text("Show SIMs") }
            }
            if (sims.isNotEmpty()) {
                sims.forEach { Text("• ${it.label} (slot ${it.slotIndex + 1})", fontSize = 12.sp, color = DoomInk, modifier = Modifier.padding(top = 2.dp)) }
            } else if (showSims) {
                Text("No SIM list. Grant Phone state permission, or this phone has no active SIM.", fontSize = 11.sp, color = DoomMuted)
            }
        }

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Always listen for Victor", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.alwaysListening) "On-device wake-word service is active." else "Off. Enable it to wake Victor without opening the app.",
                        fontSize = 12.sp,
                        color = DoomMuted,
                    )
                }
                Switch(checked = state.alwaysListening, onCheckedChange = onAlwaysListenChange)
            }
            Text("Android shows an ongoing notification with a Stop action while listening. Microphone permission is required.", fontSize = 11.sp, color = DoomMuted)
        }

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Keep Windows PC connected in background", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.keepPcConnection) "The paired PC link stays active while you use other apps." else "The background PC connection is off.",
                        fontSize = 12.sp,
                        color = DoomMuted,
                    )
                }
                Switch(checked = state.keepPcConnection, onCheckedChange = { state.updateKeepPcConnection(it) })
            }
            Text("A persistent notification provides a Stop connection action. Android may still stop background work if the app is force-stopped or the device restricts it.", fontSize = 11.sp, color = DoomMuted)
        }

        DrCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Speak replies aloud", fontWeight = FontWeight.Bold)
                    Text("Victor reads replies with Android text-to-speech.", fontSize = 12.sp, color = DoomMuted)
                }
                Switch(checked = state.voiceReplies, onCheckedChange = { state.updateVoiceReplies(it) })
            }
        }

        DrCard {
            Text("About", fontWeight = FontWeight.Bold)
            Text("Dr Doom 1.2.0 (Release 3)", fontSize = 12.sp, color = DoomInk)
            Text("Package com.drdoom.mobile · Android ${Build.VERSION.RELEASE}", fontSize = 12.sp, color = DoomMuted)
            Text("Device id ${state.identity.deviceId}", fontSize = 12.sp, color = DoomMuted)
            Text(
                "Paired PC: ${if (state.paired) state.serverName.ifBlank { state.serverHost } else "none"}",
                fontSize = 12.sp,
                color = DoomMuted,
            )
        }

        Text(
            "Dr Doom uses normal Android permissions. It does not request root or device-owner access, and it cannot read other apps' private data.",
            fontSize = 11.sp,
            color = DoomMuted,
        )
    }
}
