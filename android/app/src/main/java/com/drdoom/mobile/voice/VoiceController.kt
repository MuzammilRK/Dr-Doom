package com.drdoom.mobile.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Foreground conversation speech controller.
 *
 * The local VictorWakeService owns wake-word detection. This controller owns
 * the short command/conversation turn after a wake or a Speak action. It
 * releases the wake listener only after speech output finishes.
 */
class VoiceController(private val context: Context) {
    enum class VoiceState { IDLE, LISTENING, UNAVAILABLE }

    var onResult: ((String) -> Unit)? = null
    var onState: ((VoiceState, String) -> Unit)? = null
    var onTurnComplete: (() -> Unit)? = null

    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeech = ""
    private var replyVoice = true
    private var turnActive = false

    fun setVoiceReplies(on: Boolean) {
        replyVoice = on
        if (!on) {
            stopSpeaking()
            completeTurn()
        }
    }

    fun startListening() {
        main.post {
            turnActive = true
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                onState?.invoke(VoiceState.UNAVAILABLE, "Speech recognition is not available on this phone.")
                completeTurn()
                return@post
            }
            try {
                recognizer?.destroy()
                recognizer = SpeechRecognizer.createSpeechRecognizer(context).apply {
                    setRecognitionListener(object : RecognitionListener {
                        override fun onReadyForSpeech(params: Bundle?) {
                            onState?.invoke(VoiceState.LISTENING, "Listening…")
                        }
                        override fun onBeginningOfSpeech() = Unit
                        override fun onRmsChanged(rmsdB: Float) = Unit
                        override fun onBufferReceived(buffer: ByteArray?) = Unit
                        override fun onEndOfSpeech() {
                            onState?.invoke(VoiceState.IDLE, "Processing speech…")
                        }
                        override fun onEvent(eventType: Int, params: Bundle?) = Unit

                        override fun onError(error: Int) {
                            onState?.invoke(VoiceState.IDLE, speechError(error))
                            completeTurn()
                        }

                        override fun onPartialResults(partialResults: Bundle?) = Unit
                        override fun onResults(results: Bundle?) {
                            val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            val text = list?.firstOrNull()?.trim().orEmpty()
                            onState?.invoke(VoiceState.IDLE, "")
                            if (text.isNotEmpty()) {
                                try {
                                    onResult?.invoke(text)
                                } catch (_: Exception) {
                                    completeTurn()
                                }
                                if (!replyVoice) completeTurn()
                            } else {
                                completeTurn()
                            }
                        }
                    })
                }
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                onState?.invoke(VoiceState.LISTENING, "Listening…")
                recognizer?.startListening(intent)
            } catch (err: Exception) {
                onState?.invoke(VoiceState.UNAVAILABLE, "Speech input failed: ${err.message}")
                completeTurn()
            }
        }
    }

    fun stopListening() {
        main.post {
            try {
                recognizer?.cancel()
                recognizer?.destroy()
            } catch (_: Exception) {
                /* recognizer may already be closed */
            }
            recognizer = null
            onState?.invoke(VoiceState.IDLE, "")
            completeTurn()
        }
    }

    private fun speechError(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "I did not catch that. Try again."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is not granted. Open Settings to grant it."
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Speech recognition needs a network connection."
        SpeechRecognizer.ERROR_AUDIO -> "Android could not read the microphone."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Speech recognition is busy. Try again."
        else -> "Speech input failed (code $code)."
    }

    fun speak(text: String) {
        if (!replyVoice || text.isBlank()) {
            completeTurn()
            return
        }
        main.post {
            pendingSpeech = text.take(1200)
            if (tts == null) {
                tts = TextToSpeech(context) { status ->
                    main.post {
                        ttsReady = status == TextToSpeech.SUCCESS
                        if (ttsReady) {
                            try {
                                tts?.language = Locale.getDefault()
                                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                                    override fun onStart(utteranceId: String?) = Unit
                                    override fun onDone(utteranceId: String?) {
                                        main.post { completeTurn() }
                                    }
                                    override fun onError(utteranceId: String?) {
                                        main.post { completeTurn() }
                                    }
                                })
                            } catch (_: Exception) {
                                /* retain system voice defaults */
                            }
                            flushSpeech()
                        } else {
                            pendingSpeech = ""
                            completeTurn()
                        }
                    }
                }
            } else {
                flushSpeech()
            }
        }
    }

    private fun flushSpeech() {
        if (!ttsReady || pendingSpeech.isBlank()) return
        val text = pendingSpeech
        pendingSpeech = ""
        try {
            val result = tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "victor-${System.currentTimeMillis()}")
            if (result == TextToSpeech.ERROR) completeTurn()
        } catch (_: Exception) {
            completeTurn()
        }
    }

    private fun completeTurn() {
        main.post {
            if (!turnActive) return@post
            turnActive = false
            onTurnComplete?.invoke()
        }
    }

    fun stopSpeaking() {
        try {
            tts?.stop()
        } catch (_: Exception) {
            /* ignore */
        }
        pendingSpeech = ""
    }

    fun shutdown() {
        try { recognizer?.destroy() } catch (_: Exception) { }
        try { tts?.stop(); tts?.shutdown() } catch (_: Exception) { }
        recognizer = null
        tts = null
        ttsReady = false
        pendingSpeech = ""
        turnActive = false
    }
}
