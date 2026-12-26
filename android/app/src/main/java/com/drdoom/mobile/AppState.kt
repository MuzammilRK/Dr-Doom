package com.drdoom.mobile

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.drdoom.mobile.automation.AppInfo
import com.drdoom.mobile.automation.AppLauncher
import com.drdoom.mobile.data.SyncStore
import com.drdoom.mobile.devices.DeviceGatewayClient
import com.drdoom.mobile.devices.DeviceConnectionService
import com.drdoom.mobile.devices.DeviceProtocol
import com.drdoom.mobile.devices.PairingStore
import com.drdoom.mobile.devices.TaskRouter
import com.drdoom.mobile.files.FileHit
import com.drdoom.mobile.notifications.NoticeItem
import com.drdoom.mobile.notifications.NotificationStore
import com.drdoom.mobile.voice.VoiceController
import com.drdoom.mobile.voice.VictorWakeService
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

data class TaskItem(
    val taskId: String,
    val direction: String,
    val title: String,
    val status: String,
    val detail: String,
    val time: String,
)

data class ChatLine(val fromUser: Boolean, val text: String)

data class PendingApproval(
    val task: JSONObject,
    val capability: String,
    val title: String,
    val question: String,
    val local: Boolean,
)

/**
 * One state holder for the app. It owns the gateway client, the phone task
 * router, voice, synced memory and the shared task list.
 */
class AppState(app: Context) {
    val context: Context = app.applicationContext
    val store = PairingStore(context)
    val router = TaskRouter(context)
    val launcher = AppLauncher(context)
    val client = DeviceGatewayClient.shared(context, store)
    val voice = VoiceController(context)
    val syncStore = SyncStore(context)
    val identity = store.ensureIdentity()

    var connection by mutableStateOf(DeviceGatewayClient.State.DISCONNECTED)
    var statusLine by mutableStateOf(if (store.isPaired()) "Not connected" else "Not paired")
    var paired by mutableStateOf(store.isPaired())
    var serverName by mutableStateOf(store.serverName() ?: "")
    var serverHost by mutableStateOf(store.host() ?: "")
    var lastError by mutableStateOf("")
    val tasks = mutableStateListOf<TaskItem>()
    val chat = mutableStateListOf<ChatLine>()
    var apps by mutableStateOf<List<AppInfo>>(emptyList())
    var permissions by mutableStateOf<Map<String, Boolean>>(emptyMap())
    var pendingApproval by mutableStateOf<PendingApproval?>(null)
    var sharedMemory by mutableStateOf(syncStore.current())
    var approvedFolders by mutableStateOf(router.files.approvedFolders())
    var fileHits by mutableStateOf<List<FileHit>>(emptyList())
    var fileMessage by mutableStateOf("")
    var notices by mutableStateOf<List<NoticeItem>>(emptyList())
    var noticeAccess by mutableStateOf(false)
    var simPref by mutableStateOf(router.calls.simPreference())
    var voiceState by mutableStateOf(VoiceController.VoiceState.IDLE)
    var voiceMessage by mutableStateOf("")
    var voiceReplies by mutableStateOf(true)
    var deviceMessage by mutableStateOf("")
    var alwaysListening by mutableStateOf(store.alwaysListenEnabled())
    var keepPcConnection by mutableStateOf(store.keepPcConnection())
    private val chatWaiters = mutableMapOf<String, String>()
    private val reconnectHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var reconnectRunnable: Runnable? = null

