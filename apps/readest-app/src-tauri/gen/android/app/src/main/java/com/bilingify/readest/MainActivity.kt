package com.bilingify.readest

import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.ActionMode
import android.view.KeyEvent
import android.view.MotionEvent
import android.webkit.WebView
import android.net.Uri
import android.util.Log
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.app.ActivityManager
import android.content.res.Configuration
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import com.readest.native_bridge.HyperOsPenEngine
import com.readest.native_bridge.KeyDownInterceptor
import com.readest.native_bridge.LaunchPlaceholderHost
import com.readest.native_bridge.LaunchTheme
import com.readest.native_bridge.NativeBridgePlugin
import com.readest.native_bridge.PenEngine
import com.readest.native_bridge.SelectionMenuSuppressor

internal fun shouldCaptureNativeLearnKey(keyCode: Int): Boolean = when (keyCode) {
    KeyEvent.KEYCODE_VOLUME_DOWN,
    KeyEvent.KEYCODE_VOLUME_UP,
    KeyEvent.KEYCODE_MEDIA_NEXT,
    KeyEvent.KEYCODE_MEDIA_PREVIOUS,
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
    KeyEvent.KEYCODE_MEDIA_REWIND -> true
    else -> false
}

private fun isVolumeKey(keyCode: Int): Boolean =
    keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN

// A volume key whose DOWN is intercepted must have its UP intercepted too.
// BOOX firmware changes the volume on the key's UP, so a page turn intercepted
// on DOWN alone still changed the volume when the button was released.
internal class ConsumedKeyTracker {
    private val consumed = mutableSetOf<Int>()

    fun onDownConsumed(keyCode: Int) {
        consumed.add(keyCode)
    }

    // A DOWN that goes to the system clears any stale entry (an UP that never
    // arrived, e.g. after a focus change), so its own UP is not swallowed.
    fun onDownPassedThrough(keyCode: Int) {
        consumed.remove(keyCode)
    }

    fun shouldConsumeUp(keyCode: Int): Boolean = consumed.remove(keyCode)
}

class MainActivity : TauriActivity(), KeyDownInterceptor, LaunchPlaceholderHost {
    private var wv: WebView? = null
    private val consumedVolumeKeys = ConsumedKeyTracker()
    private val barrelEraser = StylusBarrelEraser()
    private val pinchRestart by lazy {
        PinchRestart(resources.displayMetrics.density) { super.dispatchTouchEvent(it) }
    }
    private var interceptVolumeKeysEnabled = false
    private var interceptBackKeyEnabled = false
    private var interceptPageTurnerKeysEnabled = false
    private var keyLearnModeEnabled = false
    // System pen engines (#7875); another vendor's engine is added to this list.
    private val penEngines: List<PenEngine> by lazy { listOf(HyperOsPenEngine(this)) }
    // touchmove fires continuously; throttle its dispatch to ~10/s since each one
    // is an evaluateJavascript round-trip into the WebView.
    private val touchMoveThrottleMs = 100L
    private var lastTouchMoveTime = 0L
    // The last throttled touchmove, sent late unless another touch event follows:
    // a finger that stops sends no more of them, and the page has to know where
    // it is.
    private val lateTouchMoveHandler = Handler(Looper.getMainLooper())
    // #3297: on Android 14+ the window can gain focus before the WebView has
    // loaded/painted its first frame, leaving a blank screen. Force a single
    // repaint as soon as both the window has focus and the WebView exists —
    // whichever happens last — so the compositor draws the initial frame.
    private var hasWindowFocus = false
    private var didInitialInvalidate = false
    private var loadingDotsView: EinkLoadingDotsView? = null
    private var launchContentReady = false
    private var pendingWebViewBgColor: Int? = null
    private val launchFallbackHandler = Handler(Looper.getMainLooper())
    private val launchFallbackRunnable = Runnable { onLaunchContentReady() }

