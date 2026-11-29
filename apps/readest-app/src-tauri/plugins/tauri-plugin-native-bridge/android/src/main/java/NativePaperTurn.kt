package com.readest.native_bridge

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.Gravity
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.PopupWindow
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.roundToInt

@InvokeArg
class NativePaperArgs {
    var op = ""
    var owner = 0
    var generation = 0
    var requestId = 0
    var turnId = 0
    var released = false
    var key = ""
    var destination = ""
    var x = 0f; var y = 0f; var width = 0f; var height = 0f
    var forward = true; var rtl = false
    var progress = 0f; var grabY = 0.5f
    var commit = false; var velocity = 0f
    var columns = 1
    var flip = false
}

/** CSS px -> WebView px as [left, top, width, height]. The CSS viewport can
 * overhang the WebView (412.19 CSS px x 2.625 = 1082 px on a 1080 px screen).
 * PixelCopy clips that overhang and stretches the rest over the whole bitmap,
 * so the snapshot drew about 2 px larger than the live page. */
internal fun webViewRegion(x: Float, y: Float, width: Float, height: Float, density: Float,
                           viewWidth: Int, viewHeight: Int): IntArray {
    val left = (x * density).roundToInt().coerceIn(0, viewWidth)
    val top = (y * density).roundToInt().coerceIn(0, viewHeight)
    val right = ((x + width) * density).roundToInt().coerceIn(left, viewWidth)
    val bottom = ((y + height) * density).roundToInt().coerceIn(top, viewHeight)
    return intArrayOf(left, top, right - left, bottom - top)
}

/** Lossless native pages -> resident GL textures -> native touch/vsync.
 * Only commands, page identities and completion acknowledgements cross IPC. */
internal class NativePaperTurn(private val activity: Activity, private val webView: WebView) {
    private val main = Handler(Looper.getMainLooper())
    private val choreographer = Choreographer.getInstance()
    private var view: PaperSurface? = null
    private var hostContainer: FrameLayout? = null
    private var popup: PopupWindow? = null
    @Volatile private var owner = 0
    @Volatile private var generation = 0
    private var surfaceGeneration = 0
    @Volatile private var active = false
    private var dragging = false
    private var turnId = 0
    private var bufferedRelease = false
    private var dirtyAfterFinish = false
    private var current = ""
    private var destination = ""
    private var forward = true
    private var rtl = false
    private var progress = 0f
    private var grabY = 0.5f
    private var width = 1
    private var height = 1
    private var finger = false
    private var trackNativeTouch = false
    private var downX = 0f; private var downY = 0f
    private var lastX = 0f; private var lastY = 0f
    private var drawScheduled = false
    private var cancelled = false
    private var completeRequested = false
    private var animation: Choreographer.FrameCallback? = null
    private var animationPending: Pending? = null
    private var animationTarget = 0f
    // Page Flip: the sheet's physics run here; the view only draws its frames.
    private val flip = PageFlipModel()
    private val flipFrame = FloatArray(PageFlipModel.FRAME_SIZE)
    private var flipping = false
    private var flipVisible = true
    private var flipGrabX = 0.9
    private var regionX = 0
    private var regionY = 0
    private var columns = 1
    private var fingerDirty = false
    private var curlSkips = 0
    private val pending = LinkedHashSet<Pending>()
    private val captures = ConcurrentHashMap<Int, Pending>()
    private val latestCapture = ConcurrentHashMap<String, Int>()
    private val abortedRequests = LinkedHashSet<String>()
    private val requestKeys = LinkedHashMap<Int, String>()
    private val uploadedRequests = LinkedHashSet<Int>()

    private inner class Pending(val complete: (JSObject?, String?) -> Unit) {
        @Volatile var live = true
        private val deadline = Runnable { if (live) failAll("Native page frame timed out") }
        init { pending.add(this); main.postDelayed(deadline, 3000) }
        fun pauseDeadline() {
            if (live) main.removeCallbacks(deadline)
        }
        fun renewDeadline() {
            if (!live) return
            main.removeCallbacks(deadline)
            main.postDelayed(deadline, 3000)
        }
        /** Complete a bridge request once and remove its timeout. */
        fun resolve(result: JSObject = JSObject()) {
            if (!live) return
            live = false; main.removeCallbacks(deadline); pending.remove(this)
            complete(result, null)
        }
        /** Reject a bridge request once and remove its timeout. */
        fun reject(message: String) {
            if (!live) return
            live = false; main.removeCallbacks(deadline); pending.remove(this)
            complete(null, message)
        }
    }