    init {
        client.deviceDescriptor = { router.descriptor(store) }
        client.onState = { state, detail ->
            connection = state
            statusLine = detail
            if (state == DeviceGatewayClient.State.CONNECTED) {
                lastError = ""
                paired = store.isPaired()
                if (store.keepPcConnection()) DeviceConnectionService.start(context)
                reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
                reconnectRunnable = null
                refreshPermissions()
                client.sendDeviceState(router.updatePatch(store))
                client.sendSealed(JSONObject().put("type", "sync.request"))
            } else if (state == DeviceGatewayClient.State.ERROR) {
                lastError = detail
                if (store.isPaired()) {
                    reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
                    reconnectRunnable = Runnable {
                        if (store.isPaired()) client.connect()
                    }
                    reconnectRunnable?.let { reconnectHandler.postDelayed(it, 5000) }
                }
            }
        }
        client.onTask = { task -> handleIncomingTask(task) }
        client.onTaskResult = { result -> handleTaskResult(result) }
        client.onSync = { data -> sharedMemory = syncStore.save(data) }
        voice.onResult = { text -> sendChat(text) }
        voice.onState = { state, message ->
            voiceState = state
            voiceMessage = message
        }
        voice.onTurnComplete = {
            if (alwaysListening && store.alwaysListenEnabled()) {
                reconnectHandler.postDelayed({
                    if (alwaysListening && store.alwaysListenEnabled()) {
                        VictorWakeService.resumeAfterConversation(context)
                    }
                }, 900L)
            }
        }
        loadTasks()
        refreshPermissions()
        refreshNotices()
        if (store.isPaired()) {
            if (store.keepPcConnection()) DeviceConnectionService.start(context) else client.connect()
        }
        if (store.alwaysListenEnabled()) {
            alwaysListening = true
            VictorWakeService.enable(context)
        }
    }

    fun refreshApps() {
        apps = launcher.installedApps(force = true)
    }

    fun refreshPermissions() {
        permissions = router.permissionState()
    }

    fun refreshBackgroundSettings() {
        alwaysListening = store.alwaysListenEnabled()
        keepPcConnection = store.keepPcConnection()
        paired = store.isPaired()
        if (client.isConnected()) {
            connection = DeviceGatewayClient.State.CONNECTED
            statusLine = "Connected · encrypted"
            serverName = store.serverName() ?: serverName
            serverHost = store.host() ?: serverHost
        } else if (!paired) {
            connection = DeviceGatewayClient.State.DISCONNECTED
            statusLine = "Not paired"
        }
    }

    fun refreshNotices() {
        notices = NotificationStore.list(context)
        noticeAccess = NotificationStore.accessEnabled(context)
    }

    fun clearNotices() {
        NotificationStore.clear(context)
        refreshNotices()
    }

    fun refreshFolders() {
        approvedFolders = router.files.approvedFolders()
    }

    fun pair(host: String, port: Int, code: String) {
        lastError = ""
        client.pair(host, port, code)
    }

    fun pairFromLink(text: String): String {
        val raw = text.trim()
        if (raw.isEmpty()) return "The scanned code is empty."
        val uri = android.net.Uri.parse(raw)
        if (uri.scheme != "drdoom") return "This is not a Dr Doom pairing code."
        if (uri.host != "pair" && uri.path?.trim('/') != "pair") return "This is not a pairing code."
        val host = uri.getQueryParameter("host")?.trim().orEmpty()
        val port = uri.getQueryParameter("port")?.toIntOrNull() ?: 0
        val code = uri.getQueryParameter("code")?.trim()?.uppercase().orEmpty()
        val exp = uri.getQueryParameter("exp")?.toLongOrNull() ?: 0L
        if (host.isEmpty()) return "The code has no PC address."
        if (port <= 0) return "The code has no port."
        if (!Regex("^[A-Z0-9]{6,12}$").matches(code)) return "The code is not valid."
        if (exp <= System.currentTimeMillis()) return "This pairing invitation has expired. Make a new one on the PC."
        lastError = ""
        client.pair(host, port, code)
        return "Pairing with ${uri.getQueryParameter("name")?.ifBlank { host } ?: host}…"
    }

    fun reconnect() {
        lastError = ""
        paired = store.isPaired()
        if (store.keepPcConnection()) DeviceConnectionService.start(context) else client.connect()
    }

