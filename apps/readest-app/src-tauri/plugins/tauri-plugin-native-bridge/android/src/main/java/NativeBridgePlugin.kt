package com.readest.native_bridge

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.os.Bundle
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import android.util.Log
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.provider.DocumentsContract
import android.view.View
import android.view.KeyEvent
import android.view.RoundedCorner
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowInsetsController
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.graphics.pdf.PdfRenderer
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.view.PixelCopy
import android.view.Gravity
import android.widget.ImageView
import android.widget.PopupWindow
import android.graphics.drawable.ColorDrawable
import android.webkit.WebView
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.fonts.SystemFonts
import android.graphics.fonts.Font
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.JSObject
import app.tauri.plugin.JSArray
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginHandle
import app.tauri.plugin.PluginManager
import app.tauri.plugin.Invoke
import app.tauri.PermissionState
import org.json.JSONArray
import java.io.*
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.*

private class JpegBuffer : ByteArrayOutputStream() {
    fun toBase64(): String = Base64.encodeToString(buf, 0, count, Base64.NO_WRAP)
}

@InvokeArg
class AuthRequestArgs {
    var authUrl: String? = null
    var callbackUrl: String? = null
}

@InvokeArg
class CopyURIRequestArgs {
    var uri: String? = null
    var dst: String? = null
}

@InvokeArg
class RenderPdfCoverArgs {
    var filePath: String? = null
    var maxLongEdge: Int = 512
}

@InvokeArg
class MulticastLockArgs {
    var acquire: Boolean = false
}

@InvokeArg
class SaveImageToGalleryRequestArgs {
    var srcPath: String? = null
    var fileName: String? = null
    var mimeType: String? = null
    var albumName: String? = null
}

@InvokeArg
class InstallPackageRequestArgs {
    var path: String? = null
}

@InvokeArg
class SetSystemUIVisibilityRequestArgs {
    var visible: Boolean? = false
    var navigationBarVisible: Boolean? = false
    var darkMode: Boolean? = false
    var launchTheme: String? = null
    var launchReady: Boolean? = false
}

@InvokeArg
class InterceptKeysRequestArgs {
    var volumeKeys: Boolean? = null
    var backKey: Boolean? = null
    var pageTurnerKeys: Boolean? = null
    var learnMode: Boolean? = null
}

@InvokeArg
class SetSelectionSuppressedArgs {
    var target: String? = null
    var suppressed: Boolean = false
}

@InvokeArg
class LockScreenOrientationRequestArgs {
    var orientation: String? = null
}

@InvokeArg
class SetScreenBrightnessRequestArgs {
    var brightness: Double? = null // 0.0 to 1.0
}

@InvokeArg
class OpenExternalUrlArgs {
    var url: String? = null
}

@InvokeArg
class ShowLookupPopoverArgs {
    var word: String? = null
}

@InvokeArg
class AnkiReadDeckArgs {
    var deckIds: Array<Long> = emptyArray()
    var withCards: Boolean = false
}

@InvokeArg
class AnkiOutgoingNoteArg {
    var fields: Array<String> = emptyArray()
    var tags: Array<String> = emptyArray()
}

@InvokeArg
class AnkiAddNotesArgs {
    var deckName: String = ""
    var modelId: Long? = null
    var notes: Array<AnkiOutgoingNoteArg> = emptyArray()
}

@InvokeArg
class AnkiTagUpdateArg {
    var id: Long = 0
    var tags: Array<String> = emptyArray()
}

@InvokeArg
class AnkiUpdateTagsArgs {
    var notes: Array<AnkiTagUpdateArg> = emptyArray()
}

@InvokeArg
class AnkiNoteFillArg {
    var id: Long = 0
    var word: String = ""
    var language: String = ""
}

@InvokeArg
class AnkiUpgradeNoteTypeArgs {
    var notes: Array<AnkiNoteFillArg> = emptyArray()
}

@InvokeArg
class AnkiEntryArg {
    var id: Long = 0
    var field: Int = -1
    var entry: String = ""
}

@InvokeArg
class AnkiSetEntriesArgs {
    var notes: Array<AnkiEntryArg> = emptyArray()
}

@InvokeArg
class SetLookupAppArgs {
    var packageName: String? = null
    var className: String? = null
}

@InvokeArg
class FetchProductsRequestArgs {
    val productIds: List<String>? = null
}

@InvokeArg
class PurchaseProductRequestArgs {
    val productId: String? = null
}

// One grid tile. Gson can't deserialize a union, so this holds the fields of
// both kinds: a "book" uses hash..coverPath, a "group" uses id..coverPaths.
@InvokeArg
class UpdateBookshelfWidgetItemArgs {
    var type: String = ""
    var hash: String = ""
    var title: String = ""
    var author: String = ""
    var percent: Int = 0
    var showProgress: Boolean = false
    var coverPath: String = ""
    var id: String = ""
    var groupBy: String = ""
    var value: String = ""
    var coverPaths: List<String> = emptyList()
}

@InvokeArg
class CaptureWebviewRegionArgs {
    var x: Float = 0f
    var y: Float = 0f
    var width: Float = 0f
    var height: Float = 0f
}

@InvokeArg
class UncoverWebviewRegionArgs {
    var token: Int = 0
}

@InvokeArg
class UpdateBookshelfWidgetTtsArgs {
    var active: Boolean = false
    var playing: Boolean = false
}

@InvokeArg
class UpdateBookshelfWidgetRequestArgs {
    var appWidgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID
    var shelfId: String = ""
    var items: List<UpdateBookshelfWidgetItemArgs> = emptyList()
    var sectionTitle: String = ""
    var emptyTitle: String = ""
    // Null when the caller sends no tts object.
    var tts: UpdateBookshelfWidgetTtsArgs? = null
}


@InvokeArg
class UpdateReadingWidgetRequestArgs {
    var appWidgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID
    // Empty means "nothing currently reading".
    var hash: String = ""
    var title: String = ""
    var author: String = ""
    // Numeric value for the progress bar.
    var percent: Int = 0
    var coverPath: String = ""
    // The already-localized text stats to show, in order.
    var stats: List<String> = emptyList()
    var headerText: String = ""
    var emptyTitle: String = ""
    var isEink: Boolean = false
    // Null when the caller sends no tts object.
    var tts: UpdateBookshelfWidgetTtsArgs? = null
}

data class ProductData(
    val id: String,
    val title: String,
    val description: String,
    val price: String,
    val priceCurrencyCode: String?,
    val priceAmountMicros: Long,
    val productType: String
)

data class PurchaseData(
    val productId: String,
    val orderId: String,
    val purchaseToken: String,
    val purchaseDate: String,
    val purchaseState: String,
    val platform: String = "android"
)

interface KeyDownInterceptor {
    fun interceptVolumeKeys(enabled: Boolean)
    fun interceptBackKey(enabled: Boolean)
    fun interceptPageTurnerKeys(enabled: Boolean)
    fun setKeyLearnMode(enabled: Boolean)
}

/**
 * Implemented by MainActivity to keep the WebView transparent on e-ink while
 * the native loading placeholder is active, then stop the placeholder once the
 * first real route has painted.
 */
interface LaunchPlaceholderHost {
    fun setLaunchBackgroundColor(color: Int)
    fun onLaunchContentReady()
}

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.MANAGE_EXTERNAL_STORAGE], alias = "manageStorage"),
    Permission(strings = [AnkiDroidLink.PERMISSION], alias = "anki"),
  ]
)
class NativeBridgePlugin(private val activity: Activity): Plugin(activity) {
    private var nativePaper: NativePaperTurn? = null
    private val implementation = NativeBridge()
    private var webViewRef: WebView? = null
    // A recreated activity still has the intent that launched the app, and one that
    // arrives before load() is handled right away.
    private var launchIntentHandled = false
    private val billingManager by lazy {
        BillingManager(activity)
    }
    // Scope for offloading blocking @Command I/O (file copy, package
    // install, font scan, dictionary lookup) off the plugin command thread.
    // Cancelled in onDestroy so in-flight work can't resolve into — or leak —
    // a dead Activity.
    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var pageCoverToken = 0
    private val pageCovers = mutableMapOf<Int, Pair<PopupWindow, Bitmap>>()

    // Held while the LocalSend service runs so multicast discovery
    // announcements are delivered; most Android devices filter multicast
    // packets without it. Released in onDestroy.
    private var multicastLock: android.net.wifi.WifiManager.MulticastLock? = null

    // The in-app browser presented by `open_web_browser` (#5775); null when closed.
    private var activeWebBrowser: WebBrowserController? = null

    private var sensorManager: SensorManager? = null
    private var ambientLightListening = false
    private var lastEmittedLux: Float = Float.NaN
    private val ambientLightListener = object : SensorEventListener {
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

        override fun onSensorChanged(event: SensorEvent?) {
            val lux = event?.values?.getOrNull(0) ?: return
            // Skip tiny noise so JS hysteresis is not flooded (~SENSOR_DELAY_NORMAL).
            if (!lastEmittedLux.isNaN() && abs(lux - lastEmittedLux) < 0.5f) return
            lastEmittedLux = lux
            val payload = JSObject()
            payload.put("lux", lux.toDouble())
            // Deliberately NOT emitOrQueue: that queue is for one-shot events
            // like shared-intent that must survive until JS registers. This is
            // a continuous stream, so a sample nobody is listening for is
            // worthless and queueing it would grow without bound whenever the
            // sensor outlives the listener (e.g. the WebView renderer dies).
            triggerEvent("ambient-light", payload)
        }
    }

    // Chromium's Web Gamepad API starts a native polling thread as soon as a
    // page observes it (#5693). InputManager is event-driven, so use it only to
    // tell JS when the browser API should be enabled or disabled.
    private var inputManager: InputManager? = null
    private var gamepadConnected = false
    private val gamepadInputListener = object : InputManager.InputDeviceListener {
        override fun onInputDeviceAdded(deviceId: Int) = emitGamepadConnection()
        override fun onInputDeviceRemoved(deviceId: Int) = emitGamepadConnection()
        override fun onInputDeviceChanged(deviceId: Int) = emitGamepadConnection()
    }

    private fun hasConnectedGamepad(): Boolean {
        val inputManager = inputManager ?: return false
        return hasGamepadDevice(inputManager.inputDeviceIds) { deviceId ->
            inputManager.getInputDevice(deviceId)?.let { it.name to it.sources }
        }
    }

    private fun emitGamepadConnection(force: Boolean = false) {
        val connected = hasConnectedGamepad()
        if (!force && connected == gamepadConnected) return
        gamepadConnected = connected
        if (!hasListener(GAMEPAD_CONNECTION_EVENT)) return

        val payload = JSObject().apply { put("connected", connected) }
        triggerEvent(GAMEPAD_CONNECTION_EVENT, payload)
    }

    override fun onDestroy() {
        nativePaper?.dispose(); nativePaper = null
        pageCovers.values.forEach { (popup, bitmap) ->
            popup.dismiss()
            bitmap.recycle()
        }
        pageCovers.clear()
        stopAmbientLightUpdatesInternal()
        inputManager?.unregisterInputDeviceListener(gamepadInputListener)
        inputManager = null
        try {
            multicastLock?.takeIf { it.isHeld }?.release()
        } catch (_: Exception) {
            // Releasing an unheld lock throws on some OEM builds; ignore.
        }
        multicastLock = null
        coverScreen?.close()
        coverScreen = null
        pluginScope.cancel()
        activity.application.unregisterActivityLifecycleCallbacks(lifecycleCallbacks)
        instance = null
        destroyedHandle = handle
    }