    override fun onWebViewCreate(webView: WebView) {
        wv = webView
        // E-ink: keep the WebView transparent until the page paints its own
        // background, so the native EinkLoadingDotsView behind it stays visible
        // through the WebView attach gap. LCD phones keep the opaque themed color.
        webView.setBackgroundColor(
            if (isEinkDevice() && !launchContentReady) Color.TRANSPARENT else LaunchTheme.color(this)
        )
        // WryActivity may call setContentView(webView) after onCreate; attach
        // immediately and re-check after the current layout pass so the dots
        // view stays at index 0 behind the WebView.
        installEinkLoadingDots()
        webView.post { installEinkLoadingDots() }
        // requestFocus() out of touch mode (after a hardware page-turn key)
        // otherwise focuses the page's first focusable node, the a11y skip link
        // at the section start, and scrolls the reader there on every wake (#6967).
        webView.settings.setNeedInitialFocus(false)
        ensureInitialPaint()
        focusWebView()
        // #8220: a selection-handle drag never reaches dispatchTouchEvent.
        SelectionMenuSuppressor.onHandleDrag = { dragging ->
            webView.evaluateJavascript("window.onNativeSelectionHandleDrag?.($dragging)", null)
        }
    }

    // After a cold launch (e.g. a widget tap) nothing holds focus, so the first
    // hardware page-turn key only moves focus into the page and is lost (and
    // focus lands on the a11y skip link, resetting the page to the chapter start).
    private fun focusWebView() {
        if (hasWindowFocus) wv?.requestFocus()
    }

