package com.drdoom.mobile.voice

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.Process
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.drdoom.mobile.MainActivity
import com.drdoom.mobile.R
import com.drdoom.mobile.devices.PairingStore
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import java.util.concurrent.atomic.AtomicBoolean

/**
 * User-enabled local wake-word listener.
 *
 * Audio is processed on-device by sherpa-onnx. The service is started only
 * from a visible user action after microphone permission is granted. Its
 * ongoing notification exposes a Stop action. On a wake hit the service
 * releases AudioRecord so Android speech recognition can take the microphone.
 */
class VictorWakeService : Service() {
    companion object {
        const val ACTION_ENABLE = "com.drdoom.mobile.voice.ENABLE_WAKE"
        const val ACTION_DISABLE = "com.drdoom.mobile.voice.DISABLE_WAKE"
        const val ACTION_PAUSE = "com.drdoom.mobile.voice.PAUSE_WAKE"
        const val ACTION_RESUME = "com.drdoom.mobile.voice.RESUME_WAKE"
        const val ACTION_WAKE_DETECTED = "com.drdoom.mobile.voice.WAKE_DETECTED"
        const val ACTION_WAKE_ERROR = "com.drdoom.mobile.voice.WAKE_ERROR"

        private const val CHANNEL_ID = "victor_wake_service"
        private const val NOTIFICATION_ID = 4101
        private const val SAMPLE_RATE = 16000
        private const val MODEL_DIR = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
        private const val MODEL_ENCODER = "encoder-epoch-12-avg-2-chunk-16-left-64.onnx"
        private const val MODEL_DECODER = "decoder-epoch-12-avg-2-chunk-16-left-64.onnx"
        private const val MODEL_JOINER = "joiner-epoch-12-avg-2-chunk-16-left-64.onnx"

        fun enable(context: android.content.Context) {
            ContextCompat.startForegroundService(context, Intent(context, VictorWakeService::class.java).setAction(ACTION_ENABLE))
        }
        fun disable(context: android.content.Context) {
            context.startService(Intent(context, VictorWakeService::class.java).setAction(ACTION_DISABLE))
        }
        fun pauseForConversation(context: android.content.Context) {
            context.startService(Intent(context, VictorWakeService::class.java).setAction(ACTION_PAUSE))
        }
        fun resumeAfterConversation(context: android.content.Context) {
            context.startService(Intent(context, VictorWakeService::class.java).setAction(ACTION_RESUME))
        }
    }

