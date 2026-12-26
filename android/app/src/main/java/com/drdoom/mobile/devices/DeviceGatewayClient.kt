package com.drdoom.mobile.devices

import android.content.Context
import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Encrypted WebSocket client for the Windows Device Gateway.
 *
 * Plain handshake: pair (with the short-lived code) or auth (with the device
 * key). After the handshake every frame is an AES-256-GCM envelope.
 */
class DeviceGatewayClient(context: Context, private val store: PairingStore) {
    companion object {
        @Volatile private var sharedClient: DeviceGatewayClient? = null

        fun shared(context: Context, store: PairingStore): DeviceGatewayClient =
            sharedClient ?: synchronized(this) {
                sharedClient ?: DeviceGatewayClient(context.applicationContext, store).also { sharedClient = it }
            }
    }
    enum class State { DISCONNECTED, CONNECTING, CONNECTED, ERROR }

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()
    private val main = Handler(Looper.getMainLooper())

    var onState: ((State, String) -> Unit)? = null
    var onTask: ((JSONObject) -> Unit)? = null
    var onTaskResult: ((JSONObject) -> Unit)? = null
    var onSync: ((JSONObject) -> Unit)? = null
    var deviceDescriptor: (() -> JSONObject)? = null

    @Volatile private var socket: WebSocket? = null
    @Volatile private var sessionKey: ByteArray? = null
    @Volatile private var secure = false
    @Volatile private var connectingNow = false
    private var ephemeral: java.security.KeyPair? = null
    private var clientNonce = ""
    private var attempt = ""
    private var pairCode = ""
    private var pairHost = ""
    private var pairPort = 47822

    private fun postState(state: State, detail: String) {
        connectingNow = state == State.CONNECTING
        if (state != State.CONNECTED) secure = false
        main.post { onState?.invoke(state, detail) }
    }

    fun pair(host: String, port: Int, code: String) {
        closeSocket()
        pairHost = host.trim()
        pairPort = port
        pairCode = code.trim().uppercase()
        attempt = "pair"
        open("ws://$pairHost:$pairPort/gateway", "Pairing…")
    }

    fun isConnected(): Boolean = secure && socket != null

    fun isConnecting(): Boolean = connectingNow

    fun connect() {
        if (isConnected() || isConnecting()) return
        val host = store.host()
        val port = store.port()
        if (!store.isPaired() || host.isNullOrBlank()) {
            postState(State.DISCONNECTED, "Not paired")
            return
        }
        closeSocket()
        pairHost = host
        pairPort = port
        attempt = "auth"
        open("ws://$pairHost:$pairPort/gateway", "Connecting…")
    }

    fun disconnect() {
        closeSocket()
        postState(State.DISCONNECTED, "Not connected")
    }

    private fun closeSocket() {
        try {
            socket?.close(1000, "bye")
        } catch (_: Exception) {
            /* already closed */
        }
        socket = null
        secure = false
        connectingNow = false
        sessionKey = null
    }