    private fun ensureInitialPaint() {
        val webView = wv ?: return
        if (didInitialInvalidate || !hasWindowFocus) return
        didInitialInvalidate = true
        webView.post { webView.invalidate() }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            hasWindowFocus = true
            ensureInitialPaint()
            focusWebView()
        }
    }

    private val keyEventMap = mapOf(
        KeyEvent.KEYCODE_BACK to "Back",
        KeyEvent.KEYCODE_VOLUME_DOWN to "VolumeDown",
        KeyEvent.KEYCODE_VOLUME_UP to "VolumeUp"
    )

    private val mediaKeyMap = mapOf(
        KeyEvent.KEYCODE_MEDIA_NEXT to "MediaNext",
        KeyEvent.KEYCODE_MEDIA_PREVIOUS to "MediaPrevious",
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "MediaPlayPause",
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "MediaFastForward",
        KeyEvent.KEYCODE_MEDIA_REWIND to "MediaRewind"
    )

    private fun keyNameFor(keyCode: Int): String =
        keyEventMap[keyCode] ?: mediaKeyMap[keyCode] ?: "Keycode$keyCode"

    private fun forwardKeyToWebView(keyName: String, keyCode: Int) {
        wv?.evaluateJavascript(
            """try { window.onNativeKeyDown("$keyName", $keyCode); } catch (_) {}""",
            null
        )
    }

    override fun interceptVolumeKeys(enabled: Boolean) {
        Log.d("MainActivity", "Intercept volume keys: $enabled")
        interceptVolumeKeysEnabled = enabled
    }

    override fun interceptBackKey(enabled: Boolean) {
        Log.d("MainActivity", "Intercept back key: $enabled")
        interceptBackKeyEnabled = enabled
    }

    override fun interceptPageTurnerKeys(enabled: Boolean) {
        Log.d("MainActivity", "Intercept page turner keys: $enabled")
        interceptPageTurnerKeysEnabled = enabled
    }

    override fun setKeyLearnMode(enabled: Boolean) {
        Log.d("MainActivity", "Key learn mode: $enabled")
        keyLearnModeEnabled = enabled
    }

    // #5427: Chromium presents the system text-selection toolbar
    // (Copy / Share / Select all) through paths that never fire a cancelable
    // contextmenu event, so it can cover Readest's own annotation toolbar.
    // While the JS side keeps the flag set (reader text is selected), hand
    // the framework a no-op ActionMode so the floating toolbar is never
    // built; selection and drag handles are unaffected.
    override fun onWindowStartingActionMode(
        callback: ActionMode.Callback?,
        type: Int
    ): ActionMode? {
        return SelectionMenuSuppressor.onWindowStartingActionMode(window?.decorView, callback, type)
            ?: super.onWindowStartingActionMode(callback, type)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val action = when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> "touchstart"
            MotionEvent.ACTION_UP -> "touchend"
            MotionEvent.ACTION_CANCEL -> "touchcancel"
            MotionEvent.ACTION_POINTER_DOWN -> "touchstart"
            MotionEvent.ACTION_POINTER_UP -> "touchend"
            MotionEvent.ACTION_MOVE -> "touchmove"
            else -> null
        }

        // touchmove fires continuously; throttle its dispatch to ~10/s (each one
        // is an evaluateJavascript round-trip). down/up/cancel always go through.
        val sinceLastMove = event.eventTime - lastTouchMoveTime
        val throttledMove = action == "touchmove" && sinceLastMove < touchMoveThrottleMs
        if (action == "touchmove" && !throttledMove) {
            lastTouchMoveTime = event.eventTime
        }

        action?.let { eventType ->
            val pointerIndex = event.actionIndex
            val pointerId = event.getPointerId(pointerIndex)
            val x = event.getX(pointerIndex)
            val y = event.getY(pointerIndex)
            val pressure = event.getPressure(pointerIndex)

            val script = """
                try {
                    if (window.onNativeTouch) {
                        window.onNativeTouch({
                            type: "$eventType",
                            pointerId: $pointerId,
                            x: $x,
                            y: $y,
                            pressure: $pressure,
                            pointerCount: ${event.pointerCount},
                            timestamp: ${event.eventTime}
                        });
                    }
                } catch (err) {
                    console.error('Native touch error:', err);
                }
                """.trimIndent()
            lateTouchMoveHandler.removeCallbacksAndMessages(null)
            if (throttledMove) {
                val sendLate = Runnable {
                    lastTouchMoveTime = SystemClock.uptimeMillis()
                    wv?.evaluateJavascript(script, null)
                }
                lateTouchMoveHandler.postDelayed(sendLate, touchMoveThrottleMs - sinceLastMove)
            } else {
                wv?.evaluateJavascript(script, null)
            }
        }

        val startsPinch = pinchRestart.startsPinch(event)
        val converted = barrelEraser.convert(event)
        return try {
            super.dispatchTouchEvent(converted ?: event)
        } finally {
            converted?.recycle()
            if (startsPinch) {
                wv?.evaluateJavascript("window.onNativePinch?.()") {
                    pinchRestart.restart(it == "true")
                }
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_UP && consumedVolumeKeys.shouldConsumeUp(event.keyCode)) {
            return true
        }
        if (event.action == KeyEvent.ACTION_DOWN) {
            val keyCode = event.keyCode

            // Pen gestures are always forwarded, like Apple Pencil on iOS: JS
            // binds them and turns pages without any interception. A held
            // gesture auto-repeats, so forward only its first DOWN.
            val penKeyName = penEngines.firstNotNullOfOrNull { it.gestureKeyName(keyCode, event.source) }
            if (penKeyName != null) {
                if (event.repeatCount == 0) forwardKeyToWebView(penKeyName, keyCode)
                return true
            }

            // Only keys forwarded natively at runtime are learned natively.
            // Keyboard, D-pad, and remote keys continue to WebView so their
            // DOM identity and complete modifier chord are preserved.
            if (keyLearnModeEnabled && shouldCaptureNativeLearnKey(keyCode)) {
                forwardKeyToWebView(keyNameFor(keyCode), keyCode)
                if (isVolumeKey(keyCode)) consumedVolumeKeys.onDownConsumed(keyCode)
                return true
            }

            // Hardware page turner: intercept media keys when enabled.
            if (interceptPageTurnerKeysEnabled && mediaKeyMap.containsKey(keyCode)) {
                forwardKeyToWebView(mediaKeyMap[keyCode]!!, keyCode)
                return true
            }

            val keyName = keyEventMap[keyCode]
            if (keyName != null) {
                val shouldIntercept = when (keyCode) {
                    KeyEvent.KEYCODE_BACK -> interceptBackKeyEnabled
                    KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN ->
                        interceptVolumeKeysEnabled
                    else -> false
                }

                if (shouldIntercept) {
                    forwardKeyToWebView(keyName, keyCode)
                    if (isVolumeKey(keyCode)) consumedVolumeKeys.onDownConsumed(keyCode)
                    return true
                }
            }
            consumedVolumeKeys.onDownPassedThrough(keyCode)
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        val keyName = keyEventMap[keyCode]
        if (keyName != null) {
            wv?.evaluateJavascript(
                """
                try {
                    window.onNativeKeyDown("$keyName", $keyCode)
                } catch (err) {
                    false
                }
                """.trimIndent()
            ) { result ->
              run {
                if (result.equals("true", ignoreCase = true)) {
                  Log.d("Key Event", "Key event $keyName intercepted")
                }
              }
            }
            return when (keyCode) {
              KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN -> {
                  if (interceptVolumeKeysEnabled) {
                      true
                  } else {
                      super.onKeyDown(keyCode, event)
                  }
              }
              KeyEvent.KEYCODE_BACK -> {
                  if (interceptBackKeyEnabled) {
                      true
                  } else {
                      super.onKeyDown(keyCode, event)
                  }
              }
              else -> super.onKeyDown(keyCode, event)
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    companion object {
        init {
            System.loadLibrary("readestlib")
        }
        private const val LAUNCH_FALLBACK_TIMEOUT_MS = 15_000L
        private var cachedIsEink: Boolean? = null
    }

    // E-ink gate for the transparent WebView: the device-class detection
    // mirrors Rust's android::is_eink_device (src-tauri/src/eink_identity.rs)
    // through the EinkIdentity.kt port in this package, so the startup layer
    // and the host Rust side agree on the device class.
    private fun isEinkDevice(): Boolean {
        cachedIsEink?.let { return it }
        val manufacturer = (readSystemProperty("ro.product.manufacturer") ?: Build.MANUFACTURER)
            .lowercase()
        val brand = (readSystemProperty("ro.product.brand") ?: Build.BRAND).lowercase()
        val model = (readSystemProperty("ro.product.model") ?: Build.MODEL).lowercase()
        val device = (readSystemProperty("ro.product.device") ?: Build.DEVICE).lowercase()
        val isEink = isEinkIdentity(manufacturer, brand, model, device) ||
            readSystemProperty("ro.eink.support")?.let { it == "1" || it.lowercase() == "true" } == true ||
            readSystemProperty("ro.onyx.devicename") != null
        cachedIsEink = isEink
        return isEink
    }

    private fun readSystemProperty(prop: String): String? = try {
        val get = Class
            .forName("android.os.SystemProperties")
            .getMethod("get", String::class.java)
        (get.invoke(null, prop) as? String)?.takeIf { it.isNotEmpty() }
    } catch (e: Exception) {
        null
    }

    // The launcher entries live on activity aliases so e-ink hardware uses the
    // monochrome icon while other devices keep the color application icon. The
    // enabled state persists, so only the first exit on a device writes it. Call it
    // when the user backs out of Readest, not while it is open: Android closes the
    // task of an alias that is disabled, and the launcher starts Readest through one.
    private fun syncEinkLauncherAlias() {
        val pkg = packageName
        val defaultAlias = ComponentName(pkg, "$pkg.LauncherDefault")
        val einkAlias = ComponentName(pkg, "$pkg.LauncherEink")
        val wantEink = isEinkDevice()
        try {
            val pm = packageManager
            val defaultState = pm.getComponentEnabledSetting(defaultAlias)
            val einkState = pm.getComponentEnabledSetting(einkAlias)
            val switchingToEink = wantEink &&
                (einkState != PackageManager.COMPONENT_ENABLED_STATE_ENABLED ||
                    defaultState != PackageManager.COMPONENT_ENABLED_STATE_DISABLED)
            val restoringDefault = !wantEink &&
                (defaultState == PackageManager.COMPONENT_ENABLED_STATE_DISABLED ||
                    einkState == PackageManager.COMPONENT_ENABLED_STATE_ENABLED)
            if (!switchingToEink && !restoringDefault) return
            val enableAlias = if (wantEink) einkAlias else defaultAlias
            val disableAlias = if (wantEink) defaultAlias else einkAlias
            pm.setComponentEnabledSetting(
                enableAlias,
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP
            )
            pm.setComponentEnabledSetting(
                disableAlias,
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            )
            Log.i(
                "MainActivity",
                "Switched launcher alias to ${enableAlias.shortClassName} " +
                    "(default=$defaultState, eink=$einkState)"
            )
        } catch (e: Exception) {
            Log.w("MainActivity", "Failed to sync launcher alias", e)
        }
    }

    override fun setLaunchBackgroundColor(color: Int) {
        runOnUiThread {
            if (isEinkDevice() && !launchContentReady) {
                pendingWebViewBgColor = color
            } else {
                wv?.setBackgroundColor(color)
            }
        }
    }

    override fun onLaunchContentReady() {
        runOnUiThread {
            if (launchContentReady) return@runOnUiThread
            launchContentReady = true
            launchFallbackHandler.removeCallbacks(launchFallbackRunnable)
            if (!isEinkDevice()) return@runOnUiThread
            loadingDotsView?.stop()
            wv?.setBackgroundColor(pendingWebViewBgColor ?: LaunchTheme.color(this))
            pendingWebViewBgColor = null
            loadingDotsView?.visibility = View.GONE
        }
    }

    private fun installEinkLoadingDots() {
        if (!isEinkDevice()) return
        val content = findViewById<FrameLayout>(android.R.id.content) ?: return
        val existing = loadingDotsView
        if (existing != null) {
            if (existing.parent !== content) {
                (existing.parent as? ViewGroup)?.removeView(existing)
                val sizePx = (120f * resources.displayMetrics.density).toInt()
                content.addView(existing, 0, FrameLayout.LayoutParams(sizePx, sizePx, Gravity.CENTER))
            }
            if (!launchContentReady) {
                existing.start()
            }
            return
        }
        val sizePx = (120f * resources.displayMetrics.density).toInt()
        val dots = EinkLoadingDotsView(context = this, bgColor = LaunchTheme.color(this))
        content.addView(dots, 0, FrameLayout.LayoutParams(sizePx, sizePx, Gravity.CENTER))
        dots.start()
        loadingDotsView = dots
        launchFallbackHandler.postDelayed(launchFallbackRunnable, LAUNCH_FALLBACK_TIMEOUT_MS)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        LaunchTheme.applyTo(this)
        if (isEinkDevice()) {
            // Replace the static 120 dp book windowBackground with a plain themed
            // backdrop on e-ink so the animated EinkLoadingDotsView behind the
            // transparent WebView sits on a clean surface without a ghosted book.
            window.setBackgroundDrawable(ColorDrawable(LaunchTheme.color(this)))
        }
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        installEinkLoadingDots()
        NativeBridgePlugin.replaceDestroyed(this, recreated = savedInstanceState != null)

        handleIncomingIntent(intent)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            setTaskDescription(
                ActivityManager.TaskDescription(
                    getString(R.string.app_name),
                    null,
                    Color.TRANSPARENT
                )
            )
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                OnBackInvokedCallback {
                    Log.d("MainActivity", "Back invoked callback triggered ${interceptBackKeyEnabled}")
                    if (interceptBackKeyEnabled) {
                        Log.d("MainActivity", "Back intercepted (OnBackInvokedCallback)")
                        wv?.evaluateJavascript(
                            """window.onNativeKeyDown("Back", ${KeyEvent.KEYCODE_BACK});""",
                            null
                        )
                    } else {
                        syncEinkLauncherAlias()
                        finish()
                    }
                }
            )
        }

        onBackPressedDispatcher.addCallback(this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (interceptBackKeyEnabled) {
                        Log.d("MainActivity", "Back intercepted (OnBackPressedDispatcher)")
                        wv?.evaluateJavascript(
                            """window.onNativeKeyDown("Back", ${KeyEvent.KEYCODE_BACK});""",
                            null
                        )
                    } else {
                        syncEinkLauncherAlias()
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        )
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)

        // Routed through the companion so a file-picker result that arrives
        // before Tauri has instantiated the plugin (activity recreated after
        // a process death behind the picker, #1217) is stashed and replayed
        // from load() instead of being dropped.
        NativeBridgePlugin.deliverActivityResult(requestCode, resultCode, data)
    }

    // A pen engine sends its gestures to the registered app instead of the
    // system, so hold the registration only while Readest is in front.
    override fun onResume() {
        super.onResume()
        penEngines.forEach { it.register() }
        installEinkLoadingDots()
    }

    override fun onPause() {
        loadingDotsView?.stop()
        penEngines.forEach { it.unregister() }
        super.onPause()
    }

    override fun onDestroy() {
        launchFallbackHandler.removeCallbacks(launchFallbackRunnable)
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        // A file opened right after the app was started can arrive before the
        // plugins are there. They read the activity's intent when they load.
        setIntent(intent)
        super.onNewIntent(intent)
        intent?.let { handleIncomingIntent(it) }
    }

    private fun handleIncomingIntent(intent: Intent) {
        when (intent.action) {
            Intent.ACTION_SEND -> {
                if (intent.type != null) {
                    // Browsers share article URLs as ACTION_SEND with
                    // type "text/plain" and the URL in EXTRA_TEXT. File
                    // shares (epub, pdf, etc.) put a content:// URI in
                    // EXTRA_STREAM. Try text first; on a miss fall back
                    // to the file path so the existing behaviour is
                    // preserved.
                    if (!handleSharedText(intent)) {
                        handleSingleFile(intent)
                    }
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                if (intent.type != null) {
                    handleMultipleFiles(intent)
                }
            }
        }
    }

    /**
     * Read the first http(s) URL out of `EXTRA_TEXT` and emit it on the
     * existing `shared-intent` event so the JS layer can clip it through
     * the same path that handles file shares.
     *
     * Returns true when a URL was found and dispatched; false when there
     * was no usable URL so the caller can try the file-share path.
     */
    private fun handleSharedText(intent: Intent): Boolean {
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim() ?: return false
        // Browsers usually share just the URL, but some prepend a page
        // title or a tracker preamble. Pick the first http(s) token.
        val url = text.split(Regex("\\s+"))
            .firstOrNull { it.startsWith("http://") || it.startsWith("https://") }
            ?: return false
        val payload = JSObject().apply {
            val urls = JSArray()
            urls.put(url)
            put("urls", urls)
        }
        NativeBridgePlugin.getInstance()?.triggerEvent("shared-intent", payload)
        return true
    }

    private fun handleSingleFile(intent: Intent) {
        val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        uri?.let { fileUri ->
            val payload = JSObject().apply {
                var urls = JSArray()
                urls.put(fileUri.toString())
                put("urls", urls)
            }
            NativeBridgePlugin.getInstance()?.triggerEvent("shared-intent", payload)
        }
    }

    private fun handleMultipleFiles(intent: Intent) {
        val uris = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
        uris?.let { fileUris ->
            val payload = JSObject().apply {
                var urls = JSArray()
                fileUris.forEach { urls.put(it.toString()) }
                put("urls", urls)
            }
            NativeBridgePlugin.getInstance()?.triggerEvent("shared-intent", payload)
        }
    }
}