    private val running = AtomicBoolean(false)
    @Volatile private var audioRecord: AudioRecord? = null
    @Volatile private var audioThread: Thread? = null
    @Volatile private var enabled = false
    @Volatile private var pausedForConversation = false
    private var spotter: KeywordSpotter? = null
    private val store by lazy { PairingStore(applicationContext) }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action ?: ACTION_ENABLE) {
            ACTION_DISABLE -> {
                enabled = false
                store.setAlwaysListenEnabled(false)
                stopAudio()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
            ACTION_PAUSE -> {
                if (enabled) {
                    pausedForConversation = true
                    stopAudio()
                    showNotification("Victor paused while you speak")
                }
            }
            ACTION_RESUME -> {
                if (enabled && store.alwaysListenEnabled()) {
                    pausedForConversation = false
                    showNotification("Victor is listening on this phone")
                    startAudio()
                }
            }
            ACTION_ENABLE -> {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    fail("Microphone permission is not granted. Enable it in Android Settings.")
                    return START_NOT_STICKY
                }
                enabled = true
                pausedForConversation = false
                store.setAlwaysListenEnabled(true)
                startAsForeground()
                try {
                    ensureSpotter()
                    startAudio()
                } catch (err: Exception) {
                    fail("Wake-word model could not start: ${err.message ?: "model initialisation failed"}.")
                }
            }
        }
        return START_STICKY
    }

    private fun ensureSpotter() {
        if (spotter != null) return
        val dir = MODEL_DIR
        val config = KeywordSpotterConfig(
            featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
            modelConfig = OnlineModelConfig(
                transducer = OnlineTransducerModelConfig(
                    encoder = "$dir/$MODEL_ENCODER",
                    decoder = "$dir/$MODEL_DECODER",
                    joiner = "$dir/$MODEL_JOINER",
                ),
                tokens = "$dir/tokens.txt",
                numThreads = 2,
                debug = false,
                provider = "cpu",
                modelType = "zipformer2",
            ),
            keywordsFile = "$dir/keywords-victor.txt",
            keywordsScore = 1.6f,
            keywordsThreshold = 0.201f,
            maxActivePaths = 4,
            numTrailingBlanks = 0,
        )
        spotter = KeywordSpotter(assetManager = assets, config = config)
    }

    private fun startAsForeground() {
        val notification = buildNotification("Victor is starting")
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startAudio() {
        if (!enabled || pausedForConversation || running.get()) return
        val engine = spotter ?: throw IllegalStateException("Wake-word model is not loaded.")
        val stream = engine.createStream()
        if (stream.ptr == 0L) throw IllegalStateException("Could not create the wake-word audio stream.")

        val minBytes = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBytes <= 0) {
            stream.release()
            throw IllegalStateException("Android could not determine a valid microphone buffer size.")
        }
        val recorder = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(minBytes * 2, SAMPLE_RATE / 5 * 2),
        )
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            stream.release()
            throw IllegalStateException("Android could not initialise the microphone.")
        }

        audioRecord = recorder
        recorder.startRecording()
        if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            recorder.release()
            audioRecord = null
            stream.release()
            throw IllegalStateException("Android did not start microphone capture.")
        }

        running.set(true)
        showNotification("Victor is listening on this phone")
        val thread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            val pcm = ShortArray(SAMPLE_RATE / 10)
            var lastHitAt = 0L
            var detectedKeyword = ""
            try {
                while (running.get() && enabled && !pausedForConversation) {
                    val count = recorder.read(pcm, 0, pcm.size)
                    if (count <= 0) {
                        if (count == AudioRecord.ERROR_DEAD_OBJECT) {
                            throw IllegalStateException("The microphone input was disconnected.")
                        }
                        continue
                    }
                    val samples = FloatArray(count) { index -> pcm[index] / 32768.0f }
                    stream.acceptWaveform(samples, sampleRate = SAMPLE_RATE)
                    while (engine.isReady(stream)) {
                        engine.decode(stream)
                        val keyword = engine.getResult(stream).keyword.trim()
                        val now = System.currentTimeMillis()
                        if (keyword.isNotEmpty() && now - lastHitAt > 1800L) {
                            lastHitAt = now
                            engine.reset(stream)
                            detectedKeyword = keyword
                            running.set(false)
                            break
                        }
                    }
                }
            } catch (err: Exception) {
                if (enabled && !pausedForConversation) {
                    fail("Microphone listening stopped: ${err.message ?: "audio input failed"}.")
                }
            } finally {
                running.set(false)
                try { if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) recorder.stop() } catch (_: Exception) { }
                try { recorder.release() } catch (_: Exception) { }
                if (audioRecord === recorder) audioRecord = null
                try { stream.release() } catch (_: Exception) { }
                if (audioThread === Thread.currentThread()) audioThread = null
            }
            // Notify only after AudioRecord and the sherpa stream have been
            // released, so SpeechRecognizer cannot race the wake microphone.
            if (detectedKeyword.isNotEmpty() && enabled && !isDestroyed) {
                onWakeDetected(detectedKeyword)
            }
        }, "VictorWakeWord")
        audioThread = thread
        thread.start()
    }

    private fun onWakeDetected(keyword: String) {
        running.set(false)
        pausedForConversation = true
        showNotification("Victor heard you. Listening for your command.")
        sendBroadcast(Intent(ACTION_WAKE_DETECTED).setPackage(packageName).putExtra("keyword", keyword))
    }

    private fun stopAudio() {
        running.set(false)
        try {
            audioRecord?.let {
                if (it.recordingState == AudioRecord.RECORDSTATE_RECORDING) it.stop()
            }
        } catch (_: Exception) { }
    }

    private fun fail(message: String) {
        enabled = false
        pausedForConversation = false
        store.setAlwaysListenEnabled(false)
        stopAudio()
        sendBroadcast(Intent(ACTION_WAKE_ERROR).setPackage(packageName).putExtra("message", message))
        showNotification(message)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(
                CHANNEL_ID, "Victor wake word", NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Visible status for the user-enabled local Victor wake-word listener."
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val openPending = PendingIntent.getActivity(
            this, 4101, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this, 4102,
            Intent(this, VictorWakeService::class.java).setAction(ACTION_DISABLE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("Dr Doom · Victor")
            .setContentText(text)
            .setContentIntent(openPending)
            .setOngoing(enabled)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(0, "Stop listening", stopIntent)
            .build()
    }

    private fun showNotification(text: String) {
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification(text))
    }

    override fun onDestroy() {
        enabled = false
        stopAudio()
        try { spotter?.release() } catch (_: Exception) { }
        spotter = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