    fun disconnect() {
        store.setKeepPcConnection(false)
        keepPcConnection = false
        DeviceConnectionService.stop(context)
        client.disconnect()
    }

    fun updateKeepPcConnection(enabled: Boolean) {
        keepPcConnection = enabled
        store.setKeepPcConnection(enabled)
        if (!enabled) {
            DeviceConnectionService.stop(context)
        } else if (store.isPaired()) {
            DeviceConnectionService.start(context)
        } else {
            deviceMessage = "Pair a Windows PC first."
        }
    }

    fun setAlwaysListening(enabled: Boolean): Boolean {
        if (enabled) {
            if (androidx.core.content.ContextCompat.checkSelfPermission(
                    context, android.Manifest.permission.RECORD_AUDIO,
                ) != android.content.pm.PackageManager.PERMISSION_GRANTED
            ) {
                voiceMessage = "Grant microphone permission before enabling Always listen."
                return false
            }
            store.setAlwaysListenEnabled(true)
            alwaysListening = true
            try {
                VictorWakeService.enable(context)
                voiceMessage = "Victor's local wake-word listener is starting."
                return true
            } catch (err: Exception) {
                store.setAlwaysListenEnabled(false)
                alwaysListening = false
                voiceMessage = "Could not start wake-word listening: ${err.message ?: "service start failed"}"
                return false
            }
        }
        store.setAlwaysListenEnabled(false)
        alwaysListening = false
        VictorWakeService.disable(context)
        voiceMessage = "Always listen is off. The microphone will be released."
        return true
    }

    fun onWakeWordDetected(keyword: String) {
        if (!alwaysListening || !store.alwaysListenEnabled()) return
        voiceMessage = "Victor heard you. Listening for your command…"
        startVoice()
    }

    fun onWakeWordError(message: String) {
        alwaysListening = false
        store.setAlwaysListenEnabled(false)
        voiceMessage = message
        lastError = message
    }

    fun forgetPc() {
        store.setKeepPcConnection(false)
        keepPcConnection = false
        DeviceConnectionService.stop(context)
        client.disconnect()
        store.forgetServer()
        paired = false
        serverName = ""
        serverHost = ""
        statusLine = "Not paired"
    }

    fun openApp(app: AppInfo) {
        val (_, detail) = launcher.openPackage(app.packageName, app.label)
        addTask("local-${System.currentTimeMillis()}", "Phone", "Open ${app.label} on phone", "done", detail)
    }

    // Voice input and speech output. The microphone is active only during Speak.
    fun startVoice() {
        if (alwaysListening) VictorWakeService.pauseForConversation(context)
        voice.setVoiceReplies(voiceReplies)
        voice.startListening()
    }

    fun stopVoice() {
        voice.stopListening()
    }

    fun updateVoiceReplies(on: Boolean) {
        voiceReplies = on
        voice.setVoiceReplies(on)
    }

    // Calls and SIM preference.
    fun setSimPreference(value: String) {
        simPref = value
        router.calls.setSimPreference(value)
    }

    // Approved folders and files.
    fun addFolder(uri: Uri) {
        val name = router.files.addFolder(uri)
        refreshFolders()
        fileMessage = "Added approved folder: $name."
    }

    fun removeFolder(uri: String) {
        router.files.removeFolder(uri)
        refreshFolders()
        fileHits = emptyList()
        fileMessage = "Folder removed."
    }

    fun searchFiles(query: String) {
        if (approvedFolders.isEmpty()) {
            fileMessage = "Add an approved folder first."
            fileHits = emptyList()
            return
        }
        fileHits = router.files.search(query)
        fileMessage = if (fileHits.isEmpty()) "No files match ${query.trim()} in the approved folders." else "${fileHits.size} files match ${query.trim()}."
    }

    fun openHit(hit: FileHit) {
        val (_, message) = router.files.openFile(hit.uri, hit.mime, hit.name)
        fileMessage = message
    }

    fun readHit(hit: FileHit) {
        val (_, message) = router.files.readText(hit.name)
        fileMessage = message
    }

