package com.readest.native_tts

import android.Manifest
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.app.Activity
import android.content.Context
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginResult
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.*
import java.net.URL

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import java.io.File

data class TTSVoiceData(
    val id: String,
    val name: String,
    val lang: String,
    val disabled: Boolean = false
)

data class TTSMessageEvent(
    val code: String, // 'boundary' | 'error' | 'end'
    val message: String? = null,
    val mark: String? = null
)

@InvokeArg
class SpeakArgs(
    val text: String? = "",
    val preload: Boolean? = false
)

@InvokeArg
class SetRateArgs(
    val rate: Float? = 1.0f
)

@InvokeArg
class SetPitchArgs(
    val pitch: Float? = 1.0f
)

@InvokeArg
class SetVoiceArgs(
    val voice: String? = null
)

@InvokeArg
class UpdateMediaSessionMetadataArgs {
  var sessionId: String? = null
  var title: String? = null
  var artist: String? = null
  var album: String? = null
  var artwork: String? = null
}

@InvokeArg
class UpdateMediaSessionStateArgs {
  var sessionId: String? = null
  var playing: Boolean? = null
  var position: Int? = null // in milliseconds
  var duration: Int? = null // in milliseconds
  var canHighlightPassage: Boolean? = null
  var nativePlayout: Boolean? = null
}

@InvokeArg
class UpdateMediaLibraryArgs {
  var booksJson: String? = null
}

@InvokeArg
class SetMediaSessionActiveArgs {
  var active: Boolean? = null
  var sessionId: String? = null
  var ownsAudioFocus: Boolean? = null
  var notificationTitle: String? = null
  var notificationText: String? = null
  var foregroundServiceTitle: String? = null
  var foregroundServiceText: String? = null
  var bookHash: String? = null
  var bookTitle: String? = null
  var bookAuthor: String? = null
}

@InvokeArg
class PlayoutControlArgs {
    var action: String? = null
    var rate: Double? = null
    var path: String? = null
    var positionMs: Double? = null
    // Byte window [start, end) of `path` to play as the whole track.
    var start: Long? = null
    var end: Long? = null
    // set-loop: the A-B span, in ms of the file named by `path` (and its
    // byte window `start`/`end`, as it was loaded or queued).
    var loopStartMs: Double? = null
    var loopEndMs: Double? = null
}

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "postNotification")
  ]
)
class NativeTTSPlugin(private val activity: Activity) : Plugin(activity) {
    
    companion object {
        private const val TAG = "NativeTTSPlugin"
        private const val CHANNEL_NAME = "tts_events"
        private const val IDLE_TIMEOUT_MS = 30L * 60 * 1000 // 30 minutes
        // Longest sleep between A-B repeat checks.
        private const val LOOP_CHECK_MAX_MS = 200L
        // How an error in the file itself starts, for the player UI
        // (NativeAudiobookClock.ts): playing it again won't help.
        private const val UNDECODABLE = "Undecodable audio: "
        var NOTIFICATION_TITLE = "Read Aloud"
        var NOTIFICATION_TEXT = "Ready to read aloud"
        var FOREGROUND_SERVICE_TITLE = "Read Aloud"
        var FOREGROUND_SERVICE_TEXT = "Ready to read aloud"
    }

    private var textToSpeech: TextToSpeech? = null
    private var isInitialized = AtomicBoolean(false)
    private var isPaused = AtomicBoolean(false)
    private var isSpeaking = AtomicBoolean(false)
    private var currentRate = AtomicReference<Float>(1.0f)
    // null = never set by the app, so the engine keeps the user's system default pitch
    private var currentPitch = AtomicReference<Float?>(null)
    