    private fun open(url: String, label: String) {
        postState(State.CONNECTING, label)
        val request = Request.Builder().url(url).build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                try {
                    startHandshake(webSocket)
                } catch (err: Exception) {
                    postState(State.ERROR, "Handshake failed: ${err.message}")
                    webSocket.close(1000, "handshake error")
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    handleMessage(webSocket, text)
                } catch (err: Exception) {
                    // A message that cannot be decrypted is dropped.
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (socket === webSocket) {
                    secure = false
                    postState(State.ERROR, "Connection failed: ${t.message ?: "PC is not reachable"}")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (socket === webSocket) {
                    secure = false
                    postState(State.DISCONNECTED, "Not connected")
                }
            }
        })
    }

    private fun startHandshake(webSocket: WebSocket) {
        ephemeral = DeviceProtocol.newKeyPair()
        clientNonce = DeviceProtocol.randomHex(16)
        val identity = store.ensureIdentity()
        val ephemeralPub = DeviceProtocol.publicB64(ephemeral!!.public)

        if (attempt == "pair") {
            val psk = DeviceProtocol.pskKey(pairCode)
            val device = deviceDescriptor?.invoke() ?: JSONObject()
            val transcript = DeviceProtocol.pairRequestTranscript(identity.deviceId, identity.publicKeyB64, ephemeralPub, clientNonce)
            val request = JSONObject()
                .put("type", "pair")
                .put("protocol", DeviceProtocol.PROTOCOL_VERSION)
                .put("code", pairCode)
                .put("device", device)
                .put("deviceKey", identity.publicKeyB64)
                .put("ephemeralKey", ephemeralPub)
                .put("nonce", clientNonce)
                .put("proof", DeviceProtocol.hmacB64(psk, transcript))
            webSocket.send(request.toString())
            return
        }

        val transcript = DeviceProtocol.authTranscript(identity.deviceId, ephemeralPub, clientNonce)
        val signature = DeviceProtocol.sign(DeviceProtocol.loadPrivate(identity.privateKeyB64), transcript)
        val request = JSONObject()
            .put("type", "auth")
            .put("protocol", DeviceProtocol.PROTOCOL_VERSION)
            .put("deviceId", identity.deviceId)
            .put("ephemeralKey", ephemeralPub)
            .put("nonce", clientNonce)
            .put("signature", signature)
        webSocket.send(request.toString())
    }

    private fun handleMessage(webSocket: WebSocket, text: String) {
        val json = try { JSONObject(text) } catch (_: Exception) { return }
        if (!secure) {
            when (json.optString("type")) {
                "pair.accept" -> finishPair(webSocket, json)
                "auth.ok" -> finishAuth(webSocket, json)
                "pair.error", "auth.error", "error" -> {
                    postState(State.ERROR, json.optString("error", "The PC refused the connection."))
                    closeSocket()
                }
            }
            return
        }
        if (json.optString("t") != "msg") return
        val key = sessionKey ?: return
        val identity = store.ensureIdentity()
        val plain = DeviceProtocol.open(key, json.optString("n"), json.optString("d"), identity.deviceId)
        val inner = JSONObject(plain)
        when (inner.optString("type")) {
            "task" -> inner.optJSONObject("task")?.let { task ->
                main.post { onTask?.invoke(task) }
            }
            "task.result" -> main.post { onTaskResult?.invoke(inner) }
            "sync.push" -> {
                val data = inner.optJSONObject("data") ?: JSONObject()
                main.post { onSync?.invoke(data) }
            }
            "pong" -> Unit
        }
    }

    private fun finishPair(webSocket: WebSocket, json: JSONObject) {
        val identity = store.ensureIdentity()
        val serverKey = json.optString("serverKey")
        val serverEphemeral = json.optString("serverEphemeral")
        val serverNonce = json.optString("serverNonce")
        val proof = json.optString("proof")
        val shared = DeviceProtocol.ecdh(ephemeral!!.private, serverEphemeral)
        val key = DeviceProtocol.sessionKey(shared, clientNonce, serverNonce)
        val transcript = DeviceProtocol.pairAcceptTranscript(
            identity.deviceId, serverKey, serverEphemeral, serverNonce, DeviceProtocol.sha256HexBytes(key),
        )
        val expected = DeviceProtocol.hmacB64(DeviceProtocol.pskKey(pairCode), transcript)
        if (expected != proof) {
            postState(State.ERROR, "Pairing check failed. Make a new code on the PC.")
            closeSocket()
            return
        }
        val server = json.optJSONObject("server") ?: JSONObject()
        store.savePairing(
            pairHost,
            pairPort,
            serverKey,
            server.optString("deviceId", ""),
            server.optString("name", "Windows PC"),
        )
        sessionKey = key
        secure = true
        connectingNow = false
        postState(State.CONNECTED, "Connected")
        sendDeviceUpdate(webSocket)
    }

    private fun finishAuth(webSocket: WebSocket, json: JSONObject) {
        val identity = store.ensureIdentity()
        val serverKey = store.serverKey() ?: return
        val serverEphemeral = json.optString("serverEphemeral")
        val serverNonce = json.optString("serverNonce")
        val shared = DeviceProtocol.ecdh(ephemeral!!.private, serverEphemeral)
        val key = DeviceProtocol.sessionKey(shared, clientNonce, serverNonce)
        val transcript = DeviceProtocol.authOkTranscript(identity.deviceId, serverEphemeral, serverNonce)
        val proofOk = DeviceProtocol.hmacB64(key, transcript) == json.optString("proof")
        val signatureOk = DeviceProtocol.verify(DeviceProtocol.loadPublic(serverKey), transcript, json.optString("signature"))
        if (!proofOk || !signatureOk) {
            postState(State.ERROR, "The PC identity check failed. Pair again.")
            closeSocket()
            return
        }
        sessionKey = key
        secure = true
        postState(State.CONNECTED, "Connected")
        sendDeviceUpdate(webSocket)
    }

    private fun sendDeviceUpdate(target: WebSocket? = socket) {
        val patch = deviceDescriptor?.invoke() ?: return
        val clean = JSONObject()
            .put("capabilities", patch.optJSONArray("capabilities"))
            .put("permissions", patch.optJSONObject("permissions"))
            .put("name", patch.optString("name"))
            .put("appVersion", patch.optString("appVersion"))
        sendSealed(JSONObject().put("type", "device.update").put("patch", clean))
    }

    fun sendDeviceState(patch: JSONObject) {
        sendSealed(JSONObject().put("type", "device.update").put("patch", patch))
    }

    fun sendSealed(message: JSONObject): Boolean {
        val ws = socket ?: return false
        val key = sessionKey ?: return false
        if (!secure) return false
        return try {
            val identity = store.ensureIdentity()
            val (nonce, data) = DeviceProtocol.seal(key, message.toString(), identity.deviceId)
            ws.send(JSONObject().put("t", "msg").put("n", nonce).put("d", data).toString())
        } catch (_: Exception) {
            false
        }
    }
}