    // Shared memory from the PC.
    fun requestSync() {
        if (client.sendSealed(JSONObject().put("type", "sync.request"))) {
            fileMessage = ""
            deviceMessage = "Asked the PC for shared memory."
        } else {
            sharedMemory = syncStore.current()
        }
    }

    fun clearMemory() {
        syncStore.clear()
        sharedMemory = syncStore.current()
    }

    // Sending a task from the phone to the paired PC.
    fun sendToPc(capability: String, value: String): String {
        val clean = value.trim()
        val parameters = when (capability) {
            "app.open" -> JSONObject().put("app", clean)
            "file.search" -> JSONObject().put("query", clean)
            "chat.ask" -> JSONObject().put("text", clean)
            "pc.url.open" -> JSONObject().put("url", clean)
            "pc.media.control" -> JSONObject().put("action", clean)
            "pc.keyboard.shortcut" -> JSONObject().put("action", clean)
            else -> JSONObject()
        }
        val title = when (capability) {
            "app.open" -> "Open $clean on PC"
            "file.search" -> "Find $clean on PC"
            "chat.ask" -> "Ask PC: ${clean.take(40)}"
            "pc.url.open" -> "Open website on PC"
            "pc.media.control" -> "PC media: $clean"
            "pc.keyboard.shortcut" -> "PC keyboard shortcut: $clean"
            else -> "Check PC status"
        }
        val message = sendTaskToPc(capability, parameters, title)
        deviceMessage = message
        return message
    }

    private fun addTask(taskId: String, direction: String, title: String, status: String, detail: String) {
        tasks.removeAll { it.taskId == taskId }
        tasks.add(0, TaskItem(taskId, direction, title, status, detail, Instant.now().toString()))
        while (tasks.size > 60) tasks.removeAt(tasks.size - 1)
        saveTasks()
    }

    private fun handleIncomingTask(task: JSONObject) {
        val taskId = task.optString("taskId")
        val capability = task.optString("capability")
        val target = task.optString("targetDeviceId")
        if (target.isNotBlank() && target != identity.deviceId) {
            client.sendSealed(
                JSONObject().put("type", "task.result").put("taskId", taskId)
                    .put("status", "denied").put("detail", "This task is for a different device.").put("data", JSONObject.NULL),
            )
            return
        }
        if (!router.capabilityIds().contains(capability)) {
            addTask(taskId, "From PC", capability, "denied", "This phone does not support $capability yet.")
            client.sendSealed(
                JSONObject().put("type", "task.result").put("taskId", taskId)
                    .put("status", "denied").put("detail", "This phone does not support $capability yet.").put("data", JSONObject.NULL),
            )
            return
        }
        val params = task.optJSONObject("parameters") ?: JSONObject()
        val label = taskLabel(capability, params)
        if (router.riskOf(capability) != "routine") {
            if (pendingApproval != null) {
                addTask(taskId, "From PC", label, "denied", "The phone was busy with another approval.")
                client.sendSealed(
                    JSONObject().put("type", "task.result").put("taskId", taskId)
                        .put("status", "denied").put("detail", "The phone is waiting for another approval. Try again.").put("data", JSONObject.NULL),
                )
                return
            }
            pendingApproval = PendingApproval(
                task,
                capability,
                "Allow: $label?",
                "The PC asked your phone to ${describeAction(capability, params)}. Allow it once?",
                false,
            )
            addTask(taskId, "From PC", label, "waiting-approval", "Waiting for your approval on the phone.")
            return
        }
        executeApproved(task, "From PC", label)
    }

    private fun executeApproved(task: JSONObject, direction: String, label: String) {
        val taskId = task.optString("taskId")
        val result = router.execute(task)
        addTask(taskId, direction, label, result.optString("status"), result.optString("detail"))
        client.sendSealed(result)
    }