    companion object {
        private const val GAMEPAD_CONNECTION_EVENT = "gamepad-connection"
        private const val REQUEST_MANAGE_STORAGE = 1001
        private const val FOLDER_PICKER_REQUEST_CODE = 1002
        private const val FILE_PICKER_REQUEST_CODE = 1003
        var pendingInvoke: Invoke? = null
        private var pendingAuthCallbackTarget: OAuthCallbackTarget? = null
        var pendingFolderPickerInvoke: Invoke? = null
        // A file-picker result can be delivered to a MainActivity that was
        // recreated after the process died behind the system picker (#1217).
        // onActivityResult then fires before Tauri has instantiated this
        // plugin, so the raw Intent is stashed here and drained in load().
        private var pendingFilePickerData: Intent? = null
        private var instance: NativeBridgePlugin? = null
        fun getInstance(): NativeBridgePlugin? = instance
        private var destroyedHandle: PluginHandle? = null

        /**
         * Tauri creates its plugins once per process, but Android can recreate
         * the activity in it (a system font size change, #9019), and this plugin
         * would go on working on the destroyed one. Put a new plugin in its
         * place; Tauri loads it with the new activity's WebView. A [recreated]
         * activity still has the intent the destroyed one handled; a new one
         * brings its own.
         */
        fun replaceDestroyed(activity: Activity, recreated: Boolean) {
            val handle = destroyedHandle ?: return
            destroyedHandle = null
            val plugin = NativeBridgePlugin(activity)
            plugin.launchIntentHandled = recreated
            // A book to open that the destroyed page hadn't taken yet.
            val destroyed = handle.instance as NativeBridgePlugin
            synchronized(destroyed.pendingEventsLock) {
                plugin.pendingEvents.putAll(destroyed.pendingEvents)
            }
            PluginManager.load(null, handle.name, plugin, handle.config)
        }

        /** Asks a running app to publish a just-configured widget's snapshot. */
        fun notifyWidgetConfigured() {
            instance?.triggerEvent("bookshelf-widget-configured", JSObject())
        }

        fun deliverActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
            val plugin = instance
            if (plugin != null) {
                plugin.handleActivityResult(requestCode, resultCode, data)
            } else if (requestCode == FILE_PICKER_REQUEST_CODE &&
                resultCode == Activity.RESULT_OK && data != null) {
                pendingFilePickerData = data
            }
        }
    }

    override fun load(webView: WebView) {
        instance = this
        webViewRef = webView
        webView.setOnTouchListener { _, event ->
            nativePaper?.touch(event)
            penController.onViewTouch(event)
            false
        }
        super.load(webView)
        addPageFileWriter(webView, pluginScope)
        inputManager = activity.getSystemService(Context.INPUT_SERVICE) as? InputManager
        gamepadConnected = hasConnectedGamepad()
        inputManager?.registerInputDeviceListener(gamepadInputListener, null)
        activity.application.registerActivityLifecycleCallbacks(lifecycleCallbacks)
        var buttons = Insets.NONE
        ViewCompat.setOnApplyWindowInsetsListener(activity.findViewById(android.R.id.content)) { view, insets ->
            val current = navigationButtonInsets()
            if (current != buttons) {
                buttons = current
                triggerEvent("navigation-bar-changed", JSObject())
            }
            ViewCompat.onApplyWindowInsets(view, insets)
        }
        if (!launchIntentHandled) handleIntent(activity.intent)
        pendingFilePickerData?.let { data ->
            pendingFilePickerData = null
            emitFilePickerResult(data)
        }
    }

    override fun onNewIntent(intent: Intent) {
        // Before load(), the activity's intent is this one: don't handle it twice.
        launchIntentHandled = true
        handleIntent(intent)
    }

    // Tauri declares Plugin.onResume but never registers the observer that calls it.
    private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityResumed(resumed: Activity) {
            if (resumed === activity) releaseBrightnessOverride()
        }

        override fun onActivityCreated(a: Activity, b: Bundle?) {}
        override fun onActivityStarted(a: Activity) {}
        override fun onActivityPaused(a: Activity) {}
        override fun onActivityStopped(a: Activity) {}
        override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
        override fun onActivityDestroyed(a: Activity) {}
    }

    // The system owns brightness across a background trip: drop our window
    // override on resume and keep whatever brightness the system shows now.
    private fun releaseBrightnessOverride() {
        val layoutParams = activity.window.attributes
        layoutParams.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        activity.window.attributes = layoutParams
    }

    private fun handleIntent(intent: Intent?) {
        if (intent == null) return
        // Not the whole address: a sign-in's answer has the token in it.
        Log.d("NativeBridgePlugin", "Received intent: action=${intent.action} scheme=${intent.data?.scheme}")

        // OAuth callback uses a custom scheme on intent.data and is handled
        // separately from any user-shared content.
        intent.data?.let { uri ->
            if (pendingAuthCallbackTarget?.matches(uri.toString()) == true) {
                val result = JSObject().apply {
                    put("redirectUrl", uri.toString())
                }
                pendingInvoke?.resolve(result)
                pendingInvoke = null
                pendingAuthCallbackTarget = null
                return
            }
        }

        when (intent.action) {
            Intent.ACTION_VIEW -> {
                // "Open with Readest": the OS hands us a single content://
                // (or file://) URI on `intent.data`. Take the persistable
                // permission so we can read it through any subsequent app
                // launch, then forward it to the JS side via the existing
                // shared-intent channel — without this trigger, the URI
                // silently dies in Kotlin and the user just sees the
                // library splash with nothing happening.
                val uri = intent.data ?: return
                tryTakePersistableReadPermission(uri)
                emitSharedIntent("VIEW", listOf(uri))
            }

            Intent.ACTION_SEND -> {
                // System share-sheet → "Send to Readest" (single file).
                // The URI lives on EXTRA_STREAM, not on intent.data, which
                // is why the previous data-only handler never saw share
                // captures at all. Browsers share a page's address as text
                // instead, some with a title in front.
                val file = getExtraStream(intent)
                val address = intent.getStringExtra(Intent.EXTRA_TEXT)?.split(Regex("\\s+"))
                    ?.firstOrNull { it.startsWith("http://") || it.startsWith("https://") }
                val shared = listOfNotNull(file, address?.let(Uri::parse))
                if (shared.isEmpty()) return
                file?.let(::tryTakePersistableReadPermission)
                emitSharedIntent("SEND", shared)
            }

            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = getExtraStreamList(intent)
                if (uris.isEmpty()) return
                uris.forEach { tryTakePersistableReadPermission(it) }
                emitSharedIntent("SEND", uris)
            }
        }
    }

    private fun tryTakePersistableReadPermission(uri: Uri) {
        // Only content:// URIs support persistable permissions; file://
        // URIs are accessible directly and would throw SecurityException
        // here. Skip the call rather than swallow noisy logs.
        if (uri.scheme != "content") return
        try {
            activity.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        } catch (e: SecurityException) {
            Log.w("NativeBridgePlugin", "takePersistableUriPermission failed for $uri: ${e.message}")
        }
    }

    @Suppress("DEPRECATION")
    private fun getExtraStream(intent: Intent): Uri? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
        }
    }

    @Suppress("DEPRECATION")
    private fun getExtraStreamList(intent: Intent): List<Uri> {
        val list: ArrayList<Uri>? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
        return list ?: emptyList()
    }

    // shared-intent events emitted before the JS side has registered its
    // listener via addPluginListener("native-bridge", "shared-intent", ...)
    // would otherwise vanish — the upstream Plugin.trigger() drops events
    // when the per-event listener list is empty. This is exactly what
    // happens on cold launch via "Open with Readest": Android delivers the
    // ACTION_VIEW intent to onCreate / onNewIntent (the WebView is already
    // up but the JS app is mid-hydration), we emit it through triggerEvent
    // immediately, and useAppUrlIngress's addPluginListener call lands a
    // few hundred ms later — too late to receive the now-discarded event.
    //
    // To fix this we queue events whenever no listener is registered, then
    // replay the queue when a registerListener call lands for this event
    // (see overridden registerListener below).
    private val pendingEvents: MutableMap<String, MutableList<JSObject>> = mutableMapOf()
    private val pendingEventsLock = Any()

    private fun emitSharedIntent(action: String, uris: List<Uri>) {
        val payload = JSObject().apply {
            put("action", action)
            val arr = JSArray()
            uris.forEach { arr.put(it.toString()) }
            put("urls", arr)
        }
        emitOrQueue("shared-intent", payload)
    }

    private fun emitOrQueue(eventName: String, payload: JSObject) {
        if (hasListener(eventName)) {
            triggerEvent(eventName, payload)
        } else {
            synchronized(pendingEventsLock) {
                val list = pendingEvents.getOrPut(eventName) { mutableListOf() }
                list.add(payload)
            }
            Log.d("NativeBridgePlugin", "Queued $eventName payload (no listener yet); pending size=${pendingEvents[eventName]?.size}")
        }
    }

    override fun registerListener(invoke: Invoke) {
        super.registerListener(invoke)
        // After super.registerListener, the listener is now wired up.
        // Drain any queued events for the same name so the JS side gets
        // events that were emitted between native start and listener
        // registration.
        // The event name lives on the invoke args, not directly accessible
        // post-resolve; instead, drain every queued bucket whose key has a
        // listener now. Cheap because there's at most one or two events.
        val toReplay = mutableListOf<Pair<String, JSObject>>()
        synchronized(pendingEventsLock) {
            val toRemove = mutableListOf<String>()
            for ((event, list) in pendingEvents) {
                if (hasListener(event)) {
                    list.forEach { toReplay.add(event to it) }
                    toRemove.add(event)
                }
            }
            toRemove.forEach { pendingEvents.remove(it) }
        }
        if (toReplay.isNotEmpty()) {
            Log.d("NativeBridgePlugin", "Replaying ${toReplay.size} queued event(s) after registerListener")
            for ((event, payload) in toReplay) {
                triggerEvent(event, payload)
            }
        }
        if (hasListener(GAMEPAD_CONNECTION_EVENT)) {
            // registerListener can race both initial app hydration and device
            // changes. Re-query instead of trusting the cached value so an
            // already-connected controller is always reported immediately.
            emitGamepadConnection(force = true)
        }
    }

    @Command
    fun auth_with_custom_tab(invoke: Invoke) {
        val args = invoke.parseArgs(AuthRequestArgs::class.java)
        val callbackTarget = args.callbackUrl?.let(OAuthCallbackTarget::parse)
        if (callbackTarget == null) {
            invoke.reject("Invalid OAuth callback URL")
            return
        }
        val uri = Uri.parse(args.authUrl)

        val customTabsIntent = CustomTabsIntent.Builder().build()
        customTabsIntent.intent.flags = Intent.FLAG_ACTIVITY_NO_HISTORY

        Log.d("NativeBridgePlugin", "Launching OAuth URL: ${args.authUrl}")
        pendingInvoke = invoke
        pendingAuthCallbackTarget = callbackTarget
        customTabsIntent.launchUrl(activity, uri)
    }

    @Command
    fun set_multicast_lock(invoke: Invoke) {
        val args = invoke.parseArgs(MulticastLockArgs::class.java)
        try {
            if (args.acquire) {
                if (multicastLock == null) {
                    val wifi = activity.applicationContext
                        .getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager
                    multicastLock = wifi.createMulticastLock("readest-localsend").apply {
                        setReferenceCounted(false)
                    }
                }
                multicastLock?.acquire()
            } else {
                multicastLock?.release()
            }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "multicast lock failed")
        }
    }

    @Command
    fun copy_uri_to_path(invoke: Invoke) {
        val args = invoke.parseArgs(CopyURIRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val uri = Uri.parse(args.uri ?: "")
                    copyUriToFile(activity.contentResolver, uri, File(args.dst ?: ""))
                    r.put("success", true)
                } catch (e: Exception) {
                    r.put("success", false)
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    @Command
    fun render_pdf_cover(invoke: Invoke) {
        val args = invoke.parseArgs(RenderPdfCoverArgs::class.java)
        pluginScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val filePath = args.filePath ?: throw IllegalArgumentException("filePath is required")
                    val maxLongEdge = args.maxLongEdge.takeIf { it > 0 }?.coerceAtMost(512) ?: 512
                    val descriptor = if (filePath.startsWith("content://")) {
                        activity.contentResolver.openFileDescriptor(Uri.parse(filePath), "r")
                            ?: throw IOException("Failed to open PDF content URI")
                    } else {
                        ParcelFileDescriptor.open(File(filePath), ParcelFileDescriptor.MODE_READ_ONLY)
                    }
                    descriptor.use { fd ->
                        PdfRenderer(fd).use { renderer ->
                            if (renderer.pageCount == 0) throw IOException("PDF has no pages")
                            renderer.openPage(0).use { page ->
                                val scale = minOf(
                                    1f,
                                    maxLongEdge.toFloat() / maxOf(page.width, page.height).toFloat(),
                                )
                                val width = maxOf(1, (page.width * scale).roundToInt())
                                val height = maxOf(1, (page.height * scale).roundToInt())
                                val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                                try {
                                    bitmap.eraseColor(Color.WHITE)
                                    page.render(
                                        bitmap,
                                        null,
                                        null,
                                        PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY,
                                    )
                                    val output = JpegBuffer()
                                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 85, output)) {
                                        throw IOException("Failed to encode PDF cover")
                                    }
                                    JSObject().apply {
                                        put("coverBase64", output.toBase64())
                                        put("coverMime", "image/jpeg")
                                    }
                                } finally {
                                    bitmap.recycle()
                                }
                            }
                        }
                    }
                }
                if (isActive) invoke.resolve(result)
            } catch (e: Exception) {
                if (isActive) invoke.reject(e.message ?: "PDF cover rendering failed")
            }
        }
    }

    @Command
    fun save_image_to_gallery(invoke: Invoke) {
        val args = invoke.parseArgs(SaveImageToGalleryRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val srcFile = File(args.srcPath ?: "")
                    if (!srcFile.exists()) {
                        r.put("success", false)
                        r.put("error", "Source file does not exist")
                        return@withContext r
                    }
                    val displayName = args.fileName ?: srcFile.name
                    val mimeType = args.mimeType ?: "image/*"
                    val album = args.albumName ?: "Readest"
                    val resolver = activity.contentResolver

                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, displayName)
                        put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                        // Scoped storage (Android 10+): place the image under the
                        // shared Pictures collection without any storage permission,
                        // and mark it pending until the bytes are fully written.
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            put(
                                MediaStore.Images.Media.RELATIVE_PATH,
                                "${Environment.DIRECTORY_PICTURES}/$album"
                            )
                            put(MediaStore.Images.Media.IS_PENDING, 1)
                        }
                    }
                    val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    } else {
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    }

                    val itemUri = resolver.insert(collection, values)
                    if (itemUri == null) {
                        val error = "MediaStore rejected $displayName ($mimeType) in $album"
                        Log.e("NativeBridge", error)
                        r.put("success", false)
                        r.put("error", error)
                        return@withContext r
                    }

                    resolver.openOutputStream(itemUri).use { output ->
                        if (output == null) {
                            throw IOException("Failed to open output stream")
                        }
                        srcFile.inputStream().use { input -> input.copyTo(output) }
                    }

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val pending = ContentValues().apply {
                            put(MediaStore.Images.Media.IS_PENDING, 0)
                        }
                        resolver.update(itemUri, pending, null, null)
                    }

                    r.put("success", true)
                    r.put("uri", itemUri.toString())
                } catch (e: Exception) {
                    // OEM MediaStore implementations diverge on what they accept, so
                    // the exception is the only thing that identifies a device-specific
                    // failure from a bug report.
                    Log.e("NativeBridge", "Failed to save image to gallery", e)
                    r.put("success", false)
                    r.put("error", "${e.javaClass.simpleName}: ${e.message}")
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    @Command
    fun install_package(invoke: Invoke) {
        val args = invoke.parseArgs(InstallPackageRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val file = File(args.path ?: "")
                    if (file.exists()) {
                        val intent = Intent(Intent.ACTION_VIEW)
                        val apkUri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
                        intent.setDataAndType(apkUri, "application/vnd.android.package-archive")
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        val packageManager = activity.packageManager
                        val resolveInfos = packageManager.queryIntentActivities(intent, 0)
                        for (resolveInfo in resolveInfos) {
                            val packageName = resolveInfo.activityInfo.packageName
                            activity.grantUriPermission(packageName, apkUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        withContext(Dispatchers.Main) { activity.startActivity(intent) }
                        r.put("success", true)
                    } else {
                        r.put("success", false)
                        r.put("error", "File does not exist")
                    }
                } catch (e: Exception) {
                    r.put("success", false)
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    /**
     * The edges the system's navigation buttons cover while shown, whether or not
     * they show now (#9231). None with gesture navigation, whose handle keeps no
     * tappable area, or on a device without a navigation bar.
     */
    private fun navigationButtonInsets(): Insets {
        val insets = ViewCompat.getRootWindowInsets(activity.window.decorView) ?: return Insets.NONE
        val bar = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.navigationBars())
        return when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ->
                Insets.min(bar, insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.tappableElement()))
            // Android 10 has gestures but no tappable insets for a hidden bar.
            Build.VERSION.SDK_INT == Build.VERSION_CODES.Q &&
                Settings.Secure.getInt(activity.contentResolver, "navigation_mode", 0) == 2 -> Insets.NONE
            else -> bar
        }
    }

    @Command
    fun set_system_ui_visibility(invoke: Invoke) {
        val args = invoke.parseArgs(SetSystemUIVisibilityRequestArgs::class.java)
        val host = activity as? LaunchPlaceholderHost
        if (args.launchReady == true) {
            host?.onLaunchContentReady()
            val ret = JSObject()
            ret.put("success", true)
            invoke.resolve(ret)
            return
        }
        val visible = args.visible ?: false
        val showNavigationBar = args.navigationBarVisible == true && navigationButtonInsets() != Insets.NONE
        val isDarkMode = args.darkMode ?: false
        val ret = JSObject()
        try {
            args.launchTheme?.let { LaunchTheme.save(activity, it) }
            // Shows while a reloaded page has not painted yet.
            val bgColor = LaunchTheme.color(isDarkMode)
            if (host != null) {
                host.setLaunchBackgroundColor(bgColor)
            } else {
                webViewRef?.setBackgroundColor(bgColor)
            }
            val window = activity.window
            val decorView = window.decorView
            if (!visible) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    window.attributes.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                @Suppress("DEPRECATION")
                window.setDecorFitsSystemWindows(false)
                val controller = window.insetsController
                if (controller != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    } else {
                        val compatController = WindowCompat.getInsetsController(window, decorView)
                        compatController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    }

                    if (isDarkMode) {
                        controller.setSystemBarsAppearance(
                            0,
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        )
                    } else {
                        controller.setSystemBarsAppearance(
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        )
                    }
                    var hidden = if (visible) WindowInsets.Type.navigationBars() else WindowInsets.Type.systemBars()
                    if (visible) {
                        controller.show(WindowInsets.Type.statusBars())
                    }
                    if (showNavigationBar) {
                        controller.setSystemBarsAppearance(
                            if (isDarkMode) 0 else WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                            WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                        )
                        controller.show(WindowInsets.Type.navigationBars())
                        hidden = hidden and WindowInsets.Type.navigationBars().inv()
                    }
                    controller.hide(hidden)
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val compatController = WindowCompat.getInsetsController(window, decorView)
                compatController.let {
                    it.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    if (!isDarkMode) {
                        it.isAppearanceLightStatusBars = true
                    } else {
                        it.isAppearanceLightStatusBars = false
                    }
                    var hidden = if (visible) WindowInsetsCompat.Type.navigationBars() else WindowInsetsCompat.Type.systemBars()
                    if (visible) {
                        it.show(WindowInsetsCompat.Type.statusBars())
                    }
                    if (showNavigationBar) {
                        it.isAppearanceLightNavigationBars = !isDarkMode
                        it.show(WindowInsetsCompat.Type.navigationBars())
                        hidden = hidden and WindowInsetsCompat.Type.navigationBars().inv()
                    }
                    it.hide(hidden)
                }
            } else {
                @Suppress("DEPRECATION")
                decorView.systemUiVisibility = buildList {
                    add(View.SYSTEM_UI_FLAG_LAYOUT_STABLE)
                    add(View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
                    if (!showNavigationBar) {
                        add(View.SYSTEM_UI_FLAG_HIDE_NAVIGATION)
                    } else if (!isDarkMode) {
                        add(View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
                    }
                    add(View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
                    add(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)

                    if (!visible) {
                        add(View.SYSTEM_UI_FLAG_FULLSCREEN)
                    }
                    if (visible && !isDarkMode) {
                        add(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                    }
                }.reduce { acc, flag -> acc or flag }
            }
            @Suppress("DEPRECATION")
            window.statusBarColor = Color.TRANSPARENT
            @Suppress("DEPRECATION")
            window.navigationBarColor = Color.TRANSPARENT
            if (showNavigationBar && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // The page paints what is behind the buttons in its own colour.
                window.isNavigationBarContrastEnforced = false
            }
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_status_bar_height(invoke: Invoke) {
        val ret = JSObject()
        try {
            val resourceId = activity.resources.getIdentifier("status_bar_height", "dimen", "android")
            val height = if (resourceId > 0) {
                activity.resources.getDimensionPixelSize(resourceId)
            } else {
                0
            }
            ret.put("height", height)
        } catch (e: Exception) {
            ret.put("height", -1)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_sys_fonts_list(invoke: Invoke) {
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val fontList = cachedFontList ?: run {
                        val fonts = scanFonts()
                        cachedFontList = fonts
                        fonts
                    }
                    val fontDict = JSObject()
                    for (fontName in fontList) {
                        fontDict.put(fontName, fontName)
                    }
                    r.put("fonts", fontDict)
                } catch (e: Exception) {
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    // Scanning system fonts walks the font directory and is stable for the
    // process lifetime, so cache it. @Volatile for safe publication across
    // the IO dispatcher threads.
    @Volatile
    private var cachedFontList: List<String>? = null

    private fun scanFonts(): List<String> {
        val fontList = mutableListOf<String>()
        val fontFileList = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val systemFonts = SystemFonts.getAvailableFonts()
            for (font in systemFonts) {
                val file = font.getFile() ?: continue
                if (file.isFile && (file.name.endsWith(".ttf", true) || file.name.endsWith(".otf", true))) {
                    fontFileList.add(file.name)
                }
            }
        } else {
            val fontDirs = listOf("/system/fonts", "/system/font", "/data/fonts")
            for (dirPath in fontDirs) {
                val dir = File(dirPath)
                if (dir.exists() && dir.isDirectory) {
                    dir.listFiles()?.forEach { file ->
                        if (file.isFile && (file.name.endsWith(".ttf", true) || file.name.endsWith(".otf", true))) {
                            fontFileList.add(file.name)
                        }
                    }
                }
            }
        }
        for (fileFileName in fontFileList) {
            val fontName = fileFileName
                .replace(Regex("\\.(ttf|otf)$", RegexOption.IGNORE_CASE), "")
                .trim()
            fontList.add(fontName)
        }
        return fontList
    }

    @Command
    fun intercept_keys(invoke: Invoke) {
        val args = invoke.parseArgs(InterceptKeysRequestArgs::class.java)
        if (activity is KeyDownInterceptor) {
            val interceptor = activity as KeyDownInterceptor
            args.backKey?.let { interceptor.interceptBackKey(it) }
            args.volumeKeys?.let { interceptor.interceptVolumeKeys(it) }
            args.pageTurnerKeys?.let { interceptor.interceptPageTurnerKeys(it) }
            args.learnMode?.let { interceptor.setKeyLearnMode(it) }
        } else {
            Log.e("NativeBridgePlugin", "Activity does not implement KeyDownInterceptor")
        }
        invoke.resolve()
    }

    // Suppress a piece of the OS selection UI. target "menu" (#5427): gate for
    // the system text-selection floating toolbar — MainActivity consults this
    // flag in onWindowStartingActionMode; see SelectionMenuSuppressor. target
    // "gesture" is a no-op here: Android needs no native selection-gesture
    // gate (native-touch forwarding covers instant highlight).
    @Command
    fun set_selection_suppressed(invoke: Invoke) {
        val args = invoke.parseArgs(SetSelectionSuppressedArgs::class.java)
        if (args.target == "menu") {
            SelectionMenuSuppressor.suppressed = args.suppressed
        }
        invoke.resolve()
    }

    @Command
    fun lock_screen_orientation(invoke: Invoke) {
      val args = invoke.parseArgs(LockScreenOrientationRequestArgs::class.java)
      val orientation = args.orientation ?: "auto"
      when (orientation) {
          "portrait" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          "landscape" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
          "auto" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER
          else -> {
              invoke.reject("Invalid orientation mode")
              return
          }
      }
      invoke.resolve()
    }

    @Command
    fun get_safe_area_insets(invoke: Invoke) {
        val ret = JSObject()
        try {
            val rootView = activity.findViewById<View>(android.R.id.content)
            val windowInsets = androidx.core.view.ViewCompat.getRootWindowInsets(rootView)

            if (windowInsets != null) {
                val insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.displayCutout()
                )
                val density = activity.resources.displayMetrics.density
                ret.put("top", insets.top / density)
                ret.put("right", insets.right / density)
                ret.put("bottom", insets.bottom / density)
                ret.put("left", insets.left / density)
                // Rounded screen corners are not part of the cutout insets; report
                // the bottom radius so the reader footer can keep clear of the curve.
                var bottomCornerRadius = 0
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val platformInsets = rootView.rootWindowInsets
                    val left = platformInsets?.getRoundedCorner(RoundedCorner.POSITION_BOTTOM_LEFT)?.radius ?: 0
                    val right = platformInsets?.getRoundedCorner(RoundedCorner.POSITION_BOTTOM_RIGHT)?.radius ?: 0
                    bottomCornerRadius = maxOf(left, right)
                }
                ret.put("bottomCornerRadius", bottomCornerRadius / density)
                val buttons = navigationButtonInsets()
                if (buttons != Insets.NONE) {
                    ret.put("navigationBar", JSObject().apply {
                        put("right", buttons.right / density)
                        put("bottom", buttons.bottom / density)
                        put("left", buttons.left / density)
                    })
                }
            } else {
                ret.put("top", 0)
                ret.put("right", 0)
                ret.put("bottom", 0)
                ret.put("left", 0)
            }
        } catch (e: Exception) {
            ret.put("error", e.message)
            ret.put("top", 0)
            ret.put("right", 0)
            ret.put("bottom", 0)
            ret.put("left", 0)
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_screen_brightness(invoke: Invoke) {
        val ret = JSObject()
        try {
            val window = activity.window
            val layoutParams = window.attributes
            val brightness = layoutParams.screenBrightness

            if (brightness >= 0.0f) {
                ret.put("brightness", brightness.toDouble())
            } else {
                val systemBrightness = Settings.System.getInt(
                    activity.contentResolver,
                    Settings.System.SCREEN_BRIGHTNESS
                )
                ret.put("brightness", systemBrightness / 255.0)
            }
        } catch (e: Exception) {
            ret.put("error", e.message)
            ret.put("brightness", -1.0)
        }
        invoke.resolve(ret)
    }

    @Command
    fun set_screen_brightness(invoke: Invoke) {
        val args = invoke.parseArgs(SetScreenBrightnessRequestArgs::class.java)
        val ret = JSObject()
        try {
            val brightness = args.brightness?.toFloat()
            val layoutParams = activity.window.attributes

            if (brightness == null || brightness < 0.0) {
                layoutParams.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            } else {
                if (brightness > 1.0) {
                    invoke.reject("Brightness must be between 0.0 and 1.0, or null to use system brightness")
                    return
                }
                layoutParams.screenBrightness = brightness
            }

            activity.window.attributes = layoutParams
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun has_ambient_light_sensor(invoke: Invoke) {
        val ret = JSObject()
        try {
            val sm = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
            val sensor = sm.getDefaultSensor(Sensor.TYPE_LIGHT)
            ret.put("available", sensor != null)
        } catch (e: Exception) {
            ret.put("available", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun start_ambient_light_updates(invoke: Invoke) {
        val ret = JSObject()
        try {
            if (ambientLightListening) {
                ret.put("success", true)
                invoke.resolve(ret)
                return
            }
            val sm = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
            val sensor = sm.getDefaultSensor(Sensor.TYPE_LIGHT)
            if (sensor == null) {
                ret.put("success", false)
                ret.put("error", "No ambient light sensor")
                invoke.resolve(ret)
                return
            }
            sensorManager = sm
            lastEmittedLux = Float.NaN
            sm.registerListener(ambientLightListener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
            ambientLightListening = true
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun stop_ambient_light_updates(invoke: Invoke) {
        val ret = JSObject()
        try {
            stopAmbientLightUpdatesInternal()
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    private fun stopAmbientLightUpdatesInternal() {
        if (!ambientLightListening) return
        try {
            sensorManager?.unregisterListener(ambientLightListener)
        } catch (_: Exception) {
        }
        ambientLightListening = false
        sensorManager = null
        lastEmittedLux = Float.NaN
    }

    @Command
    fun iap_is_available(invoke: Invoke) {
        val isAvailable = billingManager.isBillingAvailable()
        val result = JSObject()
        result.put("available", isAvailable)
        invoke.resolve(result)
    }

    @Command
    fun iap_initialize(invoke: Invoke) {
        billingManager.initialize { success ->
            val result = JSObject()
            result.put("success", success)
            invoke.resolve(result)
        }
    }

    @Command
    fun iap_fetch_products(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(FetchProductsRequestArgs::class.java)
            val productIds = args.productIds ?: emptyList()
            if (productIds.isEmpty()) {
                invoke.reject("Product IDs list is empty")
                return
            }

            billingManager.fetchProducts(productIds) { products ->
                val result = JSObject()
                val productsArray = JSArray()
                for (product in products) {
                    val productObject = JSObject().apply {
                        put("id", product.id)
                        put("title", product.title)
                        put("description", product.description)
                        put("price", product.price)
                        put("priceCurrencyCode", product.priceCurrencyCode)
                        put("priceAmountMicros", product.priceAmountMicros)
                        put("productType", product.productType)
                    }
                    productsArray.put(productObject)
                }
                result.put("products", productsArray)
                invoke.resolve(result)
            }
        } catch (e: Exception) {
            invoke.reject("Failed to parse fetch products arguments: ${e.message}")
        }
    }

    @Command
    fun iap_purchase_product(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(PurchaseProductRequestArgs::class.java)
            val productId = args.productId ?: ""
            if (productId.isEmpty()) {
                invoke.reject("Product ID is empty")
                return
            }

            billingManager.purchaseProduct(productId) { purchase ->
                if (purchase != null) {
                    val result = JSObject()
                    val purchaseData = JSObject().apply {
                        put("platform", purchase.platform)
                        put("packageName", activity.packageName)
                        put("productId", purchase.productId)
                        put("orderId", purchase.orderId)
                        put("purchaseToken", purchase.purchaseToken)
                        put("purchaseDate", purchase.purchaseDate)
                        put("purchaseState", purchase.purchaseState)
                    }
                    result.put("purchase", purchaseData)
                    invoke.resolve(result)
                } else {
                    invoke.reject("Purchase failed or was cancelled")
                }
            }
        } catch (e: Exception) {
            invoke.reject("Failed to parse purchase arguments: ${e.message}")
        }
    }

    @Command
    fun iap_restore_purchases(invoke: Invoke) {
        billingManager.restorePurchases { purchases ->
            val result = JSObject()
            val purchasesArray = JSArray()
            for (purchase in purchases) {
                val purchaseObject = JSObject().apply {
                    put("platform", purchase.platform)
                    put("packageName", activity.packageName)
                    put("productId", purchase.productId)
                    put("orderId", purchase.orderId)
                    put("purchaseToken", purchase.purchaseToken)
                    put("purchaseDate", purchase.purchaseDate)
                    put("purchaseState", purchase.purchaseState)
                }
                purchasesArray.put(purchaseObject)
            }
            result.put("purchases", purchasesArray)
            invoke.resolve(result)
        }
    }

    @Command
    fun get_external_sdcard_path(invoke: Invoke) {
        val result = JSObject()
        val externalDirs = activity.getExternalFilesDirs(null)
        for (file in externalDirs) {
            if (file != null && Environment.isExternalStorageRemovable(file)) {
                val pathParts = file.absolutePath.split("/Android/")
                if (pathParts.isNotEmpty()) {
                    result.put("path", pathParts[0])
                    invoke.resolve(result)
                }
            }
        }
        result.put("path", null)
        invoke.resolve(result)
    }

    @Command
    fun request_manage_storage_permission(invoke: Invoke) {
        val ret = JSObject()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (!Environment.isExternalStorageManager()) {
                try {
                    val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
                    intent.data = Uri.parse("package:${activity.packageName}")
                    activity.startActivityForResult(intent, REQUEST_MANAGE_STORAGE)
                    ret.put("manageStorage", "denied")
                    invoke.resolve(ret)
                } catch (e: Exception) {
                    val intent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                    activity.startActivity(intent)
                    ret.put("manageStorage", "denied")
                    invoke.resolve(ret)
                }
            } else {
                ret.put("manageStorage", "granted")
                invoke.resolve(ret)
            }
        } else {
            val readPermission = ContextCompat.checkSelfPermission(
                activity,
                Manifest.permission.READ_EXTERNAL_STORAGE
            )
            val writePermission = ContextCompat.checkSelfPermission(
                activity,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            )
            if (readPermission == PackageManager.PERMISSION_GRANTED &&
                writePermission == PackageManager.PERMISSION_GRANTED) {
                ret.put("manageStorage", "granted")
                invoke.resolve(ret)
            } else {
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(
                        Manifest.permission.READ_EXTERNAL_STORAGE,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE
                    ),
                    REQUEST_MANAGE_STORAGE
                )
                ret.put("manageStorage", "prompt")
                invoke.resolve(ret)
            }
        }
    }

    @Command
    fun open_external_url(invoke: Invoke) {
        val args = invoke.parseArgs(OpenExternalUrlArgs::class.java)
        val url = args.url ?: ""

        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            val ret = JSObject()
            ret.put("success", true)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("Failed to open URL: ${e.message}")
        }
    }

    // Book-import file picker. Unlike the Tauri dialog plugin this resolves
    // the invoke immediately and delivers the picked URIs as a
    // `file-picker-result` event through the pending-event queue: a promise
    // held across the picker round-trip dies whenever Android tears down the
    // activity or process while the picker is in the foreground (low-RAM
    // devices, FireOS — #1217), but a queued event survives until the JS
    // listener re-registers after any WebView reload.
    @Command
    fun show_file_picker(invoke: Invoke) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                // Book extensions have no reliable MIME mapping in SAF; the
                // JS side re-applies the extension whitelist on the result.
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            activity.startActivityForResult(intent, FILE_PICKER_REQUEST_CODE)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to open file picker: ${e.message}")
        }
    }

    private fun emitFilePickerResult(data: Intent) {
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty()) {
            data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty()) return
        // ACTION_OPEN_DOCUMENT grants are persistable; keep them so the copy
        // into the library can happen after a process restart.
        uris.forEach { tryTakePersistableReadPermission(it) }
        val payload = JSObject().apply {
            val arr = JSArray()
            uris.forEach { arr.put(it.toString()) }
            put("uris", arr)
        }
        emitOrQueue("file-picker-result", payload)
    }

    @Command
    fun select_directory(invoke: Invoke) {
        pendingFolderPickerInvoke = invoke

        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            activity.startActivityForResult(intent, FOLDER_PICKER_REQUEST_CODE)
        } catch (e: Exception) {
            val result = JSObject()
            result.put("cancelled", true)
            result.put("uri", null)
            result.put("path", null)
            result.put("error", e.message)
            invoke.resolve(result)
            pendingFolderPickerInvoke = null
        }
    }

    fun handleActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == FOLDER_PICKER_REQUEST_CODE) {
            val invoke = pendingFolderPickerInvoke
            if (invoke != null) {
                handleDirectorySelected(data?.data, invoke)
                pendingFolderPickerInvoke = null
            }
        } else if (requestCode == FILE_PICKER_REQUEST_CODE) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                emitFilePickerResult(data)
            }
        }
    }

    private fun handleDirectorySelected(uri: Uri?, invoke: Invoke) {
        val result = JSObject()
        if (uri == null) {
            result.put("cancelled", true)
            result.put("uri", null)
            result.put("path", null)
        } else {
            try {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or
                          Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                activity.contentResolver.takePersistableUriPermission(uri, flags)
                result.put("cancelled", false)
                result.put("uri", uri.toString())
                result.put("path", extractPathFromUri(uri))
            } catch (e: SecurityException) {
                result.put("cancelled", true)
                result.put("uri", uri.toString())
                result.put("path", extractPathFromUri(uri))
                result.put("error", "Permission error: ${e.message}")
            } catch (e: Exception) {
                result.put("cancelled", true)
                result.put("uri", null)
                result.put("path", null)
                result.put("error", "Error: ${e.message}")
            }
        }

        invoke.resolve(result)
        pendingInvoke = null
    }

    private fun extractPathFromUri(uri: Uri): String? {
        val path = uri.path ?: return null
        return try {
            when {
                DocumentsContract.isTreeUri(uri) -> {
                    val treeDocId = DocumentsContract.getTreeDocumentId(uri)
                    val split = treeDocId.split(":")
                    if (split[0].equals("primary", ignoreCase = true)) {
                        if (split.size > 1) {
                            Environment.getExternalStorageDirectory().path + "/" + split[1]
                        } else {
                            Environment.getExternalStorageDirectory().path
                        }
                    } else {
                        "/storage/${split[0]}/" + (if (split.size > 1) split[1] else "")
                    }
                }
                else -> null
            }
        } catch (e: Exception) {
            path
        }
    }

    fun triggerEvent(eventName: String, payload: JSObject) {
        activity.runOnUiThread {
            trigger(eventName, payload)
        }
    }

    // A caller-supplied appWidgetId that isn't a currently bound instance of
    // the given provider would otherwise write a preference/cover entry keyed
    // by whatever id was given, orphaned since onDeleted only ever fires for
    // real ids.
    private fun isBoundWidget(id: Int, providerClass: Class<*>): Boolean {
        val mgr = AppWidgetManager.getInstance(activity) ?: return false
        return id in mgr.getAppWidgetIds(ComponentName(activity, providerClass))
    }
    private fun isBoundBookshelfWidget(id: Int) = isBoundWidget(id, BookshelfWidgetProvider::class.java)
    private fun isBoundReadingWidget(id: Int) =
        isBoundWidget(id, ReadingWidgetProvider::class.java)

    @Command
    fun update_bookshelf_widget(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateBookshelfWidgetRequestArgs::class.java)
        if (!isBoundBookshelfWidget(args.appWidgetId)) {
            invoke.reject("appWidgetId is not a bound widget")
            return
        }
        pluginScope.launch {
            val failed = withContext(Dispatchers.IO) {
                val items = org.json.JSONArray()
                var failedTiles = 0
                for (item in args.items) {
                    // A failure here must never escape pluginScope: an uncaught
                    // exception kills the process, and the snapshot is republished
                    // on every library load, so one bad cover or group tile would
                    // crash the app on every launch. The tile is listed before its
                    // thumbnail is written, so a failure leaves a placeholder.
                    try {
                        if (item.type == "group") {
                            // The composited cover depends on this widget's own
                            // filter and mosaic setting, not just the group's
                            // identity, so two widgets sharing a group (e.g. the
                            // same "Foundation" series with different settings)
                            // must not overwrite each other's cover file. "id"
                            // stays the real group id for the tap intent below.
                            val coverKey = "${args.appWidgetId}_${item.id}"
                            items.put(
                                org.json.JSONObject()
                                    .put("type", "group")
                                    .put("id", item.id)
                                    .put("coverKey", coverKey)
                                    .put("groupBy", item.groupBy)
                                    .put("value", item.value)
                            )
                            if (!BookshelfWidgetStore.writeGroupTileThumbnail(activity, coverKey, item.coverPaths)) {
                                failedTiles++
                            }
                        } else {
                            items.put(
                                org.json.JSONObject()
                                    .put("type", "book")
                                    .put("hash", item.hash)
                                    .put("title", item.title)
                                    .put("author", item.author)
                                    .put("percent", item.percent)
                                    .put("showProgress", item.showProgress)
                            )
                            if (!BookshelfWidgetStore.writeThumbnail(
                                    activity, item.hash, item.coverPath, item.percent, item.showProgress
                                )
                            ) {
                                failedTiles++
                            }
                        }
                    } catch (e: Exception) {
                        failedTiles++
                        Log.w("NativeBridgePlugin", "widget ${item.type} tile failed for ${item.id.ifEmpty { item.hash }}", e)
                    }
                }
                val snapshot = org.json.JSONObject()
                    .put("shelfId", args.shelfId)
                    .put("items", items)
                    .put("sectionTitle", args.sectionTitle)
                    .put("emptyTitle", args.emptyTitle)
                args.tts?.let { tts ->
                    snapshot.put(
                        "tts",
                        org.json.JSONObject()
                            .put("active", tts.active)
                            .put("playing", tts.playing)
                    )
                }
                // Removed while its covers were written: onDeleted has already
                // cleared it, and nothing would clear a snapshot written now.
                if (isBoundBookshelfWidget(args.appWidgetId)) {
                    BookshelfWidgetStore.writeSnapshot(activity, args.appWidgetId, snapshot.toString())
                }
                failedTiles
            }
            // Tiles whose cover was missing or failed, so the caller retries them.
            if (isActive) invoke.resolve(JSObject().put("failed", failed))
        }
    }

    @Command
    fun get_bookshelf_widget_instances(invoke: Invoke) {
        val mgr = AppWidgetManager.getInstance(activity)
        val ids = mgr?.getAppWidgetIds(ComponentName(activity, BookshelfWidgetProvider::class.java))
            ?: IntArray(0)
        val instances = org.json.JSONArray()
        for (id in ids) {
            val settings = BookshelfWidgetStore.readInstanceSettings(activity, id)
            instances.put(
                org.json.JSONObject()
                    .put("appWidgetId", id)
                    .put("shelfId", settings.shelfId)
                    .put("gridRows", settings.gridRows)
                    .put("gridColumns", settings.gridColumns)
            )
        }
        val ret = JSObject()
        ret.put("instances", instances)
        invoke.resolve(ret)
    }

    // The configure screen can't read the app's settings, so the app publishes
    // its shelves and the screen's translated labels here.
    @Command
    fun set_bookshelf_widget_catalog(invoke: Invoke) {
        BookshelfWidgetStore.writeCatalog(activity, invoke.getArgs().toString())
        invoke.resolve()
    }

    @Command
    fun update_reading_widget(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateReadingWidgetRequestArgs::class.java)
        if (!isBoundReadingWidget(args.appWidgetId)) {
            invoke.reject("appWidgetId is not a bound widget")
            return
        }
        pluginScope.launch {
            val failed = withContext(Dispatchers.IO) {
                val snapshot = org.json.JSONObject()
                    .put("emptyTitle", args.emptyTitle)
                    .put("headerText", args.headerText)
                    .put("isEink", args.isEink)
                var failedCover = 0
                if (args.hash.isNotEmpty()) {
                    snapshot.put("hash", args.hash)
                        .put("title", args.title)
                        .put("author", args.author)
                        .put("percent", args.percent)
                        .put("stats", org.json.JSONArray(args.stats))
                    try {
                        if (!ReadingWidgetStore.writeCover(activity, args.hash, args.coverPath)) {
                            failedCover = 1
                        }
                    } catch (e: Exception) {
                        failedCover = 1
                        Log.w("NativeBridgePlugin", "reading widget cover failed for ${args.hash}", e)
                    }
                }
                args.tts?.let { tts ->
                    snapshot.put(
                        "tts",
                        org.json.JSONObject()
                            .put("active", tts.active)
                            .put("playing", tts.playing)
                    )
                }
                // The widget may have been removed while the cover was written; don't orphan its snapshot.
                if (isBoundReadingWidget(args.appWidgetId)) {
                    ReadingWidgetStore.writeSnapshot(activity, args.appWidgetId, snapshot.toString())
                }
                failedCover
            }
            if (isActive) invoke.resolve(JSObject().put("failed", failed))
        }
    }

    @Command
    fun get_reading_widget_instances(invoke: Invoke) {
        val mgr = AppWidgetManager.getInstance(activity)
        val ids = mgr?.getAppWidgetIds(ComponentName(activity, ReadingWidgetProvider::class.java))
            ?: IntArray(0)
        val instances = org.json.JSONArray()
        for (id in ids) {
            instances.put(
                ReadingWidgetStore.readInstanceSettings(activity, id).toJson().put("appWidgetId", id)
            )
        }
        val ret = JSObject()
        ret.put("instances", instances)
        invoke.resolve(ret)
    }

    @Command
    fun set_reading_widget_catalog(invoke: Invoke) {
        ReadingWidgetStore.writeCatalog(activity, invoke.getArgs().toString())
        invoke.resolve()
    }

    // Created by the first cover screen command (the Android settings panel's
    // status probe, or the reader with the setting on).
    private var coverScreen: CoverScreenController? = null

    private fun coverScreen(): CoverScreenController =
        coverScreen ?: CoverScreenController(activity, pluginScope) { supported, status ->
            triggerEvent("cover-screen-status", JSObject().apply {
                put("supported", supported)
                put("status", status)
            })
        }.also { coverScreen = it }

    @Command
    fun get_cover_screen_status(invoke: Invoke) {
        pluginScope.launch {
            val (supported, status) = coverScreen().status()
            invoke.resolve(JSObject().apply {
                put("supported", supported)
                put("status", status)
            })
        }
    }

    @Command
    fun set_cover_screen_book(invoke: Invoke) {
        val args = invoke.parseArgs(SetCoverScreenBookRequestArgs::class.java)
        pluginScope.launch {
            coverScreen().setBook(CoverScreenController.Book(args))
            invoke.resolve()
        }
    }

    @Command
    fun start_cover_screen(invoke: Invoke) {
        pluginScope.launch {
            coverScreen().start()
            invoke.resolve()
        }
    }

    @Command
    fun stop_cover_screen(invoke: Invoke) {
        pluginScope.launch {
            coverScreen?.stop()
            invoke.resolve()
        }
    }

    // ── Sync passphrase keychain ──────────────────────────────────────
    // Backed by EncryptedSharedPreferences, which derives an AES-GCM
    // master key from AndroidKeystore and stores the value-of-keys map
    // in a private SharedPreferences file. The TS-side CryptoSession
    // reads/writes via these commands so the user's sync passphrase
    // persists across app launches.

    private val syncPrefsName = "readest_sync_passphrase_v1"
    private val syncPrefsKey = "passphrase"

    private fun openSyncPrefs(): android.content.SharedPreferences {
        val masterKey = androidx.security.crypto.MasterKey.Builder(activity)
            .setKeyScheme(androidx.security.crypto.MasterKey.KeyScheme.AES256_GCM)
            .build()
        return androidx.security.crypto.EncryptedSharedPreferences.create(
            activity,
            syncPrefsName,
            masterKey,
            androidx.security.crypto.EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            androidx.security.crypto.EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @Command
    fun set_sync_passphrase(invoke: Invoke) {
        val args = invoke.parseArgs(SyncPassphraseSetArgs::class.java)
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            prefs.edit().putString(syncPrefsKey, args.passphrase).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "set_sync_passphrase failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_sync_passphrase(invoke: Invoke) {
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            val value = prefs.getString(syncPrefsKey, null)
            if (value != null) ret.put("passphrase", value)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "get_sync_passphrase failed", e)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun clear_sync_passphrase(invoke: Invoke) {
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            prefs.edit().remove(syncPrefsKey).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "clear_sync_passphrase failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun is_sync_keychain_available(invoke: Invoke) {
        val ret = JSObject()
        try {
            // Probe by opening the prefs file. Failure surfaces as
            // available=false with the underlying error string so the
            // TS layer can fall back to the ephemeral store.
            openSyncPrefs()
            ret.put("available", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "is_sync_keychain_available failed", e)
            ret.put("available", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    // ── Keyed secure key-value store ──────────────────────────────────
    // Same EncryptedSharedPreferences backing as the sync passphrase, but
    // a generic keyed store (one prefs file, the caller's `key` as the
    // entry key) so secrets like the Google Drive token set persist the
    // same way without each needing its own command.

    private val secureItemsPrefsName = "readest_secure_items_v1"

    private fun openSecureItemsPrefs(): android.content.SharedPreferences {
        val masterKey = androidx.security.crypto.MasterKey.Builder(activity)
            .setKeyScheme(androidx.security.crypto.MasterKey.KeyScheme.AES256_GCM)
            .build()
        return androidx.security.crypto.EncryptedSharedPreferences.create(
            activity,
            secureItemsPrefsName,
            masterKey,
            androidx.security.crypto.EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            androidx.security.crypto.EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @Command
    fun set_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemSetArgs::class.java)
        val ret = JSObject()
        try {
            openSecureItemsPrefs().edit().putString(args.key, args.value).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "set_secure_item failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemGetArgs::class.java)
        val ret = JSObject()
        try {
            val value = openSecureItemsPrefs().getString(args.key, null)
            if (value != null) ret.put("value", value)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "get_secure_item failed", e)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun clear_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemGetArgs::class.java)
        val ret = JSObject()
        try {
            openSecureItemsPrefs().edit().remove(args.key).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "clear_secure_item failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    /**
     * Hand a selected word off to whatever dictionary / lookup app the
     * user has installed, via the standard `ACTION_PROCESS_TEXT`
     * intent (Android 6.0+). This is the same dispatch the system
     * "selection toolbar" uses for "Translate" / "Define" actions, so
     * any third-party dictionary that registers the intent (ColorDict,
     * GoldenDict, 欧路词典, Pleco, etc.) shows up without extra work on
     * our side.
     *
     * Routing is decided by [decideLookupDispatch], which filters out
     * web browsers so an OEM browser that registers `ACTION_PROCESS_TEXT`
     * (VIVO / iQOO OriginOS — issue #4559) can't swallow the lookup:
     *
     * - **An app chosen in Settings (#4937) or from the chooser below that
     *   still handles the intent** → launch it directly.
     * - **No browser among the handlers** → dispatch implicitly, exactly
     *   as before. A single handler goes straight through; multiple
     *   handlers raise the system disambiguation dialog with its native
     *   "Just once / Always" buttons.
     * - **Browser + a single dictionary** → launch the dictionary
     *   directly (explicit component), bypassing the browser default.
     * - **Browser + several dictionaries** → show a chooser that excludes
     *   the browser(s) and remember whichever dictionary the user taps
     *   (see [startBrowserExcludingChooser] / [LookupChoiceReceiver]) so
     *   later lookups launch it directly.
     * - **Only a browser (no dictionary installed)** → returns
     *   `unavailable: true` so the TS layer hints to install a dictionary
     *   instead of dumping the user into the browser.
     */
    @Command
    fun show_lookup_popover(invoke: Invoke) {
        val args = invoke.parseArgs(ShowLookupPopoverArgs::class.java)
        val word = args.word?.trim().orEmpty()
        if (word.isEmpty()) {
            return invoke.reject("empty word")
        }

        val intent = Intent(Intent.ACTION_PROCESS_TEXT).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_PROCESS_TEXT, word)
            // Read-only — we don't want third-party apps writing
            // back into a clipboard or selection slot we don't own.
            putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        }

        pluginScope.launch {
            try {
                // queryIntentActivities/queryBrowserPackages scan installed-app
                // manifests (50–200ms) and readRememberedDictionary touches
                // disk; keep them off the plugin command thread so other plugin
                // IPC isn't queued behind a dictionary lookup. The dispatch
                // itself (startActivity) hops back to Main below.
                val (dispatch, remembered) = withContext(Dispatchers.IO) {
                    val pm = activity.packageManager
                    val handlers = pm.queryIntentActivities(intent, 0).map {
                        LookupHandler(it.activityInfo.packageName, it.activityInfo.name)
                    }
                    val browserPackages = queryBrowserPackages(pm)
                    val remembered = readRememberedDictionary()
                    decideLookupDispatch(handlers, browserPackages, remembered) to remembered
                }
                if (!isActive) return@launch

                when (dispatch) {
                    is LookupDispatch.Unavailable -> {
                        val ret = JSObject()
                        ret.put("success", false)
                        ret.put("unavailable", true)
                        invoke.resolve(ret)
                        return@launch
                    }
                    // FLAG_ACTIVITY_NEW_TASK is required because `activity`
                    // here is the plugin's host activity context — without it
                    // some OEM ROMs reject the dispatch with "Calling
                    // startActivity() from outside of an Activity context".
                    is LookupDispatch.DispatchImplicit -> {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        activity.startActivity(intent)
                    }
                    is LookupDispatch.DispatchExplicit -> {
                        intent.setClassName(dispatch.handler.packageName, dispatch.handler.className)
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        activity.startActivity(intent)
                    }
                    is LookupDispatch.DispatchChooser -> {
                        startBrowserExcludingChooser(intent, dispatch.exclude)
                    }
                }
                // A remembered app that wasn't launched no longer handles the
                // intent (uninstalled); drop it so Settings shows no choice.
                if (remembered != null && dispatch != LookupDispatch.DispatchExplicit(remembered)) {
                    clearRememberedDictionary()
                }

                val ret = JSObject()
                ret.put("success", true)
                invoke.resolve(ret)
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "show_lookup_popover failed", e)
                if (isActive) invoke.reject("Failed to look up word: ${e.message}")
            }
        }
    }

    /**
     * Package names of installed web browsers — apps with an activity
     * that handles a web `ACTION_VIEW` + `CATEGORY_BROWSABLE` intent.
     * Such apps are always visible under Android 11+ package-visibility
     * rules, so no extra `<queries>` entry is needed here.
     */
    private fun queryBrowserPackages(pm: PackageManager): Set<String> {
        val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://www.example.com"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        return pm.queryIntentActivities(probe, 0)
            .map { it.activityInfo.packageName }
            .toSet()
    }

    private fun lookupPrefs() =
        activity.getSharedPreferences(LOOKUP_PREFS_NAME, Context.MODE_PRIVATE)

    private fun readRememberedDictionary(): LookupHandler? {
        val prefs = lookupPrefs()
        val pkg = prefs.getString(LOOKUP_PREF_PACKAGE, null) ?: return null
        val cls = prefs.getString(LOOKUP_PREF_CLASS, null) ?: return null
        return LookupHandler(pkg, cls)
    }

    private fun clearRememberedDictionary() {
        lookupPrefs().edit().remove(LOOKUP_PREF_PACKAGE).remove(LOOKUP_PREF_CLASS).apply()
    }

    /**
     * Show the system chooser for [target] with the browser [exclude]
     * components filtered out (`EXTRA_EXCLUDE_COMPONENTS`, API 24+), and
     * register an `IntentSender` so the user's pick comes back via
     * [LookupChoiceReceiver] and is remembered. `ACTION_CHOOSER` has no
     * native "Always" button, so this re-implements that affordance.
     */
    private fun startBrowserExcludingChooser(target: Intent, exclude: List<LookupHandler>) {
        val callback = Intent(activity, LookupChoiceReceiver::class.java)
        // FLAG_MUTABLE so the system can fill in EXTRA_CHOSEN_COMPONENT on Android 12+.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val pending = PendingIntent.getBroadcast(activity, 0, callback, flags)

        val chooser = Intent.createChooser(target, null, pending.intentSender).apply {
            putExtra(
                Intent.EXTRA_EXCLUDE_COMPONENTS,
                exclude.map { ComponentName(it.packageName, it.className) }.toTypedArray(),
            )
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(chooser)
    }

    /**
     * List the apps a lookup can be sent to — every non-browser
     * `ACTION_PROCESS_TEXT` handler — for the Settings picker (#4937).
     * Resolves with `{ apps: [{ packageName, className, label, selected }] }`;
     * `selected` marks the app saved by [set_lookup_app] or remembered from
     * the browser-excluding chooser.
     */
    @Command
    fun get_lookup_apps(invoke: Invoke) {
        pluginScope.launch {
            try {
                val apps = withContext(Dispatchers.IO) {
                    val pm = activity.packageManager
                    val probe = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
                    val browserPackages = queryBrowserPackages(pm)
                    val remembered = readRememberedDictionary()
                    val list = JSArray()
                    pm.queryIntentActivities(probe, 0)
                        .filter { it.activityInfo.packageName !in browserPackages }
                        .forEach {
                            val handler = LookupHandler(it.activityInfo.packageName, it.activityInfo.name)
                            list.put(JSObject().apply {
                                put("packageName", handler.packageName)
                                put("className", handler.className)
                                put("label", it.loadLabel(pm).toString())
                                put("selected", handler == remembered)
                            })
                        }
                    list
                }
                invoke.resolve(JSObject().apply { put("apps", apps) })
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "get_lookup_apps failed", e)
                invoke.reject("Failed to list lookup apps: ${e.message}")
            }
        }
    }

    /**
     * Save the app lookups go to, or forget it when `packageName` is
     * omitted so the next lookup asks again.
     */
    @Command
    fun set_lookup_app(invoke: Invoke) {
        val args = invoke.parseArgs(SetLookupAppArgs::class.java)
        val pkg = args.packageName
        val cls = args.className
        if (pkg.isNullOrEmpty() || cls.isNullOrEmpty()) {
            clearRememberedDictionary()
        } else {
            lookupPrefs().edit()
                .putString(LOOKUP_PREF_PACKAGE, pkg)
                .putString(LOOKUP_PREF_CLASS, cls)
                .apply()
        }
        invoke.resolve()
    }

    // AnkiDroid link (#789): the Vocabulary window syncs with an AnkiDroid
    // deck and imports other decks. Expected failures resolve with
    // `error` ("permission", "not_ready") so the UI can explain them.

    @Command
    fun anki_status(invoke: Invoke) {
        val installed = try {
            activity.packageManager.getPackageInfo(AnkiDroidLink.PACKAGE, 0)
            true
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }
        invoke.resolve(JSObject().apply {
            put("installed", installed)
            put("granted", getPermissionState("anki") == PermissionState.GRANTED)
        })
    }

    @Command
    fun anki_request_permission(invoke: Invoke) {
        if (getPermissionState("anki") == PermissionState.GRANTED) {
            invoke.resolve(JSObject().apply { put("granted", true) })
        } else {
            requestPermissionForAlias("anki", invoke, "ankiPermissionCallback")
        }
    }

    @PermissionCallback
    private fun ankiPermissionCallback(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("granted", getPermissionState("anki") == PermissionState.GRANTED)
        })
    }

    private fun ankiCall(invoke: Invoke, work: (android.content.ContentResolver) -> JSObject) {
        pluginScope.launch {
            try {
                invoke.resolve(withContext(Dispatchers.IO) { work(activity.contentResolver) })
            } catch (e: SecurityException) {
                invoke.resolve(JSObject().apply { put("error", "permission") })
            } catch (e: IllegalStateException) {
                // AnkiDroid has not set up its collection yet (never opened).
                invoke.resolve(JSObject().apply { put("error", "not_ready") })
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "AnkiDroid call failed", e)
                invoke.reject("AnkiDroid call failed: ${e.message}")
            }
        }
    }

    @Command
    fun anki_list_decks(invoke: Invoke) = ankiCall(invoke) { cr ->
        val decks = JSArray()
        AnkiDroidLink.listDecks(cr).forEach { d ->
            decks.put(JSObject().apply {
                put("id", d.id)
                put("name", d.name)
            })
        }
        JSObject().apply { put("decks", decks) }
    }

    /** Every note type in the collection with its field names, for card profiles (#7849). */
    @Command
    fun anki_list_note_types(invoke: Invoke) = ankiCall(invoke) { cr ->
        val types = JSArray()
        AnkiDroidLink.listNoteTypes(cr).forEach { t ->
            types.put(JSObject().apply {
                put("id", t.id)
                put("name", t.name)
                put("fields", JSArray(t.fields))
            })
        }
        JSObject().apply { put("noteTypes", types) }
    }

    @Command
    fun anki_read_deck(invoke: Invoke) {
        val args = invoke.parseArgs(AnkiReadDeckArgs::class.java)
        ankiCall(invoke) { cr ->
            val notes = JSArray()
            AnkiDroidLink.readNotes(cr, args.deckIds.toList()).forEach { n ->
                notes.put(JSObject().apply {
                    put("id", n.id)
                    put("mid", n.mid)
                    put("fields", JSArray(n.fields))
                    put("tags", n.tags)
                })
            }
            val res = JSObject().apply { put("notes", notes) }
            if (args.withCards) {
                // The cards URI arrived in AnkiDroid 2.24; older versions reject it.
                val cards = try {
                    AnkiDroidLink.readCards(cr, args.deckIds.toList())
                } catch (e: IllegalArgumentException) {
                    null
                }
                if (cards != null) {
                    val list = JSArray()
                    cards.forEach { c ->
                        list.put(JSObject().apply {
                            put("noteId", c.noteId)
                            put("cardType", c.type)
                            put("interval", c.interval)
                        })
                    }
                    res.put("cards", list)
                }
            }
            res
        }
    }

    @Command
    fun anki_add_notes(invoke: Invoke) {
        val args = invoke.parseArgs(AnkiAddNotesArgs::class.java)
        ankiCall(invoke) { cr ->
            val notes = args.notes.map { it.fields.toList() to it.tags.toList() }
            JSObject().apply { put("added", AnkiDroidLink.addNotes(cr, args.deckName, args.modelId, notes)) }
        }
    }

    @Command
    fun anki_update_tags(invoke: Invoke) {
        val args = invoke.parseArgs(AnkiUpdateTagsArgs::class.java)
        ankiCall(invoke) { cr ->
            val notes = args.notes.map { it.id to it.tags.toList() }
            JSObject().apply { put("updated", AnkiDroidLink.updateTags(cr, notes)) }
        }
    }

    /** Whether the Readest note type is behind its current fields or template, plus its id and fields. */
    @Command
    fun anki_note_type(invoke: Invoke) = ankiCall(invoke) { cr ->
        JSObject().apply {
            put("outdated", AnkiDroidLink.noteTypeOutdated(cr))
            AnkiDroidLink.findNoteType(cr)?.let { (mid, names) ->
                put("id", mid)
                put("fields", JSArray(names))
            }
        }
    }

    @Command
    fun anki_set_entries(invoke: Invoke) {
        val args = invoke.parseArgs(AnkiSetEntriesArgs::class.java)
        ankiCall(invoke) { cr ->
            val entries = args.notes.map { Triple(it.id, it.field, it.entry) }
            JSObject().apply { put("updated", AnkiDroidLink.setEntries(cr, entries)) }
        }
    }

    @Command
    fun anki_upgrade_note_type(invoke: Invoke) {
        val args = invoke.parseArgs(AnkiUpgradeNoteTypeArgs::class.java)
        ankiCall(invoke) { cr ->
            val fills = args.notes.map { Triple(it.id, it.word, it.language) }
            JSObject().apply { put("updated", AnkiDroidLink.upgradeNoteType(cr, fills)) }
        }
    }

    /**
     * Open a full-screen `WebView` at the supplied URL, capture
     * `document.documentElement.outerHTML` once the page settles, and
     * resolve with `{ html }`. Implements the Android half of the
     * `clip_url` command — see `clip_url.rs` for the desktop half and
     * `ClipUrlController.kt` for the actual lifecycle.
     */
    @Command
    fun clip_url(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(ClipUrlArgs::class.java)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Invalid clip_url args")
            return
        }
        val controller = ClipUrlController(activity, args) { result ->
            when (result) {
                is ClipUrlResult.Success -> {
                    val ret = JSObject()
                    ret.put("html", result.html)
                    invoke.resolve(ret)
                }
                is ClipUrlResult.Failure -> invoke.reject(result.message)
            }
        }
        controller.show()
    }

    /**
     * Present the in-app browser (#5775). Resolves `{ openBookHash? }` when
     * the user closes it; downloads are emitted as `web-browser-download`
     * plugin events while it is open (queued if JS has not registered yet).
     */
    @Command
    fun open_web_browser(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(WebBrowserArgs::class.java)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Invalid open_web_browser args")
            return
        }
        val controller = WebBrowserController(
            activity,
            args,
            onDownload = { event ->
                val payload = JSObject()
                payload.put("url", event.url)
                payload.put("path", event.path)
                payload.put("filename", event.filename)
                payload.put("success", event.success)
                event.error?.let { payload.put("error", it) }
                emitOrQueue("web-browser-download", payload)
            },
            completion = { hash, page, image ->
                activeWebBrowser = null
                val ret = JSObject()
                if (hash != null) ret.put("openBookHash", hash)
                if (page != null) {
                    val captured = JSObject()
                    captured.put("url", page.url)
                    captured.put("html", page.html)
                    ret.put("page", captured)
                }
                if (image != null) {
                    val selected = JSObject()
                    selected.put("url", image.url)
                    selected.put("pageUrl", image.pageUrl)
                    ret.put("image", selected)
                }
                invoke.resolve(ret)
            },
        )
        activeWebBrowser = controller
        controller.show()
    }

    /** Called only from Rust. The WebView owns cookie scoping, HttpOnly and persistence. */
    @Command
    fun web_browser_cookies(invoke: Invoke) {
        val args = invoke.parseArgs(WebBrowserCookiesArgs::class.java)
        activity.runOnUiThread {
            val manager = android.webkit.CookieManager.getInstance()
            val updates = args.setCookies ?: emptyArray()
            fun resolve() {
                val result = JSObject()
                result.put("cookies", manager.getCookie(args.url) ?: "")
                invoke.resolve(result)
            }
            if (updates.isEmpty()) resolve()
            else {
                var pending = updates.size
                updates.forEach { cookie ->
                    manager.setCookie(args.url, cookie) {
                        pending--
                        if (pending == 0) resolve()
                    }
                }
            }
        }
    }

    /** Push an import status into the open browser's banner. */
    @Command
    fun set_web_browser_status(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(WebBrowserStatusArgs::class.java)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Invalid set_web_browser_status args")
            return
        }
        activity.runOnUiThread {
            activeWebBrowser?.setStatus(args.state ?: "", args.filename ?: "", args.bookHash)
        }
        invoke.resolve()
    }

    /**
     * Trigger a deep e-ink full screen refresh (GC16 waveform) to clear
     * ghosting. Driven by the page-turner "Refresh Page" action on e-ink
     * Android devices. Runs on the UI thread against the window's decor view;
     * [EinkRefreshController] probes each vendor mechanism and resolves
     * `success: false` (not an error) when none is available.
     */
    @Command
    fun refresh_eink_screen(invoke: Invoke) {
        activity.runOnUiThread {
            val ret = JSObject()
            try {
                val view = activity.window?.decorView
                val ok = view != null && EinkRefreshController.refresh(view)
                ret.put("success", ok)
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "refresh_eink_screen failed", e)
                ret.put("success", false)
                ret.put("error", e.message ?: "unknown")
            }
            invoke.resolve(ret)
        }
    }

    /**
     * Whether this device exposes a deep e-ink full-refresh mechanism we can
     * drive. A read-only capability probe against [EinkRefreshController] (class
     * reflection plus a system-service lookup) — it never drives the panel — so
     * it is safe to call once at startup to decide whether to offer the "Refresh
     * Page" / "Auto Full Refresh" options.
     */
    @Command
    fun is_eink_refresh_supported(invoke: Invoke) {
        // A confirmed-absent vendor hook resolves `supported:false` — JS caches
        // that as authoritative and keeps the option hidden. An inconclusive read
        // (a hook the reflection layer could not definitively rule out) is not a
        // negative: reject so the JS probe drops its cache and retries on the
        // next mount rather than latching a wrong 'unsupported' for the session.
        val ret = JSObject()
        try {
            ret.put("supported", EinkRefreshController.isSupported(activity.applicationContext))
            invoke.resolve(ret)
        } catch (t: Throwable) {
            Log.e("NativeBridgePlugin", "is_eink_refresh_supported inconclusive", t)
            invoke.reject("eink capability probe inconclusive")
        }
    }

    /**
     * Snapshot a region of the webview for the mesh page-curl texture
     * (readest#555). The rect arrives in CSS pixels of the JS viewport;
     * scaling by the display density (devicePixelRatio) maps it to window
     * pixels. PixelCopy reads back from the window surface, which includes
     * the hardware-accelerated WebView that View.draw would miss. Resolved
     * as base64 because the plugin boundary is JSON-only; the Rust side
     * decodes back to bytes.
     *
     * The result is JPEG, not PNG: a full-screen 3x PNG took ~1.5s to
     * encode per page turn on a Xiaomi 13, which read as the curl not
     * working at all. The page is opaque so JPEG loses nothing visible,
     * and the destination bitmap is capped at 2x CSS pixels — PixelCopy
     * scales into a smaller bitmap for free and the moving page stays
     * visually sharp.
     */
    /** DOM RAF completion does not mean WebView has submitted its new pixels
     * to the activity surface. In particular a returning sheet must not copy
     * the old page just after its covering canvas becomes hidden. */
    private fun afterCaptureFrame(webView: WebView, invoke: Invoke, capture: () -> Unit) {
        if (!webView.isAttachedToWindow || activity.isFinishing || activity.isDestroyed) {
            invoke.reject("WebView not available")
            return
        }
        val handler = Handler(Looper.getMainLooper())
        var pending = true
        val timeout = Runnable {
            if (pending) {
                pending = false
                invoke.reject("WebView capture frame did not commit")
            }
        }
        val committed = {
            if (pending) {
                pending = false
                handler.removeCallbacks(timeout)
                if (!webView.isAttachedToWindow || activity.isFinishing || activity.isDestroyed) {
                    invoke.reject("WebView not available")
                } else {
                    capture()
                }
            }
        }
        handler.postDelayed(timeout, 2000)
        webView.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (!pending) return
                if (Build.VERSION.SDK_INT >= 29 && webView.isHardwareAccelerated) {
                    webView.viewTreeObserver.registerFrameCommitCallback {
                        webView.post { committed() }
                    }
                } else {
                    // Older Android lacks frame-commit callbacks. Wait until
                    // a draw after visual readiness has traversed the view.
                    webView.postOnAnimation { webView.postOnAnimation { committed() } }
                }
                webView.invalidate()
            }
        })
    }

    @Command
    fun capture_webview_region(invoke: Invoke) {
        val args = invoke.parseArgs(CaptureWebviewRegionArgs::class.java)
        val webView = webViewRef
        val window = activity.window
        if (webView == null || window == null) {
            invoke.reject("WebView not available")
            return
        }
        activity.runOnUiThread {
            afterCaptureFrame(webView, invoke) {
                val density = webView.resources.displayMetrics.density
                val location = IntArray(2)
                webView.getLocationInWindow(location)
                val left = location[0] + (args.x * density).toInt()
                val top = location[1] + (args.y * density).toInt()
                val width = (args.width * density).toInt()
                val height = (args.height * density).toInt()
                if (width <= 0 || height <= 0) {
                    invoke.reject("Empty capture region")
                    return@afterCaptureFrame
                }
                val captureScale = minOf(density, 2f)
                val destWidth = (args.width * captureScale).toInt()
                val destHeight = (args.height * captureScale).toInt()
                val bitmap = Bitmap.createBitmap(destWidth, destHeight, Bitmap.Config.ARGB_8888)
                try {
                    PixelCopy.request(
                        window,
                        Rect(left, top, left + width, top + height),
                        bitmap,
                        { result ->
                            if (result == PixelCopy.SUCCESS) {
                                // Encode off the main thread; ~100ms of work for
                                // a full-screen 2x JPEG.
                                pluginScope.launch {
                                    try {
                                        val data = withContext(Dispatchers.IO) {
                                            val out = JpegBuffer()
                                            bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
                                            out.toBase64()
                                        }
                                        invoke.resolve(JSObject().put("data", data))
                                    } finally {
                                        // The bridge owns encoded bytes now. Do not
                                        // accumulate full-screen native bitmaps
                                        // until GC interrupts a later page turn.
                                        bitmap.recycle()
                                    }
                                }
                            } else {
                                bitmap.recycle()
                                invoke.reject("PixelCopy failed: $result")
                            }
                        },
                        Handler(Looper.getMainLooper())
                    )
                } catch (e: IllegalArgumentException) {
                    // Thrown when the rect falls outside the window bounds.
                    bitmap.recycle()
                    invoke.reject("Capture region out of bounds: ${e.message}")
                }
            }
        }
    }

    @Command
    fun paper_curl(invoke: Invoke) {
        val args = invoke.parseArgs(NativePaperArgs::class.java)
        activity.runOnUiThread {
            val webView = webViewRef
            if (webView == null || activity.isDestroyed || activity.isFinishing) {
                invoke.reject("WebView not available"); return@runOnUiThread
            }
            val paper = nativePaper ?: NativePaperTurn(activity, webView).also { nativePaper = it }
            paper.command(args, invoke)
        }
    }

    /** A separate window freezes the visible page while PixelCopy reads the
     * activity window underneath. A View overlay would be captured again. */
    @Command
    fun cover_webview_region(invoke: Invoke) {
        val args = invoke.parseArgs(CaptureWebviewRegionArgs::class.java)
        activity.runOnUiThread {
            val webView = webViewRef
            if (webView == null || activity.isFinishing || activity.isDestroyed) {
                invoke.reject("WebView not available")
                return@runOnUiThread
            }
            val (x, y, width, height) = webViewRegion(args.x, args.y, args.width, args.height,
                webView.resources.displayMetrics.density, webView.width, webView.height)
            val location = IntArray(2)
            webView.getLocationInWindow(location)
            val left = location[0] + x
            val top = location[1] + y
            if (width <= 0 || height <= 0) {
                invoke.reject("Empty cover region")
                return@runOnUiThread
            }
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            try {
                PixelCopy.request(activity.window, Rect(left, top, left + width, top + height),
                    bitmap, { result ->
                        if (result != PixelCopy.SUCCESS || activity.isFinishing || activity.isDestroyed) {
                            bitmap.recycle()
                            invoke.reject("Page cover capture failed: $result")
                            return@request
                        }
                        try {
                            val image = ImageView(activity).apply {
                                setImageBitmap(bitmap)
                                scaleType = ImageView.ScaleType.FIT_XY
                            }
                            val popup = PopupWindow(image, width, height, false).apply {
                                animationStyle = 0
                                enterTransition = null
                                exitTransition = null
                                isTouchable = false
                                isClippingEnabled = false
                                // Stay under the keyboard: Android drops IME touches that pass through this window (#7171).
                                inputMethodMode = PopupWindow.INPUT_METHOD_NEEDED
                                softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                                setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
                                if (Build.VERSION.SDK_INT >= 29) setIsLaidOutInScreen(true)
                            }
                            val screen = IntArray(2)
                            webView.getLocationOnScreen(screen)
                            popup.showAtLocation(webView, Gravity.TOP or Gravity.LEFT,
                                screen[0] + x, screen[1] + y)
                            val token = ++pageCoverToken
                            pageCovers[token] = Pair(popup, bitmap)
                            // Resolve after the popup's first draw, before JS
                            // removes its covering canvas for the next capture.
                            image.postOnAnimation { image.postOnAnimation {
                                invoke.resolve(JSObject().put("token", token))
                            } }
                        } catch (error: Exception) {
                            bitmap.recycle()
                            invoke.reject("Cannot cover page: ${error.message}")
                        }
                    }, Handler(Looper.getMainLooper()))
            } catch (error: IllegalArgumentException) {
                bitmap.recycle()
                invoke.reject("Cover region out of bounds: ${error.message}")
            }
        }
    }

    @Command
    fun uncover_webview_region(invoke: Invoke) {
        val args = invoke.parseArgs(UncoverWebviewRegionArgs::class.java)
        activity.runOnUiThread {
            pageCovers.remove(args.token)?.let { (popup, bitmap) ->
                popup.dismiss()
                bitmap.recycle()
            }
            invoke.resolve()
        }
    }

    // Handwriting (issue #3673). Vendor stylus SDKs stay behind
    // PenInputController; see PenInputController.kt.
    private val penController: PenInputController by lazy { PenInputControllerFactory.create() }

    @Command
    fun query_pen_capabilities(invoke: Invoke) {
        val ret = JSObject()
        ret.put("isBoox", penController.isBooxDevice())
        ret.put("rawDrawing", penController.canRawDraw())
        ret.put("nativeInk", penController.paintsInk())
        invoke.resolve(ret)
    }

    @InvokeArg
    class StartRawDrawingArgs {
        var left: Double = 0.0
        var top: Double = 0.0
        var width: Double = 0.0
        var height: Double = 0.0
        var strokeWidth: Double = 1.0
        var strokeColor: String = "#000000"
        var marker: Boolean = false
        var erasing: Boolean = false
        var excludes: List<PenRectArgs> = emptyList()
    }

    @InvokeArg
    class PenRectArgs {
        var left: Double = 0.0
        var top: Double = 0.0
        var width: Double = 0.0
        var height: Double = 0.0
    }

    /** Region and stroke width arrive in CSS px; the pen SDK works in view px. */
    @Command
    fun start_raw_drawing(invoke: Invoke) {
        val args = invoke.parseArgs(StartRawDrawingArgs::class.java)
        val webView = webViewRef ?: return invoke.reject("WebView not ready")
        val density = webView.resources.displayMetrics.density
        val color = try {
            android.graphics.Color.parseColor(args.strokeColor)
        } catch (_: IllegalArgumentException) {
            android.graphics.Color.BLACK
        }
        activity.runOnUiThread {
            penController.start(
                webView,
                PenRegion(
                    (args.left * density).toFloat(),
                    (args.top * density).toFloat(),
                    (args.width * density).toFloat(),
                    (args.height * density).toFloat(),
                ),
                PenStyle(
                    widthPx = (args.strokeWidth * density).toFloat(),
                    color = color,
                    marker = args.marker,
                    erasing = args.erasing,
                    excludes = args.excludes.map {
                        PenRegion(
                            (it.left * density).toFloat(),
                            (it.top * density).toFloat(),
                            (it.width * density).toFloat(),
                            (it.height * density).toFloat(),
                        )
                    },
                ),
            ) { points, kind -> emitPenBatch(points, kind, density) }
            invoke.resolve()
        }
    }

    @Command
    fun stop_raw_drawing(invoke: Invoke) {
        activity.runOnUiThread {
            penController.stop()
            invoke.resolve()
        }
    }

    private fun emitPenBatch(points: List<PenPoint>, kind: PenEventKind, density: Float) {
        val arr = JSArray()
        for (p in points) {
            val o = JSObject()
            o.put("x", p.x / density)
            o.put("y", p.y / density)
            o.put("pressure", p.pressure)
            arr.put(o)
        }
        val payload = JSObject()
        payload.put("kind", kind.name)
        payload.put("points", arr)
        triggerEvent("pen-stroke-batch", payload)
    }
}

@app.tauri.annotation.InvokeArg
class SyncPassphraseSetArgs {
    lateinit var passphrase: String
}

@app.tauri.annotation.InvokeArg
class SecureItemSetArgs {
    lateinit var key: String
    lateinit var value: String
}

@app.tauri.annotation.InvokeArg
class SecureItemGetArgs {
    lateinit var key: String
}

@InvokeArg
class WebBrowserCookiesArgs {
    lateinit var url: String
    var setCookies: Array<String>? = null
}
