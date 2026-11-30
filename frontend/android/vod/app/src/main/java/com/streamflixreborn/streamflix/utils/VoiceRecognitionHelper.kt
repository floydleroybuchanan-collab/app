package com.streamflixreborn.streamflix.utils

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import com.streamflixreborn.streamflix.R
import java.util.Locale

/**
 * Voice search.
 *
 * The system voice screen (RecognizerIntent started as an activity) is tried
 * first. On Android TV and Google TV that is the only route that can open the
 * remote control microphone: the remote audio belongs to the system voice app,
 * so an in-app SpeechRecognizer there fails at once with a generic error. The
 * system screen also needs no microphone permission from this app.
 *
 * Only when no system voice screen exists does it fall back to an in-app
 * SpeechRecognizer, which does need RECORD_AUDIO.
 */
class VoiceRecognitionHelper(
    private val fragment: Fragment,
    private val onResult: (String) -> Unit,
    private val onError: (String) -> Unit,
    private val onListeningStateChanged: (Boolean) -> Unit
) {

    private val context = fragment.requireContext()
    private var speechRecognizer: SpeechRecognizer? = null

    var isListening: Boolean = false
        private set

    private val permissionLauncher =
        fragment.registerForActivityResult(ActivityResultContracts.RequestPermission()) { isGranted ->
            if (isGranted) startRecognizer() else {
                onError(context.getString(R.string.voice_error_permission_denied))
            }
        }

    private val voiceScreenLauncher =
        fragment.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            setListening(false)
            // Backing out of the voice screen is not an error.
            if (result.resultCode != Activity.RESULT_OK) return@registerForActivityResult
            val query = result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                ?.firstOrNull { it.isNotBlank() }
                ?.trim()
            if (query.isNullOrEmpty()) onError(context.getString(R.string.voice_error_no_result))
            else onResult(query)
        }

    private fun setListening(listening: Boolean) {
        isListening = listening
        onListeningStateChanged(listening)
    }

    private fun recognizeIntent(): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag())
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_PROMPT, context.getString(R.string.voice_prompt))
    }

    private fun hasVoiceScreen(): Boolean =
        recognizeIntent().resolveActivity(context.packageManager) != null

    fun startWithPermissionCheck() {
        if (isListening) return
        if (hasVoiceScreen()) {
            try {
                setListening(true)
                voiceScreenLauncher.launch(recognizeIntent())
                return
            } catch (error: ActivityNotFoundException) {
                setListening(false)
                Log.w(TAG, "System voice screen vanished; using the in-app recognizer", error)
            } catch (error: SecurityException) {
                setListening(false)
                Log.w(TAG, "System voice screen refused; using the in-app recognizer", error)
            }
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            onError(context.getString(R.string.voice_error_unavailable))
            return
        }
        val permission = Manifest.permission.RECORD_AUDIO
        when {
            ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED ->
                startRecognizer()

            fragment.shouldShowRequestPermissionRationale(permission) -> {
                AlertDialog.Builder(context)
                    .setTitle(context.getString(R.string.voice_permission_title))
                    .setMessage(context.getString(R.string.voice_permission_rationale))
                    .setPositiveButton(android.R.string.ok) { _, _ -> permissionLauncher.launch(permission) }
                    .setNegativeButton(android.R.string.cancel) { _, _ ->
                        onError(context.getString(R.string.voice_error_permission_denied))
                    }
                    .show()
            }

            else -> permissionLauncher.launch(permission)
        }
    }

    /** True when either the system voice screen or an in-app recognizer exists. */
    fun isAvailable(): Boolean = hasVoiceScreen() || SpeechRecognizer.isRecognitionAvailable(context)

    private fun startRecognizer() {
        releaseRecognizer()
        val recognizer = try {
            SpeechRecognizer.createSpeechRecognizer(context)
        } catch (error: Exception) {
            Log.w(TAG, "Could not create a speech recognizer", error)
            onError(context.getString(R.string.voice_error_unavailable))
            return
        }
        speechRecognizer = recognizer
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = setListening(true)
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}

            override fun onError(error: Int) {
                Log.w(TAG, "Speech recognizer error $error")
                releaseRecognizer()
                onError(messageFor(error))
            }

            override fun onResults(results: Bundle?) {
                val query = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull { it.isNotBlank() }?.trim()
                releaseRecognizer()
                if (query.isNullOrEmpty()) onError(context.getString(R.string.voice_error_no_result))
                else onResult(query)
            }

            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        setListening(true)
        try {
            recognizer.startListening(recognizeIntent())
        } catch (error: Exception) {
            Log.w(TAG, "Speech recognizer would not start", error)
            releaseRecognizer()
            onError(context.getString(R.string.voice_error_generic))
        }
    }

    private fun messageFor(error: Int): String = context.getString(
        when (error) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> R.string.voice_error_no_match
            SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> R.string.voice_error_timeout
            SpeechRecognizer.ERROR_AUDIO -> R.string.voice_error_audio
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> R.string.voice_error_permission_denied
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> R.string.voice_error_busy
            else -> R.string.voice_error_generic
        }
    )

    private fun releaseRecognizer() {
        speechRecognizer?.apply {
            try { cancel() } catch (ignored: Exception) {}
            try { destroy() } catch (ignored: Exception) {}
        }
        speechRecognizer = null
        if (isListening) setListening(false)
    }

    fun stopRecognition() = releaseRecognizer()

    private fun languageTag(): String {
        val supported = mapOf(
            "en" to "en-US", "es" to "es-ES", "de" to "de-DE",
            "it" to "it-IT", "ar" to "ar-SA", "fr" to "fr-FR",
        )
        val provider = UserPreferences.currentProvider?.language.orEmpty().lowercase(Locale.ROOT)
        return supported[provider] ?: Locale.getDefault().toLanguageTag()
    }

    private companion object { const val TAG = "VoiceRecognitionHelper" }
}