    fun approvePending(allow: Boolean) {
        val pending = pendingApproval ?: return
        pendingApproval = null
        val taskId = pending.task.optString("taskId")
        if (!allow) {
            addTask(taskId, if (pending.local) "Phone" else "From PC", pending.title, "denied", "You denied this action on the phone.")
            if (pending.local) {
                reply("You denied this action.")
            } else {
                client.sendSealed(
                    JSONObject().put("type", "task.result").put("taskId", taskId)
                        .put("status", "denied").put("detail", "You denied this action on the phone.").put("data", JSONObject.NULL),
                )
            }
            return
        }
        val result = router.execute(pending.task)
        addTask(taskId, if (pending.local) "Phone" else "From PC", pending.title, result.optString("status"), result.optString("detail"))
        if (pending.local) reply(result.optString("detail")) else client.sendSealed(result)
    }

    private fun handleTaskResult(result: JSONObject) {
        val taskId = result.optString("taskId")
        val status = result.optString("status", "failed")
        val detail = result.optString("detail")
        val existing = tasks.firstOrNull { it.taskId == taskId }
        if (existing != null) addTask(taskId, existing.direction, existing.title, status, detail)
        val waiting = chatWaiters.remove(taskId)
        if (waiting != null) reply(detail.ifBlank { "The PC did not complete the task." })
        if (deviceMessage.startsWith("Sent") || deviceMessage.startsWith("Waiting")) deviceMessage = detail.ifBlank { "Task finished: $status." }
    }

    private fun sendTaskToPc(capability: String, parameters: JSONObject, title: String): String {
        if (!store.isPaired()) {
            return "No PC is paired. Open Devices to pair one."
        }
        val taskId = "mt-${DeviceProtocol.randomHex(5)}"
        val target = store.serverDeviceId() ?: ""
        val now = Instant.now()
        val task = JSONObject()
            .put("taskId", taskId)
            .put("sourceDeviceId", identity.deviceId)
            .put("targetDeviceId", target)
            .put("capability", capability)
            .put("parameters", parameters)
            .put("riskLevel", if (capability == "pc.keyboard.shortcut" || capability == "pc.url.open") "sensitive" else "routine")
            .put("requiredPermissions", JSONArray())
            .put("approvalId", JSONObject.NULL)
            .put("expiresAt", now.plusSeconds(95).toString())
            .put("idempotencyKey", taskId)
            .put("correlationId", taskId)
        val sent = client.sendSealed(JSONObject().put("type", "task").put("task", task))
        if (!sent) return "The PC is offline. Connect it in Devices first."
        addTask(taskId, "To PC", title, "sent", "Waiting for the PC.")
        chatWaiters[taskId] = title
        return "Sent to the PC. Waiting for the result."
    }

    private fun queueLocalTask(capability: String, parameters: JSONObject, label: String) {
        val taskId = "local-${DeviceProtocol.randomHex(5)}"
        val task = JSONObject()
            .put("taskId", taskId)
            .put("sourceDeviceId", identity.deviceId)
            .put("targetDeviceId", identity.deviceId)
            .put("capability", capability)
            .put("parameters", parameters)
            .put("riskLevel", router.riskOf(capability))
            .put("expiresAt", Instant.now().plusSeconds(120).toString())
        if (router.riskOf(capability) != "routine") {
            if (pendingApproval != null) {
                reply("Finish the current approval first.")
                return
            }
            pendingApproval = PendingApproval(
                task,
                capability,
                "Allow: $label?",
                "Allow this phone to ${describeAction(capability, parameters)}?",
                true,
            )
            return
        }
        val result = router.execute(task)
        addTask(taskId, "Phone", label, result.optString("status"), result.optString("detail"))
        reply(result.optString("detail"))
    }

