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
import java.util.Locale

/**
 * In-app voice for Victor: Android speech recognition for input and Android
 * text-to-speech for replies.
 *
 * The microphone works only while the user holds the Speak button in the
 * Victor screen. There is no background wake word in Release 2.
 */
class VoiceController(private val context: Context) {
    enum class VoiceState { IDLE, LISTENING, UNAVAILABLE }

    var onResult: ((String) -> Unit)? = null
    var onState: ((VoiceState, String) -> Unit)? = null

    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var replyVoice = true

    fun setVoiceReplies(on: Boolean) {
        replyVoice = on
        if (!on) stopSpeaking()
    }

    fun startListening() {
        main.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                onState?.invoke(VoiceState.UNAVAILABLE, "Speech recognition is not available on this phone.")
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
                        override fun onEndOfSpeech() = Unit
                        override fun onEvent(eventType: Int, params: Bundle?) = Unit

                        override fun onError(error: Int) {
                            onState?.invoke(VoiceState.IDLE, speechError(error))
                        }

                        override fun onPartialResults(partialResults: Bundle?) = Unit
                        override fun onResults(results: Bundle?) {
                            val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            val text = list?.firstOrNull()?.trim().orEmpty()
                            onState?.invoke(VoiceState.IDLE, "")
                            if (text.isNotEmpty()) onResult?.invoke(text)
                        }
                    })
                }
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                onState?.invoke(VoiceState.LISTENING, "Listening…")
                recognizer?.startListening(intent)
            } catch (err: Exception) {
                onState?.invoke(VoiceState.UNAVAILABLE, "Speech input failed: ${err.message}")
            }
        }
    }

    fun stopListening() {
        main.post {
            try {
                recognizer?.stopListening()
            } catch (_: Exception) {
                /* ignore */
            }
            onState?.invoke(VoiceState.IDLE, "")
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
        if (!replyVoice || text.isBlank()) return
        main.post {
            if (tts == null) {
                tts = TextToSpeech(context) { status ->
                    ttsReady = status == TextToSpeech.SUCCESS
                    if (ttsReady) {
                        try {
                            tts?.language = Locale.getDefault()
                        } catch (_: Exception) {
                            /* keep the default language */
                        }
                    }
                }
            }
            if (ttsReady) {
                try {
                    tts?.speak(text.take(400), TextToSpeech.QUEUE_FLUSH, null, "victor")
                } catch (_: Exception) {
                    /* speaking is optional */
                }
            }
        }
    }

    fun stopSpeaking() {
        try {
            tts?.stop()
        } catch (_: Exception) {
            /* ignore */
        }
    }

    fun shutdown() {
        try {
            recognizer?.destroy()
        } catch (_: Exception) {
            /* ignore */
        }
        try {
            tts?.shutdown()
        } catch (_: Exception) {
            /* ignore */
        }
        recognizer = null
        tts = null
    }
}