    // Continuous local-file playback for EPUB Media Overlays and paired
    // audiobooks. The WebView cannot expose Android app-private files as a
    // seekable Blob without first reading the whole file into memory; ExoPlayer
    // can seek and stream the original file path directly.
    private var playoutPlayer: ExoPlayer? = null
    private var playoutSession = 0
    private var playoutCurrentIndex = -1
    // The item the playlist ended on, kept for position reads: JS may have
    // missed every event that told it the player got there.
    private var playoutEndedIndex = -1
    private var playoutRate = 1.0f
    // What each playlist item plays, by index: the loaded file, then any file
    // queued after it. JS owns advancing through the book, but it can be
    // suspended under screen lock while this player keeps going, so the next
    // section's file is queued here and played without it (#7193).
    private val playoutLoadedKeys = mutableListOf<String>()
    // A-B repeat inside one file, kept here rather than in JS: once the screen
    // has been off for a few minutes the WebView's timers fire about once a
    // minute, so the JS check for the end of B came far too late and playback
    // read on past it. The loop belongs to the playlist item it was set on
    // (by key), so it lies dormant while another file plays.
    private var playoutLoopKey: String? = null
    private var playoutLoopStartMs = 0L
    private var playoutLoopEndMs = 0L
    // Whether playback is heading for B's end: the playhead was last seen on
    // the loop's file before B's end, and has only played on since. Playing
    // on past B loops back even when no check fell inside a span shorter than
    // the check interval; a seek or load that lands past B never does.
    private var playoutLoopPending = false
    private val playoutLoopHandler = Handler(Looper.getMainLooper())
    private val playoutLoopTick = object : Runnable {
        override fun run() {
            playoutLoopHandler.removeCallbacks(this)
            // Idle while paused; onIsPlayingChanged starts it again.
            if (playoutLoopKey == null || playoutPlayer?.isPlaying != true) return
            playoutLoopHandler.postDelayed(this, checkPlayoutLoop())
        }
    }
    private val playoutListener = object : Player.Listener {
        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int,
        ) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK ||
                reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) {
                playoutLoopPending = beforePlayoutLoopEnd(newPosition.mediaItemIndex, newPosition.positionMs)
            }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (isPlaying && playoutLoopKey != null) playoutLoopTick.run()
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            // ExoPlayer raises no error for a file without an audio track it can
            // play: it ends at once, or counts the time in silence, and the book
            // was marked as finished (#9511). The tracks are known by then.
            val player = playoutPlayer
            if ((playbackState == Player.STATE_READY || playbackState == Player.STATE_ENDED) &&
                playoutCurrentIndex >= 0 && player != null &&
                !player.currentTracks.isTypeSelected(C.TRACK_TYPE_AUDIO)) {
                Log.e(TAG, "Native narration has no audio track to play")
                playoutLoadedKeys.clear()
                playoutCurrentIndex = -1
                // Or a resume still on its way would count on in silence
                player.stop()
                emitPlayoutEvent("error", 0, message = "${UNDECODABLE}no audio track")
                return
            }
            // The loop end was the file's very end and the file got there
            // between checks: back to A instead of ending.
            if (playbackState == Player.STATE_ENDED && playoutCurrentIndex >= 0 &&
                playoutLoopPending && playoutLoopItem(playoutCurrentIndex)) {
                loopPlayoutBack(playoutCurrentIndex)
                return
            }
            if (playbackState == Player.STATE_ENDED && playoutCurrentIndex >= 0) {
                Log.d(TAG, "Narration playlist ended at item $playoutCurrentIndex")
                playoutEndedIndex = playoutCurrentIndex
                playoutCurrentIndex = -1
                emitPlayoutEvent("ended", 0)
            }
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            // Only a file playing out into the queued one; loads and seeks set
            // the index themselves.
            if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || playoutCurrentIndex < 0) return
            val previous = playoutCurrentIndex
            // Same as at STATE_ENDED, with a next file queued.
            if (playoutLoopPending && playoutLoopItem(previous)) {
                loopPlayoutBack(previous)
                return
            }
            playoutCurrentIndex = playoutPlayer?.currentMediaItemIndex ?: return
            // Rolled into the loop's file from its start: heading for B.
            playoutLoopPending = beforePlayoutLoopEnd(playoutCurrentIndex, 0L)
            Log.d(TAG, "Narration rolled from item $previous into item $playoutCurrentIndex")
            emitPlayoutEvent("item-ended", previous)
        }

        override fun onPlayerError(error: PlaybackException) {
            // The failed item can't play again by seeking; the next load of the
            // same file must prepare it afresh.
            playoutLoadedKeys.clear()
            if (playoutCurrentIndex < 0) return
            Log.e(TAG, "Native narration playback failed", error)
            playoutCurrentIndex = -1
            val undecodable = when (error.errorCode) {
                PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
                PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
                PlaybackException.ERROR_CODE_DECODING_FAILED,
                PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
                PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED -> UNDECODABLE
                else -> ""
            }
            emitPlayoutEvent("error", 0, message = undecodable + error.errorCodeName)
        }
    }

    private val eventChannels = ConcurrentHashMap<String, Channel<TTSMessageEvent>>()
    private val speakingJobs = ConcurrentHashMap<String, Job>()
    private val coroutineScope = CoroutineScope(Dispatchers.Main + SupervisorJob())

    private val idleHandler = Handler(Looper.getMainLooper())
    private val idleShutdownRunnable = Runnable {
        Log.d(TAG, "Idle timeout reached, shutting down TTS engine to save battery")
        shutdownTTSEngine()
    }

    @Command
    fun init(invoke: Invoke) {
        cancelIdleTimer()
        coroutineScope.launch {
            try {
                val success = initializeTTS()
                val result = JSObject().apply {
                    put("success", success)
                }
                invoke.resolve(result)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to initialize TTS", e)
                invoke.reject("Failed to initialize TTS: ${e.message}")
            }
        }
    }
    
    private suspend fun initializeTTS(): Boolean = suspendCancellableCoroutine { continuation ->
        try {
            val preferredEngine = Settings.Secure.getString(
                activity.contentResolver,
                Settings.Secure.TTS_DEFAULT_SYNTH
            )
            textToSpeech = TextToSpeech(activity, { status ->
                when (status) {
                    TextToSpeech.SUCCESS -> {
                        setupTTSListener()
                        isInitialized.set(true)
                        @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
                        continuation.resume(true) {}
                    }
                    else -> {
                        Log.e(TAG, "TTS initialization failed with status: $status")
                        @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
                        continuation.resume(false) {}
                    }
                }
            }, preferredEngine)
        } catch (e: Exception) {
            Log.e(TAG, "Exception during TTS initialization", e)
            @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
            continuation.resume(false) {}
        }
    }
    
    private fun setupTTSListener() {
        textToSpeech?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                utteranceId?.let { id ->
                    isSpeaking.set(true)
                    sendEvent(id, TTSMessageEvent("boundary", "start"))
                }
            }
            
            override fun onDone(utteranceId: String?) {
                utteranceId?.let { id ->
                    isSpeaking.set(false)
                    sendEvent(id, TTSMessageEvent("end"))
                    closeEventChannel(id)
                }
            }

            @Deprecated("deprecated in API level 21")
            override fun onError(utteranceId: String?) {
                utteranceId?.let { id ->
                    isSpeaking.set(false)
                    sendEvent(id, TTSMessageEvent("error", "TTS playback error"))
                    closeEventChannel(id)
                }
            }
            
            override fun onError(utteranceId: String?, errorCode: Int) {
                utteranceId?.let { id ->
                    isSpeaking.set(false)
                    sendEvent(id, TTSMessageEvent("error", "TTS playback error:$errorCode"))
                    closeEventChannel(id)
                }
            }
            
            override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
                utteranceId?.let { id ->
                    sendEvent(id, TTSMessageEvent("boundary", "range", "pos:$start-$end"))
                }
            }
        })
    }
    
    @Command
    fun speak(invoke: Invoke) {
        cancelIdleTimer()

        val args = invoke.parseArgs(SpeakArgs::class.java)
        val text = args.text ?: ""

        if (text.isEmpty()) {
            invoke.reject("Text cannot be empty")
            return
        }

        val utteranceId = UUID.randomUUID().toString()

        coroutineScope.launch {
            try {
                // Re-initialize TTS engine if it was shut down by the idle timer
                if (!isInitialized.get()) {
                    val success = initializeTTS()
                    if (!success) {
                        invoke.reject("Failed to re-initialize TTS engine")
                        return@launch
                    }
                    Log.d(TAG, "TTS engine re-initialized after idle shutdown")
                }

                val eventChannel = Channel<TTSMessageEvent>(Channel.UNLIMITED)
                eventChannels[utteranceId] = eventChannel

                val speakJob = launch {
                    speakText(text, utteranceId, args.preload ?: false)
                }
                speakingJobs[utteranceId] = speakJob

                val result = JSObject().apply {
                    put("utteranceId", utteranceId)
                }
                invoke.resolve(result)

                // Start sending events to the frontend
                startEventStream(utteranceId)

            } catch (e: Exception) {
                Log.e(TAG, "Failed to start speaking", e)
                invoke.reject("Failed to start speaking: ${e.message}")
            }
        }
    }
    
    private suspend fun speakText(text: String, utteranceId: String, preload: Boolean) {
        withContext(Dispatchers.Main) {
            try {
                textToSpeech?.apply {
                    setSpeechRate(currentRate.get())
                    currentPitch.get()?.let { setPitch(it) }
                }
                
                val params = Bundle().apply {
                    putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId)
                }
                
                val result = textToSpeech?.speak(
                    text,
                    if (preload) TextToSpeech.QUEUE_ADD else TextToSpeech.QUEUE_FLUSH,
                    params,
                    utteranceId
                )
                
                if (result != TextToSpeech.SUCCESS) {
                    sendEvent(utteranceId, TTSMessageEvent("error", "Failed to start speech"))
                }
            } catch (e: Exception) {
                sendEvent(utteranceId, TTSMessageEvent("error", "Exception during speech: ${e.message}"))
            }
        }
    }
    
    private fun startEventStream(utteranceId: String) {
        coroutineScope.launch {
            val channel = eventChannels[utteranceId] ?: return@launch
            try {
                for (event in channel) {
                    val eventData = JSObject().apply {
                        put("utteranceId", utteranceId)
                        put("code", event.code)
                        event.message?.let { put("message", it) }
                        event.mark?.let { put("mark", it) }
                    }
                    trigger(CHANNEL_NAME, eventData)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Error in event stream for $utteranceId", e)
            }
        }
    }
    
    private fun sendEvent(utteranceId: String, event: TTSMessageEvent) {
        coroutineScope.launch {
            eventChannels[utteranceId]?.trySend(event)
        }
    }
    
    private fun closeEventChannel(utteranceId: String) {
        coroutineScope.launch {
            eventChannels[utteranceId]?.close()
            eventChannels.remove(utteranceId)
            speakingJobs[utteranceId]?.cancel()
            speakingJobs.remove(utteranceId)
        }
    }
    
    @Command
    fun pause(invoke: Invoke) {
        try {
            if (textToSpeech?.stop() == TextToSpeech.SUCCESS) {
                isPaused.set(true)
                startIdleTimer()
                invoke.resolve()
            } else {
                invoke.reject("Failed to pause TTS")
            }
        } catch (e: Exception) {
            invoke.reject("Exception while pausing: ${e.message}")
        }
    }
    
    @Command
    fun resume(invoke: Invoke) {
        cancelIdleTimer()
        try {
            isPaused.set(false)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Exception while resuming: ${e.message}")
        }
    }
    
    @Command
    fun stop(invoke: Invoke) {
        try {
            if (textToSpeech?.stop() == TextToSpeech.SUCCESS) {
                isSpeaking.set(false)
                isPaused.set(false)
                speakingJobs.values.forEach { it.cancel() }
                eventChannels.values.forEach { it.close() }
                speakingJobs.clear()
                eventChannels.clear()
                startIdleTimer()

                invoke.resolve()
            } else {
                invoke.reject("Failed to stop TTS")
            }
        } catch (e: Exception) {
            invoke.reject("Exception while stopping: ${e.message}")
        }
    }
    
    @Command
    fun set_rate(invoke: Invoke) {
        val args = invoke.parseArgs(SetRateArgs::class.java)
        try {
            currentRate.set(args.rate)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Exception setting rate: ${e.message}")
        }
    }
    
    @Command
    fun set_pitch(invoke: Invoke) {
        val args = invoke.parseArgs(SetPitchArgs::class.java)
        try {
            currentPitch.set(args.pitch)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Exception setting pitch: ${e.message}")
        }
    }

    @Command
    fun set_voice(invoke: Invoke) {
        val args = invoke.parseArgs(SetVoiceArgs::class.java)
        coroutineScope.launch {
            try {
                if (!isInitialized.get()) {
                    initializeTTS()
                }
                val voices = textToSpeech?.voices
                val targetVoice = voices?.find { voice ->
                    val languageTag = voice.locale.toLanguageTag()
                    voice.name == args.voice || (languageTag.contains(voice.name) && languageTag == args.voice)
                }

                if (targetVoice != null) {
                    val result = textToSpeech?.setVoice(targetVoice)
                    if (result == TextToSpeech.SUCCESS) {
                        invoke.resolve()
                    } else {
                        invoke.reject("Failed to set voice: ${args.voice}")
                    }
                } else {
                    invoke.reject("Voice not found: ${args.voice}")
                }
            } catch (e: Exception) {
                invoke.reject("Exception setting voice: ${e.message}")
            }
        }
    }
    
    @Command
    fun get_all_voices(invoke: Invoke) {
        coroutineScope.launch {
            try {
                if (!isInitialized.get()) {
                    initializeTTS()
                }
                val voices = textToSpeech?.voices?.map { voice ->
                    val voiceName = voice.name
                    val language = voice.locale.toLanguageTag()
                    val (id, name) = if (language.contains(voiceName)) {
                        language to language
                    } else {
                        voiceName to voiceName
                    }
                    JSObject().apply {
                        put("id", id)
                        put("name", name)
                        put("lang", language)
                        put("disabled", false)
                    }
                } ?: emptyList()

                val result = JSObject().apply {
                    put("voices", JSONArray(voices))
                }
                invoke.resolve(result)
            } catch (e: Exception) {
                invoke.reject("Exception getting voices: ${e.message}")
            }
        }
    }

    private suspend fun loadArtworkFromUrl(urlString: String): Bitmap? {
        return withContext(Dispatchers.IO) {
            try {
                when {
                    urlString.startsWith("data:image/") -> {
                        val base64Data = urlString.substringAfter("base64,")
                        val decodedBytes = android.util.Base64.decode(base64Data, android.util.Base64.DEFAULT)
                        BitmapFactory.decodeByteArray(decodedBytes, 0, decodedBytes.size)
                    }
                    urlString.startsWith("http") -> {
                        val url = URL(urlString)
                        val input: java.io.InputStream = url.openStream()
                        BitmapFactory.decodeStream(input)
                    }
                    else -> {
                        val assetPath = urlString.removePrefix("/")
                        val inputStream = activity.assets.open(assetPath)
                        BitmapFactory.decodeStream(inputStream)
                    }
                }
            } catch (e: Exception) {
                null
            }
        }
    }

    @Command
    fun update_media_session_metadata(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateMediaSessionMetadataArgs::class.java)
        val title = args.title ?: ""
        val artist = args.artist ?: ""
        val album = args.album ?: ""

        coroutineScope.launch {
            try {
                val artworkBitmap = args.artwork?.let { loadArtworkFromUrl(it) }
                // In-process update on the running service; never startService()
                // — that throws "app is in background" once backgrounded.
                MediaPlaybackService.pushMetadata(args.sessionId, title, artist, album, artworkBitmap)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("Failed to update metadata: ${e.message}")
            }
        }
    }

    @Command
    fun update_media_session_state(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateMediaSessionStateArgs::class.java)
        val isPlaying = args.playing ?: false

        try {
            // In-process update on the running service; never startService()
            // — that throws "app is in background" once backgrounded. position
            // and duration are null on a bare play/pause flip; the service
            // keeps the last known values so the scrubber does not reset.
            MediaPlaybackService.pushPlaybackState(
                args.sessionId,
                isPlaying,
                args.position?.toLong(),
                args.duration?.toLong(),
                args.canHighlightPassage,
                args.nativePlayout,
            )
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to update playback state: ${e.message}")
        }
    }

    @Command
    fun update_media_library(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateMediaLibraryArgs::class.java)
        try {
            MediaPlaybackService.saveLibrary(activity, args.booksJson ?: "[]")
            // Keep a process-local route from Android Auto selections back to
            // the WebView even while no TTS session is active.
            MediaPlaybackService.setPluginEventTrigger { event, data -> trigger(event, data) }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to update Android Auto library: ${e.message}")
        }
    }

    @Command
    fun set_media_session_active(invoke: Invoke) {
        var args = invoke.parseArgs(SetMediaSessionActiveArgs::class.java)
        val active = args.active ?: true

        args.notificationTitle?.let { NOTIFICATION_TITLE = it }
        args.notificationText?.let { NOTIFICATION_TEXT = it }
        args.foregroundServiceTitle?.let { FOREGROUND_SERVICE_TITLE = it }
        args.foregroundServiceText?.let { FOREGROUND_SERVICE_TEXT = it }

        try {
            if (active) {
                cancelIdleTimer()
                MediaPlaybackService.currentTitle = FOREGROUND_SERVICE_TITLE
                MediaPlaybackService.currentArtist = FOREGROUND_SERVICE_TEXT
                MediaPlaybackService.currentAlbum = args.bookTitle ?: ""
                // Set before the service starts: activateSession reads it to
                // decide whether to take audio focus for this session.
                MediaPlaybackService.ownsAudioFocus = args.ownsAudioFocus ?: true
                // Record ownership before service creation. A late teardown
                // from the prior book must not deactivate this replacement.
                MediaPlaybackService.requestActivation(args.sessionId, args.bookHash)
                MediaPlaybackService.setPluginEventTrigger { event, data -> trigger(event, data) }
                // Persist the book so the Android Auto browse tree can offer a
                // "Resume last book" entry after the process is cold.
                args.bookHash?.let {
                    MediaPlaybackService.saveLastBook(activity, it, args.bookTitle, args.bookAuthor)
                }
                val intent = Intent(activity, MediaPlaybackService::class.java).apply {
                    action = MediaPlaybackService.ACTION_ACTIVATE_SESSION
                }
                Log.d(TAG, "set_media_session_active: startForegroundService")
                ContextCompat.startForegroundService(activity, intent)
            } else {
                // Not stopService: Android Auto may keep the service bound for
                // browsing, in which case stopService would leave the foreground
                // notification and the keep-alive player running.
                // The page deactivates only when Read Aloud stops, never on a
                // pause, so a media key must not start this book again.
                if (MediaPlaybackService.requestDeactivation(args.sessionId)) {
                    MediaPlaybackService.markLastBookStopped(activity)
                }
            }
            invoke.resolve()
        } catch (e: Exception) {
            if (active) {
                MediaPlaybackService.requestDeactivation(args.sessionId)
            }
            invoke.reject("Failed to set media session active state: ${e.message}")
        }
    }

    @Command
    fun playout_control(invoke: Invoke) {
        val args = invoke.parseArgs(PlayoutControlArgs::class.java)
        val action = args.action ?: ""

        activity.runOnUiThread {
            try {
                when (action) {
                    "start-session" -> {
                        cancelIdleTimer()
                        abortPlayout()
                        playoutSession += 1
                        invoke.resolve(JSObject().apply { put("session", playoutSession) })
                    }
                    "end-session" -> {
                        if (playoutCurrentIndex < 0) emitPlayoutEvent("session-end")
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "abort" -> {
                        abortPlayout()
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "pause" -> {
                        playoutPlayer?.pause()
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "resume" -> {
                        playoutPlayer?.play()
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "set-rate" -> {
                        playoutRate = (args.rate ?: 1.0).toFloat()
                        playoutPlayer?.setPlaybackSpeed(playoutRate)
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "load" -> {
                        val path = args.path
                        if (path.isNullOrEmpty()) {
                            invoke.reject("playout load requires path")
                        } else {
                            loadContinuousFile(path, args.positionMs ?: 0.0, args.start, args.end)
                            invoke.resolve(JSObject().apply { put("session", playoutSession) })
                        }
                    }
                    "queue" -> {
                        val path = args.path
                        if (path.isNullOrEmpty()) {
                            invoke.reject("playout queue requires path")
                        } else {
                            queueContinuousFile(path, args.start, args.end)
                            invoke.resolve(JSObject().apply { put("session", playoutSession) })
                        }
                    }
                    // JS sends no files to follow here, only "queue" does: this
                    // takes back the one queued.
                    "set-next" -> {
                        val armed = dropQueuedFiles(args.path?.let { playoutKey(it, args.start, args.end) })
                        invoke.resolve(JSObject().apply {
                            put("session", JSONObject.NULL)
                            put("armed", armed)
                        })
                    }
                    "seek" -> {
                        val player = playoutPlayer
                        player?.seekTo((args.positionMs ?: 0.0).coerceAtLeast(0.0).toLong())
                        // Seeking back into a file that played out makes it current again.
                        if (playoutCurrentIndex < 0 && player?.currentMediaItem != null && playoutLoadedKeys.isNotEmpty()) {
                            playoutCurrentIndex = player.currentMediaItemIndex
                            playoutEndedIndex = -1
                        }
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    "set-loop" -> {
                        val armed = setPlayoutLoop(
                            args.path?.let { playoutKey(it, args.start, args.end) },
                            args.loopStartMs,
                            args.loopEndMs,
                        )
                        invoke.resolve(JSObject().apply {
                            put("session", playoutSession)
                            put("armed", armed)
                        })
                    }
                    "clear-loop" -> {
                        clearPlayoutLoop()
                        invoke.resolve(JSObject().apply { put("session", JSONObject.NULL) })
                    }
                    else -> invoke.reject("Unknown playout action: $action")
                }
            } catch (e: Exception) {
                invoke.reject("Native narration control failed: ${e.message}")
            }
        }
    }

    @Command
    fun playout_position(invoke: Invoke) {
        activity.runOnUiThread {
            val player = playoutPlayer
            invoke.resolve(JSObject().apply {
                put("session", playoutSession)
                put("index", playoutCurrentIndex)
                if (playoutCurrentIndex < 0 && playoutEndedIndex >= 0) put("endedIndex", playoutEndedIndex)
                put("positionMs", player?.currentPosition ?: 0L)
                put("playing", player?.isPlaying ?: false)
            })
        }
    }

    private fun ensurePlayoutPlayer(): ExoPlayer {
        return playoutPlayer ?: ExoPlayer.Builder(activity).build().also { player ->
            player.addListener(playoutListener)
            player.setPlaybackSpeed(playoutRate)
            playoutPlayer = player
            // The same as the "resume" and "pause" actions, for the media
            // service to call while the WebView is frozen (#8141). Each is
            // reported ahead of the Play or Pause the service relays next, a
            // pause with where the audio stopped, so the page's clock neither
            // counts the frozen time as played nor misses what played on.
            MediaPlaybackService.playoutControl = { play ->
                val current = playoutPlayer
                if (play) {
                    current?.play()
                    if (current != null && playoutCurrentIndex >= 0) {
                        emitPlayoutEvent("resumed", playoutCurrentIndex)
                    }
                } else if (current != null) {
                    current.pause()
                    if (playoutCurrentIndex >= 0) {
                        emitPlayoutEvent("paused", playoutCurrentIndex, current.currentPosition)
                    }
                }
            }
        }
    }

    // How a playlist item is named: its path, plus the byte window it plays.
    private fun playoutKey(path: String, start: Long?, end: Long?): String =
        if (start != null && end != null) "$path#$start-$end" else path

    // One file to play: a whole file, or a window of one as its own source.
    private class PlayoutItem(val key: String, val item: MediaItem, val source: MediaSource?)

    @androidx.annotation.OptIn(UnstableApi::class)
    private fun playoutItem(path: String, start: Long?, end: Long?): PlayoutItem {
        // A paired Audiobookshelf audiobook streams its tracks by URL, the
        // same way the iOS playout player already accepts http(s) paths.
        val uri = if (path.startsWith("http://") || path.startsWith("https://")) {
            Uri.parse(path)
        } else {
            val file = File(path)
            require(file.isFile) { "Narration file not found: $path" }
            Uri.fromFile(file)
        }
        // One book file holds many audio entries, so the window is part of
        // what is loaded.
        val window = if (start != null && end != null) start to end else null
        val key = playoutKey(path, start, end)
        val item = MediaItem.fromUri(uri)
        if (window == null) return PlayoutItem(key, item, null)
        // A stored audio entry inside the book's zip: stream its bytes in
        // place rather than copying them out.
        val (from, to) = window
        require(to > from) { "Empty narration window: $from-$to" }
        val file = File(path)
        val factory = DataSource.Factory { FileWindowDataSource(file, from, to - from) }
        return PlayoutItem(key, item, ProgressiveMediaSource.Factory(factory).createMediaSource(item))
    }

    @androidx.annotation.OptIn(UnstableApi::class)
    private fun loadContinuousFile(path: String, positionMs: Double, start: Long?, end: Long?) {
        val next = playoutItem(path, start, end)
        val player = ensurePlayoutPlayer()
        val startMs = positionMs.coerceAtLeast(0.0).toLong()

        val index = playoutLoadedKeys.indexOf(next.key)
        if (index >= 0 && player.currentMediaItem != null) {
            // Already in the playlist: the current file seeks in place, a
            // queued one is jumped to (it may be playing already, if it rolled
            // over just now). The files before it are done with.
            player.seekTo(index, startMs)
            if (index > 0) {
                player.removeMediaItems(0, index)
                repeat(index) { playoutLoadedKeys.removeAt(0) }
            }
        } else {
            if (next.source != null) {
                player.setMediaSource(next.source, startMs)
            } else {
                player.setMediaItem(next.item, startMs)
            }
            player.prepare()
            playoutLoadedKeys.clear()
            playoutLoadedKeys.add(next.key)
        }
        // Loading and resuming are separate operations, matching the web and
        // iOS clocks used by MediaOverlayClient.
        player.pause()
        playoutCurrentIndex = player.currentMediaItemIndex
        playoutEndedIndex = -1
        playoutLoopPending = beforePlayoutLoopEnd(playoutCurrentIndex, startMs)
        emitPlayoutEvent("chunk-start", playoutCurrentIndex)
    }

    // Append a file to play once the last one ends. Only the file it follows
    // is kept: JS queues while that one plays, so the ones before it are done.
    @androidx.annotation.OptIn(UnstableApi::class)
    private fun queueContinuousFile(path: String, start: Long?, end: Long?) {
        val player = playoutPlayer?.takeIf { it.currentMediaItem != null && playoutLoadedKeys.isNotEmpty() }
            ?: throw IllegalStateException("Nothing loaded to queue after")
        val next = playoutItem(path, start, end)
        if (next.key in playoutLoadedKeys) return
        val last = playoutLoadedKeys.lastIndex
        val done = if (playoutCurrentIndex < 0) last else minOf(last, player.currentMediaItemIndex)
        if (done > 0) {
            player.removeMediaItems(0, done)
            repeat(done) { playoutLoadedKeys.removeAt(0) }
            if (playoutCurrentIndex >= 0) playoutCurrentIndex = player.currentMediaItemIndex
            if (playoutEndedIndex >= 0) playoutEndedIndex -= done
        }
        if (next.source != null) player.addMediaSource(next.source) else player.addMediaItem(next.item)
        playoutLoadedKeys.add(next.key)
    }

    // Drop the files queued after `fileKey`, if it is the one now playing:
    // playback may have rolled into the next file since JS last knew. Returns
    // whether it was.
    private fun dropQueuedFiles(fileKey: String?): Boolean {
        val player = playoutPlayer ?: return false
        val index = player.currentMediaItemIndex
        val key = playoutLoadedKeys.getOrNull(index)
        if (key == null || key != fileKey) return false
        player.removeMediaItems(index + 1, player.mediaItemCount)
        playoutLoadedKeys.subList(index + 1, playoutLoadedKeys.size).clear()
        return true
    }

    // Loop [startMs, endMs) of the file `fileKey`, if it is the one now
    // playing: JS takes the span from the file it last knew of, and playback
    // may have rolled into the next file since. Returns whether it is set.
    private fun setPlayoutLoop(fileKey: String?, startMs: Double?, endMs: Double?): Boolean {
        val player = playoutPlayer
        val index = player?.currentMediaItemIndex ?: -1
        val key = playoutLoadedKeys.getOrNull(index)
        if (player == null || key == null || key != fileKey ||
            startMs == null || endMs == null || endMs <= startMs) {
            clearPlayoutLoop()
            return false
        }
        playoutLoopKey = key
        playoutLoopStartMs = startMs.coerceAtLeast(0.0).toLong()
        playoutLoopEndMs = endMs.toLong()
        playoutLoopPending = beforePlayoutLoopEnd(index, player.currentPosition)
        Log.d(TAG, "A-B loop set on item $index: $playoutLoopStartMs-$playoutLoopEndMs ms")
        playoutLoopTick.run()
        return true
    }

    private fun clearPlayoutLoop() {
        playoutLoopKey = null
        playoutLoopHandler.removeCallbacks(playoutLoopTick)
    }

    private fun playoutLoopItem(index: Int): Boolean =
        playoutLoopKey != null && playoutLoadedKeys.getOrNull(index) == playoutLoopKey

    private fun beforePlayoutLoopEnd(index: Int, positionMs: Long): Boolean =
        playoutLoopItem(index) && positionMs < playoutLoopEndMs

    // Jump back to A once the playhead reaches B's end. Returns how long to
    // wait before looking again: until B's end is due, capped so a seek or a
    // rate change is noticed soon.
    private fun checkPlayoutLoop(): Long {
        val player = playoutPlayer ?: return LOOP_CHECK_MAX_MS
        val index = player.currentMediaItemIndex
        if (!player.isPlaying || playoutCurrentIndex < 0) return LOOP_CHECK_MAX_MS
        if (!playoutLoopItem(index)) {
            playoutLoopPending = false
            return LOOP_CHECK_MAX_MS
        }
        val end = PlayoutLoopBounds.effectiveEnd(playoutLoopStartMs, playoutLoopEndMs, player.duration)
        val position = player.currentPosition
        if (position >= end) {
            if (playoutLoopPending) loopPlayoutBack(index)
            return LOOP_CHECK_MAX_MS
        }
        playoutLoopPending = true
        val speed = player.playbackParameters.speed.coerceAtLeast(0.1f)
        return ((end - position) / speed).toLong().coerceIn(5L, LOOP_CHECK_MAX_MS)
    }

    private fun loopPlayoutBack(index: Int) {
        val player = playoutPlayer ?: return
        player.seekTo(index, playoutLoopStartMs)
        playoutLoopPending = true
        playoutCurrentIndex = index
        playoutEndedIndex = -1
        if (!player.playWhenReady) player.play()
        emitPlayoutEvent("loop", index)
    }

    private fun abortPlayout() {
        clearPlayoutLoop()
        playoutCurrentIndex = -1
        playoutEndedIndex = -1
        playoutPlayer?.stop()
        playoutPlayer?.clearMediaItems()
        playoutLoadedKeys.clear()
    }

    private fun emitPlayoutEvent(
        type: String,
        index: Int? = null,
        positionMs: Long? = null,
        message: String? = null,
    ) {
        trigger("playout_events", JSObject().apply {
            put("type", type)
            put("session", playoutSession)
            index?.let { put("index", it) }
            positionMs?.let { put("positionMs", it) }
            message?.let { put("message", it) }
        })
    }
    
    private fun startIdleTimer() {
        idleHandler.removeCallbacks(idleShutdownRunnable)
        idleHandler.postDelayed(idleShutdownRunnable, IDLE_TIMEOUT_MS)
    }

    private fun cancelIdleTimer() {
        idleHandler.removeCallbacks(idleShutdownRunnable)
    }

    private fun shutdownTTSEngine() {
        try {
            abortPlayout()
            MediaPlaybackService.requestDeactivation()

            textToSpeech?.shutdown()
            textToSpeech = null
            isInitialized.set(false)
            isSpeaking.set(false)
            isPaused.set(false)

            speakingJobs.values.forEach { it.cancel() }
            eventChannels.values.forEach { it.close() }
            speakingJobs.clear()
            eventChannels.clear()

            Log.d(TAG, "TTS engine shut down due to idle timeout")
        } catch (e: Exception) {
            Log.e(TAG, "Error during idle TTS shutdown", e)
        }
    }

    fun destroy() {
        try {
            cancelIdleTimer()

            MediaPlaybackService.requestDeactivation()
            MediaPlaybackService.setPluginEventTrigger(null)

            coroutineScope.cancel()
            textToSpeech?.shutdown()
            textToSpeech = null
            isInitialized.set(false)
            eventChannels.values.forEach { it.close() }
            eventChannels.clear()
            speakingJobs.values.forEach { it.cancel() }
            speakingJobs.clear()
            MediaPlaybackService.playoutControl = null
            playoutPlayer?.release()
            playoutPlayer = null

            Log.d(TAG, "Plugin destroyed successfully")
        } catch (e: Exception) {
            Log.e(TAG, "Error during plugin destruction", e)
        }
    }
}