    private fun taskLabel(capability: String, parameters: JSONObject): String = when (capability) {
        "app.open" -> "Open ${parameters.optString("app")} on phone"
        "app.list" -> "List phone apps"
        "contact.find" -> "Find contact ${parameters.optString("name")}"
        "call.dial" -> "Call ${parameters.optString("contact")}"
        "file.search" -> "Search phone files for ${parameters.optString("query")}"
        "file.read" -> "Read ${parameters.optString("name")}"
        "notification.list" -> "Read phone notifications"
        "notification.post" -> "Show notification: ${parameters.optString("title")}"
        "device.status" -> "Phone status"
        else -> capability
    }

    private fun describeAction(capability: String, parameters: JSONObject): String = when (capability) {
        "app.open" -> "open ${parameters.optString("app")}"
        "contact.find" -> "look up ${parameters.optString("name")} in contacts"
        "call.dial" -> "call ${parameters.optString("contact")}"
        "file.search" -> "search approved folders for ${parameters.optString("query")}"
        "file.read" -> "read ${parameters.optString("name")}"
        "notification.list" -> "read your recent notifications"
        "notification.post" -> "show a notification \"${parameters.optString("title")}\""
        else -> capability
    }

    private fun reply(text: String) {
        chat.add(ChatLine(false, text))
        if (alwaysListening && store.alwaysListenEnabled() && voiceReplies) {
            VictorWakeService.pauseForConversation(context)
        }
        voice.speak(text)
    }