    /** Tear down the failed scene and reject every outstanding request. */
    private fun failAll(message: String) {
        animation?.let { choreographer.removeFrameCallback(it) }; animation = null
        animationPending = null; active = false; dragging = false; cancelled = true
        surfaceGeneration++
        popup?.dismiss(); popup = null; hostContainer = null
        view?.onFailure = null; view?.dispose(); view = null
        owner = 0
        pending.toList().forEach { it.reject(message) }
        captures.clear(); latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear()
    }

    private fun idleAlpha(): Float = if (view?.needsLowAlphaKeepAlive == true) 0.004f else 0f

    /** Wait for the live WebView visual state and committed window frame before handoff. */
    private fun presented(p: Pending, action: () -> Unit) {
        if (!webView.isAttachedToWindow || activity.isDestroyed || activity.isFinishing) {
            failAll("WebView not available for native paper"); return
        }
        webView.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
            override fun onComplete(id: Long) {
                if (!p.live) return
                if (Build.VERSION.SDK_INT >= 29 && webView.isHardwareAccelerated) {
                    webView.viewTreeObserver.registerFrameCommitCallback { main.post { if (p.live) action() } }
                } else webView.postOnAnimation { webView.postOnAnimation { if (p.live) action() } }
                webView.invalidate()
            }
        })
    }

    /** Wait for two UI frames before acknowledging a newly drawn native cover. */
    private fun painted(p: Pending, action: () -> Unit) {
        webView.postOnAnimation { webView.postOnAnimation { if (p.live) action() } }
    }

    /** Direct HWUI surfaces render in the PopupWindow and only need their own frame commit. */
    private fun coverPresented(p: Pending, action: () -> Unit) {
        val host = view?.host
        if (host != null && view?.supportsSyncScene == true) {
            if (Build.VERSION.SDK_INT >= 29 && host.isAttachedToWindow && host.isHardwareAccelerated) {
                host.viewTreeObserver.registerFrameCommitCallback { main.post { if (p.live) action() } }
                host.invalidate()
            } else {
                host.postOnAnimation { if (p.live) action() }
            }
            return
        }
        painted(p, action)
    }

    /** Convert the command's CSS rect to WebView pixels, clipped to the WebView. */
    private fun region(args: NativePaperArgs) = webViewRegion(args.x, args.y, args.width, args.height,
        webView.resources.displayMetrics.density, webView.width, webView.height)

    /**
     * API 33+ single-column layouts draw Curl and Page Flip with HWUI's RuntimeShader:
     * no second thread, no SurfaceTexture queue, and no presentation handshake.
     * Two-column spreads and API < 33 fall back to the EGL TextureView surface.
     */
    private fun createSurface(forceGl: Boolean = false): PaperSurface {
        if (!forceGl && PREFER_RUNTIME_SURFACE && Build.VERSION.SDK_INT >= 33) {
            val runtime = runCatching { NativePaperRuntimeView(activity) }.getOrNull()
            if (runtime != null) {
                if (runtime.isUsable) return runtime
                runtime.dispose()
            }
        }
        return NativePaperView(activity)
    }

    /** Switch between RuntimeShader and EGL surface bidirectionally when spreads or fallbacks need it,
     * invoking [onReady] once all transferred page bitmaps have finished uploading onto the new surface. */
    private fun ensureSurfaceFor(needsSpread: Boolean, needsFlip: Boolean, onReady: () -> Unit) {
        val currentSurface = view ?: run { onReady(); return }
        val container = hostContainer ?: run { onReady(); return }
        val canUseRuntime = PREFER_RUNTIME_SURFACE && Build.VERSION.SDK_INT >= 33
        val nextSurface: PaperSurface = when {
            needsSpread -> {
                if (currentSurface !is NativePaperView) createSurface(forceGl = true)
                else { onReady(); return }
            }
            canUseRuntime -> {
                if (currentSurface is NativePaperRuntimeView) {
                    if (needsFlip && !currentSurface.supportsFlip) createSurface(forceGl = true)
                    else { onReady(); return }
                } else {
                    val runtime = runCatching { NativePaperRuntimeView(activity) }.getOrNull()
                    if (runtime != null && runtime.isUsable && (!needsFlip || runtime.supportsFlip)) {
                        runtime
                    } else {
                        runtime?.dispose()
                        onReady()
                        return
                    }
                }
            }
            else -> { onReady(); return }
        }
        val switchGen = ++surfaceGeneration
        val savedBitmaps = currentSurface.takeBitmaps()
        val prevAlpha = currentSurface.windowAlpha
        nextSurface.windowAlpha = when {
            prevAlpha > 0.01f -> prevAlpha
            nextSurface.needsLowAlphaKeepAlive -> 0.004f
            else -> 0f
        }
        nextSurface.onFailure = { failAll("Native paper: ${it.message}") }
        container.removeAllViews()
        container.addView(
            nextSurface.host,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        view = nextSurface
        currentSurface.onFailure = null
        currentSurface.dispose()
        if (savedBitmaps.isEmpty()) {
            onReady()
            return
        }
        // Upload cached bitmaps onto the replacement surface and wait for them to commit
        // before starting the scene (RuntimeShader uploads promote to HARDWARE asynchronously).
        var remaining = savedBitmaps.size
        val validTransfer = { view === nextSurface && surfaceGeneration == switchGen }
        for ((k, bmp) in savedBitmaps) {
            if (bmp.isRecycled) {
                if (--remaining == 0) onReady()
                continue
            }
            nextSurface.upload(k, bmp, validTransfer, recycleBitmap = true) { _, _, _ ->
                if (--remaining == 0) onReady()
            }
        }
    }

    /** Create or resize the native cover, refusing a competing owner during an active turn. */
    private fun ensureRegion(args: NativePaperArgs, keep: Pending): Boolean {
        if (owner != args.owner) {
            // A competing idle capture must not tear down the active reader.
            if (active) return false
            pending.toList().filter { it !== keep }.forEach { it.resolve(JSObject().put("ready", false).put("cancelled", true)) }
            captures.clear(); latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear()
            surfaceGeneration++
            popup?.dismiss(); view?.onFailure = null; view?.dispose(); popup = null; hostContainer = null; view = null
            owner = args.owner; generation = args.generation
        }
        val (x, y, w, h) = region(args)
        check(w > 0 && h > 0) { "Empty native page region" }
        val screen = IntArray(2); webView.getLocationOnScreen(screen)
        val left = screen[0] + x
        val top = screen[1] + y
        if (view == null) {
            val surface = createSurface()
            surface.windowAlpha = if (surface.needsLowAlphaKeepAlive) 0.004f else 0f
            surface.onFailure = { failAll("Native paper: ${it.message}") }
            val container = FrameLayout(activity).apply {
                addView(
                    surface.host,
                    FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    )
                )
            }
            view = surface
            hostContainer = container
            popup = PopupWindow(container, w, h, false).apply {
                animationStyle = 0; enterTransition = null; exitTransition = null
                isTouchable = false; isClippingEnabled = false
                // Stay under the keyboard: Android drops IME touches that pass through this window (#7171).
                inputMethodMode = PopupWindow.INPUT_METHOD_NEEDED
                softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
                if (Build.VERSION.SDK_INT >= 29) setIsLaidOutInScreen(true)
                showAtLocation(webView, Gravity.TOP or Gravity.LEFT, left, top)
            }
        } else popup?.update(left, top, w, h)
        width = w; height = h; regionX = x; regionY = y
        return true
    }

    /** Dispatch an owner-scoped bridge command and settle its completion callback. */
    fun command(args: NativePaperArgs, invoke: Invoke) {
        command(args) { result, error -> if (error != null) invoke.reject(error) else invoke.resolve(result ?: JSObject()) }
    }

    /** Dispatch an owner-scoped bridge command and settle its completion callback. */
    internal fun command(args: NativePaperArgs, complete: (JSObject?, String?) -> Unit) {
        val p = Pending(complete)
        try {
            // IPC calls may reach Android out of order, including before this
            // reader has created its first surface. Retain owner-scoped aborts.
            if (args.op == "abortCapture") {
                abortedRequests.add("${args.owner}:${args.requestId}")
                while (abortedRequests.size > 64) abortedRequests.remove(abortedRequests.first())
                if (args.owner != owner) { p.resolve(); return }
            }
            if (args.op == "capture") {
                if (!ensureRegion(args, p)) { p.resolve(JSObject().put("ready", false)); return }
                generation = maxOf(generation, args.generation)
                capture(args, p)
                return
            }
            if (args.owner != owner) { p.resolve(JSObject().put("ready", false)); return }
            if (args.op in arrayOf("move", "animate", "complete", "cancel", "finish") && args.turnId != turnId) {
                p.resolve(JSObject().put("ready", false).put("cancelled", true)); return
            }
            generation = maxOf(generation, args.generation)
            when (args.op) {
                "abortCapture" -> {
                    captures.remove(args.requestId)?.resolve(JSObject().put("ready", false))
                    val key = requestKeys[args.requestId]
                    if (key != null && uploadedRequests.contains(args.requestId)) {
                        view?.drop(key, { latestCapture[key] == args.requestId }) {
                            latestCapture.remove(key, args.requestId)
                            p.resolve()
                        } ?: p.resolve()
                    } else p.resolve()
                }
                "cover" -> {
                    val surface = view
                    if (surface == null || active || animationPending != null) {
                        p.resolve(JSObject().put("ready", false)); return
                    }
                    turnId = args.turnId
                    dragging = false
                    columns = 1
                    current = args.key; destination = current; forward = true; progress = 0f; grabY = 0.5f
                    flipping = false; surface.setFlip(null)
                    surface.scene(current, current, true, false, 0f, 0.5f, 1) { error ->
                        if (!p.live) return@scene
                        if (error != null) failAll(error.message ?: "Native cover failed")
                        else { surface.windowAlpha = 1f; coverPresented(p) { p.resolve() } }
                    }
                }
                "idle" -> {
                    if (active || animationPending != null) { p.resolve(); return }
                    val coveredTurn = turnId
                    // Preview restoration has reached JS, but its WebView
                    // buffer may still contain the previous neighbouring page.
                    presented(p) {
                        if (turnId == coveredTurn && !active && animationPending == null) {
                            view?.windowAlpha = idleAlpha()
                        }
                        p.resolve()
                    }
                }
                "start" -> {
                    turnId = args.turnId
                    cancelled = false; completeRequested = false
                    ensureSurfaceFor(args.columns >= 2, args.flip) {
                        if (!p.live) return@ensureSurfaceFor
                        if (turnId != args.turnId) {
                            p.resolve(JSObject().put("ready", false).put("cancelled", true))
                            return@ensureSurfaceFor
                        }
                        val surface = view
                        if (surface == null) {
                            p.resolve(JSObject().put("ready", false)); return@ensureSurfaceFor
                        }
                        if (args.flip && args.columns < 2 && !surface.supportsFlip && surface is NativePaperView) {
                            surface.whenReady {
                                if (!p.live) return@whenReady
                                if (turnId == args.turnId) startScene(args, p)
                                else p.resolve(JSObject().put("ready", false).put("cancelled", true))
                            }
                        } else {
                            startScene(args, p)
                        }
                    }
                }
                "move" -> {
                    if (active && dragging && !finger && animationPending == null) {
                        progress = args.progress; grabY = args.grabY
                        if (flipping) dragFlip()
                        requestDraw()
                    }
                    p.resolve()
                }
                "animate" -> if (flipping) animateFlip(args, p) else animate(args, p)
                "complete" -> {
                    completeRequested = true
                    p.resolve()
                }
                "cancel" -> {
                    dragging = false
                    cancelled = true; animationTarget = 0f
                    if (animationPending != null) {
                        animationPending?.renewDeadline()
                        completeAnimation()
                    }
                    else {
                        progress = 0f
                        if (flipping) { flip.reset(); pushFlip() }
                        view?.windowAlpha = 0f; requestDraw()
                    }
                    p.resolve()
                }
                "finish" -> {
                    presented(p) {
                        if (args.turnId != turnId) {
                            p.resolve(JSObject().put("ready", false).put("cancelled", true)); return@presented
                        }
                        active = false; dragging = false
                        view?.windowAlpha = if (dirtyAfterFinish) 0f else idleAlpha()
                        if (dirtyAfterFinish) { view?.clear(false); dirtyAfterFinish = false }
                        p.resolve()
                    }
                }
                "invalidate" -> {
                    captures.values.toList().forEach { it.resolve(JSObject().put("ready", false)) }
                    captures.clear(); latestCapture.clear()
                    dirtyAfterFinish = active
                    if (!active) view?.windowAlpha = 0f
                    view?.clear(active)
                    p.resolve()
                }
                "dispose" -> { disposeExcept(p); p.resolve() }
                else -> p.reject("Unknown native paper command")
            }
        } catch (error: Exception) { failAll(error.message ?: "Native paper failed") }
        catch (error: OutOfMemoryError) { failAll("Not enough memory for native paper") }
    }

    /** Initialize curl or Page Flip physics once the backing surface is ready. */
    private fun startScene(args: NativePaperArgs, p: Pending) {
        val activeSurface = view
        if (activeSurface == null) {
            p.resolve(JSObject().put("ready", false).put("cancelled", true))
            return
        }
        current = args.key; destination = args.destination
        forward = args.forward; rtl = args.rtl; columns = args.columns
        progress = args.progress; grabY = args.grabY
        trackNativeTouch = finger && !args.released
        bufferedRelease = args.released && progress > 0f
        if (bufferedRelease) progress = progress.coerceAtMost(0.5f)
        // A spread turns as a curl.
        flipping = args.flip && args.columns < 2 && activeSurface.supportsFlip
        if (flipping) {
            // A forward sheet is held where the finger took it; a
            // backward one is taken by its free edge, off the page.
            flipGrabX = when {
                !forward -> 1.0
                trackNativeTouch -> ((downX - regionX) / width).toDouble().coerceIn(0.0, 1.0).let { if (rtl) 1 - it else it }
                else -> 0.9
            }
            if (args.released) flip.reset()
            else { flip.beginDrag(flipGrabX, grabY.toDouble(), seconds()); dragFlip() }
            pushFlip()
        } else activeSurface.setFlip(null)
        if (trackNativeTouch) updateFinger()
        activeSurface.scene(current, destination, forward, rtl, progress, grabY, args.columns) { error ->
            if (!p.live) return@scene
            if (error != null) failAll(error.message ?: "Native pages not ready")
            else if (cancelled) {
                // A cancel that overtook scene preparation already hid
                // the cover; animate and finish settle this scene hidden.
                active = true; dragging = false
                p.resolve(JSObject().put("touchTracked", false))
            } else {
                active = true; dragging = !bufferedRelease
                activeSurface.windowAlpha = 1f
                if (trackNativeTouch && finger) { updateFinger(); requestDraw() }
                p.resolve(JSObject().put("touchTracked", trackNativeTouch))
            }
        }
    }

    /** Capture the Activity pixels beneath the popup and upload a generation-checked page texture. */
    private fun capture(args: NativePaperArgs, p: Pending) {
        if (abortedRequests.remove("${args.owner}:${args.requestId}") || active) { p.resolve(JSObject().put("ready", false)); return }
        captures[args.requestId] = p
        latestCapture[args.key] = args.requestId
        requestKeys[args.requestId] = args.key
        while (requestKeys.size > 32) {
            val oldest = requestKeys.keys.first()
            requestKeys.remove(oldest); uploadedRequests.remove(oldest)
        }
        val valid = { p.live && owner == args.owner && generation == args.generation &&
            latestCapture[args.key] == args.requestId && !active }
        presented(p) {
            if (!valid()) { p.resolve(JSObject().put("ready", false)); return@presented }
            val location = IntArray(2); webView.getLocationInWindow(location)
            val (left, top, w, h) = region(args)
            val x = location[0] + left
            val y = location[1] + top
            val bitmap = try { Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888) }
                catch (error: OutOfMemoryError) { failAll("Not enough memory for native page bitmap"); return@presented }
            try {
                PixelCopy.request(activity.window, Rect(x, y, x + w, y + h), bitmap, { result ->
                    if (!valid() || result != PixelCopy.SUCCESS) {
                        bitmap.recycle(); captures.remove(args.requestId)
                        if (result != PixelCopy.SUCCESS && p.live) failAll("Native page PixelCopy failed: $result")
                        else p.resolve(JSObject().put("ready", false))
                    } else {
                      uploadedRequests.add(args.requestId)
                      view?.upload(args.key, bitmap, valid) { accepted, keys, error ->
                        captures.remove(args.requestId)
                        if (!p.live) return@upload
                        if (error != null) failAll(error.message ?: "Native page upload failed")
                        else p.resolve(
                            JSObject()
                                .put("ready", accepted)
                                .put("keys", JSArray().apply { keys.forEach { put(it) } })
                        )
                      } ?: run { bitmap.recycle(); p.resolve(JSObject().put("ready", false)) }
                    }
                }, main)
            } catch (error: Exception) { bitmap.recycle(); failAll(error.message ?: "Invalid native capture region") }
        }
    }

    /** Track the latest native finger position without consuming WebView touches. */
    fun touch(event: MotionEvent) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x; downY = event.y; lastX = event.x; lastY = event.y; finger = true
                fingerDirty = false
                if (animationPending != null) completeRequested = true
            }
            MotionEvent.ACTION_MOVE -> {
                lastX = event.x; lastY = event.y
                if (event.pointerCount > 1) {
                    finger = false; fingerDirty = false
                    return
                }
                if (active && dragging && trackNativeTouch && animationPending == null) {
                    if (view?.supportsSyncScene == true) {
                        fingerDirty = false
                        updateFinger()
                        if (flipping) pushFlip()
                        view?.draw(progress, grabY)
                    } else {
                        fingerDirty = true
                        requestDraw()
                    }
                }
            }
            MotionEvent.ACTION_UP -> {
                lastX = event.x; lastY = event.y
                fingerDirty = false
                if (active && dragging && trackNativeTouch && animationPending == null && finger) {
                    updateFinger()
                    requestDraw()
                }
                finger = false; dragging = false
            }
            MotionEvent.ACTION_CANCEL -> {
                finger = false; dragging = false; fingerDirty = false
            }
        }
    }
    /** Translate the latest native finger position into the current sheet pose. */
    private fun updateFinger() {
        val distance = if (forward != rtl) downX - lastX else lastX - downX
        progress = (distance / width).coerceIn(0f, 1f)
        grabY = 0.5f + (lastY - downY) / height
        if (flipping) dragFlip()
    }
    private fun seconds() = System.nanoTime() / 1e9
    /** Drag the flipped sheet. A backward one arrives past its fold, so it shows from the first move. */
    private fun dragFlip() {
        val x = if (forward) flipGrabX - progress
            else PageFlipModel.MIN_PRESSED_EDGE_X - (1 + PageFlipModel.MIN_PRESSED_EDGE_X) * progress
        flip.moveDrag(x, grabY.toDouble(), seconds())
    }
    /** Hand the sheet's current frame to the view, noting whether any of it is on the page. */
    private fun pushFlip() {
        flipVisible = flip.frame(flipFrame, !forward)
        view?.setFlip(flipFrame)
    }
    /** Coalesce finger-follow poses into one Choreographer update. */
    private fun requestDraw() {
        if (drawScheduled) return
        drawScheduled = true
        choreographer.postFrameCallback {
            drawScheduled = false
            if (active && animationPending == null) {
                if (fingerDirty && dragging && trackNativeTouch && finger) {
                    fingerDirty = false
                    updateFinger()
                }
                if (flipping) pushFlip()
                view?.draw(progress, grabY)
            } else {
                // A sample queued across a settle must not be replayed later
                // against a stale finger position.
                fingerDirty = false
            }
        }
    }
    /** Settle the released sheet with upstream's exact timing and linear progress curve. */
    private fun animate(args: NativePaperArgs, p: Pending) {
        if (!active) { p.resolve(JSObject().put("cancelled", true)); return }
        if (animationPending != null) { p.reject("Native paper already settling"); return }
        dragging = false
        animationPending = p
        p.renewDeadline()
        // Settle from the pose actually selected for rendering. A buffered JS
        // release can be far ahead of that pose and must not erase the leaf
        // before the first animation frame.
        animationTarget = if (args.commit && !cancelled) 1f else 0f
        val from = progress
        val span = abs(animationTarget - from)
        val duration = maxOf(100f, minOf(240f, if (abs(args.velocity) > 0.3f)
            span * width / (abs(args.velocity) * webView.resources.displayMetrics.density) else 240f * span))
        curlSkips = 0
        view?.resetFrameStats()
        if (span < 0.001f) { completeAnimation(); return }
        val directHwui = view?.supportsSyncScene == true
        var last = 0L
        var elapsed = 0f
        val callback = object : Choreographer.FrameCallback {
            override fun doFrame(now: Long) {
                if (animationPending !== p || !p.live) return
                if (last != 0L) elapsed += ((now - last) / 1_000_000f).coerceIn(0f, 100f / 6f)
                last = now
                // A following gesture accelerates the tail, but cannot erase
                // a scene before its first curved frame. Keep the 100ms
                // minimum even when completion arrived before animate.
                val settleDuration = if (completeRequested) minOf(duration, 100f) else duration
                val t = (elapsed / settleDuration).coerceAtMost(1f)
                progress = from + (animationTarget - from) * t
                if (t < 1f) {
                    if (directHwui) {
                        view?.draw(progress, grabY)
                        choreographer.postFrameCallback(this)
                    } else {
                        view?.drawPresented(progress, grabY) { error ->
                            if (animationPending !== p || !p.live) return@drawPresented
                            if (error != null) failAll(error.message ?: "Native animation frame failed")
                            else doFrame(System.nanoTime())
                        }
                    }
                } else {
                    completeAnimation()
                }
            }
        }
        animation = callback; choreographer.postFrameCallback(callback)
    }
    /** Settle the released flipped sheet, stepping its physics on every vsync. */
    private fun animateFlip(args: NativePaperArgs, p: Pending) {
        if (!active) { p.resolve(JSObject().put("cancelled", true)); return }
        if (animationPending != null) { p.reject("Native paper already settling"); return }
        dragging = false
        animationPending = p
        val commit = args.commit && !cancelled
        animationTarget = if (commit) 1f else 0f
        flip.release(commit, seconds())
        pushFlip()
        // A turned page leaves over the spine, and a cancelled backward sheet
        // returns there: stop once nothing of it is left on the page. A
        // backward sheet arrives from there: skip the poses before it shows.
        val endsOffPage = commit == forward
        var moving = true
        var skipped = 0
        while (!endsOffPage && !flipVisible && moving && skipped++ < 240) { moving = flip.advance(1 / 120.0); pushFlip() }
        var last = 0L
        view?.resetFrameStats()
        val callback = object : Choreographer.FrameCallback {
            override fun doFrame(now: Long) {
                if (animationPending !== p || !p.live) return
                if (last != 0L) {
                    val dt = (now - last) / 1e9
                    // A following gesture hurries the tail rather than cutting it.
                    moving = flip.advance(if (completeRequested) dt * 2 else dt)
                    pushFlip()
                }
                last = now
                if (moving && (flipVisible || !endsOffPage)) { view?.draw(progress, grabY); choreographer.postFrameCallback(this) }
                else completeAnimation()
            }
        }
        animation = callback; choreographer.postFrameCallback(callback)
    }
    /** Present the terminal pose before acknowledging settlement. */
    private fun completeAnimation() {
        val p = animationPending ?: return
        animation?.let { choreographer.removeFrameCallback(it) }; animation = null
        progress = animationTarget
        if (flipping) {
            // Lay the sheet flat: on the page for a turned-back or cancelled
            // forward sheet, off it otherwise.
            flip.reset()
            flipVisible = flip.frame(flipFrame, (animationTarget == 1f) == forward)
            view?.setFlip(flipFrame)
        }
        view?.discardPresentation()
        if (flipping) {
            view?.logFrameStats(if (cancelled) "flip-cancel" else "flip-settle", 0)
        } else {
            view?.logFrameStats(if (cancelled) "cancel" else "settle", curlSkips)
        }
        val directHwui = view?.supportsSyncScene == true
        view?.drawPresented(progress, grabY) { error ->
            if (error != null) failAll(error.message ?: "Native final frame failed")
            else if (directHwui) {
                if (!p.live) return@drawPresented
                if (animationPending === p) animationPending = null
                p.resolve(JSObject().put("cancelled", cancelled))
            } else painted(p) {
                if (animationPending === p) animationPending = null
                p.resolve(JSObject().put("cancelled", cancelled))
            }
        }
    }
    /** Release the scene and settle outstanding requests except the caller being disposed. */
    private fun disposeExcept(keep: Pending?) {
        animation?.let { choreographer.removeFrameCallback(it) }; animation = null
        animationPending = null; active = false; dragging = false
        pending.toList().filter { it !== keep }.forEach { it.resolve(JSObject().put("ready", false).put("cancelled", true)) }
        captures.clear()
        surfaceGeneration++
        popup?.dismiss(); popup = null; hostContainer = null; view?.onFailure = null; view?.dispose(); view = null
        latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear(); owner = 0
    }
    /** Release the scene and all outstanding native commands. */
    fun dispose() = disposeExcept(null)
}