    /** Text and voice commands. Replies go into `chat`. */
    fun sendChat(text: String) {
        val t = text.trim()
        if (t.isEmpty()) return
        chat.add(ChatLine(true, t))

        val pcOpen = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:open|launch|start)\\s+(.+?)\\s+(?:on|using|with|from)\\s+(?:my\\s+|the\\s+)?(?:pc|computer|desktop|laptop)\\b[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (pcOpen != null) {
            val app = cleanName(pcOpen.groupValues[1])
            reply(sendTaskToPc("app.open", JSONObject().put("app", app), "Open $app on PC"))
            return
        }
        val pcUrl = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:open|visit)\\s+(https?://\\S+)\\s+(?:on|in)\\s+(?:my\\s+)?(?:pc|computer|desktop|laptop)[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (pcUrl != null) {
            val url = pcUrl.groupValues[1].trim().trimEnd('.', ',', '!')
            reply(sendTaskToPc("pc.url.open", JSONObject().put("url", url), "Open website on PC"))
            return
        }
        val pcMedia = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(play|pause|next track|previous track|mute|volume up|volume down)(?:\\s+(?:music|media|the audio))?\\s+(?:on|in)\\s+(?:my\\s+)?(?:pc|computer|desktop|laptop)[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (pcMedia != null) {
            val raw = pcMedia.groupValues[1].lowercase()
            val action = if (raw == "play" || raw == "pause") "play-pause" else raw.replace(' ', '-')
            reply(sendTaskToPc("pc.media.control", JSONObject().put("action", action), "PC media: $action"))
            return
        }
        val pcShortcut = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:press|send|run)\\s+(copy|paste|select all|undo|save|enter|escape|alt tab)\\s+(?:on|in)\\s+(?:my\\s+)?(?:pc|computer|desktop|laptop)[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (pcShortcut != null) {
            val action = pcShortcut.groupValues[1].lowercase().replace(' ', '-')
            reply(sendTaskToPc("pc.keyboard.shortcut", JSONObject().put("action", action), "PC keyboard shortcut: $action"))
            return
        }
        val pcFind = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:find|search(?:\\s+for)?)\\s+(.+?)\\s+on\\s+(?:my\\s+)?(?:pc|computer|desktop|laptop)[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (pcFind != null) {
            val query = pcFind.groupValues[1].trim()
            reply(sendTaskToPc("file.search", JSONObject().put("query", query), "Find $query on PC"))
            return
        }
        val askPc = Regex(
            "^(?:ask|tell)\\s+(?:my\\s+|the\\s+)?(?:pc|computer|desktop|laptop)\\s*[:,-]?\\s*(.+)$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (askPc != null) {
            val question = askPc.groupValues[1].trim()
            reply(sendTaskToPc("chat.ask", JSONObject().put("text", question), "Ask PC: ${question.take(40)}"))
            return
        }
        val call = Regex("^(?:victor[,\\s]*)?(?:please\\s+)?(?:call|phone|ring)\\s+(.+?)[.!?]*$", RegexOption.IGNORE_CASE).find(t)
        if (call != null) {
            val contact = call.groupValues[1].trim().removePrefix("the ").trim()
            queueLocalTask("call.dial", JSONObject().put("contact", contact), "Call $contact")
            return
        }
        val findFile = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:find|search)\\s+(?:the\\s+)?(?:file\\s+)?(?:for\\s+)?(.+?)(?:\\s+on (?:my )?phone)?[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (findFile != null && (t.lowercase().contains("file") || t.lowercase().startsWith("find"))) {
            val query = findFile.groupValues[1].trim()
            queueLocalTask("file.search", JSONObject().put("query", query), "Search phone files for $query")
            return
        }
        val lower = t.lowercase()
        when {
            Regex("^(?:read|show|check)\\s+(?:my\\s+|the\\s+)?notifications?[.!?]*$").matches(lower) -> {
                queueLocalTask("notification.list", JSONObject(), "Read phone notifications")
                return
            }
            lower == "sync" || lower == "refresh memory" || lower == "sync memory" -> {
                if (client.sendSealed(JSONObject().put("type", "sync.request"))) reply("Asking your PC for shared memory.")
                else reply("Your PC is offline. Connect it in Devices first.")
                return
            }
        }
        val localOpen = Regex(
            "^(?:victor[,\\s]*)?(?:please\\s+)?(?:open|launch|start)\\s+(.+?)[.!?]*$",
            RegexOption.IGNORE_CASE,
        ).find(t)
        if (localOpen != null) {
            val app = cleanName(localOpen.groupValues[1])
            val (_, detail) = router.executeLocalOpen(app) { taskId, title, status, message ->
                addTask(taskId, "Phone", title, status, message)
            }
            reply(detail)
            return
        }
        when {
            lower == "hi" || lower == "hello" || lower == "hey" -> reply("Hi boss, I'm listening.")
            lower.contains("what can you do") -> reply(
                "On this phone I can open apps, find contacts, call with your chosen SIM, read and open files in approved folders, read notifications, and send tasks to your PC. Try “open WhatsApp”, “call Rahul”, “find file report” or “open Chrome on my PC”.",
            )
            else -> reply(
                "I did not match a command. Try “open WhatsApp”, “call Rahul”, “find file report”, “read notifications” or “open Chrome on my PC”.",
            )
        }
    }

    private fun cleanName(raw: String): String =
        raw.trim().removePrefix("the ").removeSuffix(" app").trim()

    // Task list is saved on the phone so it is still there when the PC is offline.
    private fun prefs() = context.getSharedPreferences("victor_tasks", Context.MODE_PRIVATE)

    private fun saveTasks() {
        val array = JSONArray()
        tasks.forEach { item ->
            array.put(
                JSONObject()
                    .put("taskId", item.taskId)
                    .put("direction", item.direction)
                    .put("title", item.title)
                    .put("status", item.status)
                    .put("detail", item.detail)
                    .put("time", item.time),
            )
        }
        prefs().edit().putString("tasks", array.toString()).apply()
    }

    private fun loadTasks() {
        val raw = prefs().getString("tasks", null) ?: return
        try {
            val array = JSONArray(raw)
            for (i in 0 until array.length()) {
                val item = array.getJSONObject(i)
                tasks.add(
                    TaskItem(
                        item.optString("taskId"),
                        item.optString("direction"),
                        item.optString("title"),
                        item.optString("status"),
                        item.optString("detail"),
                        item.optString("time"),
                    ),
                )
            }
        } catch (_: Exception) {
            /* ignore broken saved list */
        }
    }
}
