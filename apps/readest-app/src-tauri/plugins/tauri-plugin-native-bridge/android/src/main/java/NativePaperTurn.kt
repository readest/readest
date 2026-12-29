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
import android.view.WindowManager
import android.webkit.WebView
import android.widget.PopupWindow
import androidx.annotation.ChecksSdkIntAtLeast
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign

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
    var progress = 0f; var grabY = 0.5f; var row = 0.5f
    var commit = false; var velocity = 0f
    var columns = 1
    var flip = false
    var slide = false; var origin = 0f
    /** The two-sided Page Curl is on; a [PageSpread] of this turn, if it is one, and the page it uncovers. */
    var twoSided = false; var spread = ""; var facing = ""
    var allowActive = false
    var keepCover = false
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
    // A device whose AGSL does not compile draws every turn with GL.
    private var runtimeUnavailable = false
    private var popup: PopupWindow? = null
    @Volatile private var owner = 0
    @Volatile private var generation = 0
    @Volatile private var active = false
    // Read with `current` and `destination` by a speculative capture's `valid()`
    // on the surface's upload thread.
    @Volatile private var dragging = false
    private var turnId = 0
    private var bufferedRelease = false
    private var dirtyAfterFinish = false
    @Volatile private var current = ""
    @Volatile private var destination = ""
    private var forward = true
    private var rtl = false
    private var progress = 0f
    private var grabY = 0.5f
    private var columns = 1
    /** How far the finger has dragged the sheet, in page widths, its own `grabY`, and where on the page it went down. */
    private var dragged = 0f; private var draggedY = 0.5f; private var draggedRow = 0.5f
    private val poses = NativePaperMesh()
    private var width = 1
    private var height = 1
    private var finger = false
    private var trackNativeTouch = false
    private var downX = 0f; private var downY = 0f
    private var lastX = 0f; private var lastY = 0f
    private var drawScheduled = false
    @Volatile private var cancelled = false
    private var completeRequested = false
    private var animation: Choreographer.FrameCallback? = null
    private var animationPending: Pending? = null
    private var animationTarget = 0f
    // Page Flip: the sheet's physics run here; the view only draws its frames.
    private val flip = PageFlipModel()
    private val flipFrame = FloatArray(PageFlipModel.FRAME_SIZE)
    private var flipping = false
    private var flipVisible = true
    private var regionY = 0
    // Slide: how far the finger had gone, in page widths, when it took the page.
    // The page leaves from under it, without a jump.
    private var sliding = false
    private var spread: PageSpread? = null
    private var slideOrigin = 0f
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
        popup?.dismiss(); popup = null
        view?.onFailure = null; view?.dispose(); view = null
        pending.toList().forEach { it.reject(message) }
        captures.clear(); latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear()
    }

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

    /** Convert the command's CSS rect to WebView pixels, clipped to the WebView. */
    private fun region(args: NativePaperArgs) = webViewRegion(args.x, args.y, args.width, args.height,
        webView.resources.displayMetrics.density, webView.width, webView.height)

    /** Create or resize the native cover, refusing a competing owner during an active turn. */
    private fun ensureRegion(args: NativePaperArgs, keep: Pending): Boolean {
        // A column count or two-sided change invalidated every page,
        // so the new surface type starts from an empty bank.
        if (owner != args.owner || view?.let { it.usesRuntimeShader != wantsRuntime(args) } == true) {
            // A competing idle capture must not tear down the active reader.
            if (active) return false
            pending.toList().filter { it !== keep }.forEach { it.resolve(JSObject().put("ready", false).put("cancelled", true)) }
            captures.clear(); latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear()
            popup?.dismiss(); view?.onFailure = null; view?.dispose(); popup = null; view = null
            owner = args.owner; generation = args.generation
        }
        val (x, y, w, h) = region(args)
        // A capture during a committed settle keeps the playing cover where it
        // is, and an empty region refuses only that capture.
        if (active && args.allowActive && view != null) return w > 0 && h > 0
        check(w > 0 && h > 0) { "Empty native page region" }
        val screen = IntArray(2); webView.getLocationOnScreen(screen)
        val left = screen[0] + x
        val top = screen[1] + y
        if (view == null) {
            val canvas = createSurface(args).apply {
                host.alpha = 0.004f
                onFailure = { failAll("Native paper GL: ${it.message}") }
            }
            view = canvas
            popup = PopupWindow(canvas.host, w, h, false).apply {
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
        (view as? NativePaperView)?.capacity = if (args.twoSided) 4 else 3
        width = w; height = h; regionY = y
        return true
    }

    /** API 33+ draws single-column turns with RuntimeShader in the popup's own
     * frames; spreads, two-sided curls and older devices draw with GL on a TextureView. */
    @ChecksSdkIntAtLeast(api = 33)
    private fun wantsRuntime(args: NativePaperArgs) =
        args.columns < 2 && !args.twoSided && Build.VERSION.SDK_INT >= 33 && !runtimeUnavailable

    private fun createSurface(args: NativePaperArgs): PaperSurface {
        if (wantsRuntime(args)) {
            val runtime = NativePaperRuntimeView(activity)
            if (runtime.isUsable) return runtime
            runtime.dispose(); runtimeUnavailable = true
        }
        return NativePaperView(activity)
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
                    turnId = args.turnId
                    dragging = false
                    current = args.key; destination = current; forward = true; progress = 0f; grabY = 0.5f
                    flipping = false; sliding = false; spread = null
                    view?.setFlip(null); view?.setSpread(null, null)
                    view!!.scene(current, current, true, false, 0f, 0.5f, 1) { error ->
                        if (!p.live) return@scene
                        if (error != null) failAll(error.message ?: "Native cover failed")
                        else { view?.host?.alpha = 1f; painted(p) { p.resolve() } }
                    }
                }
                "idle" -> {
                    val coveredTurn = turnId
                    // Preview restoration has reached JS, but its WebView
                    // buffer may still contain the previous neighbouring page.
                    presented(p) {
                        if (turnId == coveredTurn) view?.host?.alpha = 0.004f
                        p.resolve()
                    }
                }
                "start" -> {
                    turnId = args.turnId
                    current = args.key; destination = args.destination
                    forward = args.forward; rtl = args.rtl; columns = args.columns
                    cancelled = false; completeRequested = false
                    trackNativeTouch = finger && !args.released
                    bufferedRelease = args.released && args.progress > 0f
                    // A spread turns as a curl.
                    spread = PageSpread.of(args.spread)
                    flipping = args.flip && !args.slide && args.columns < 2 && view?.supportsFlip == true
                    // A pan follows the finger and settles like a slide.
                    sliding = args.slide || spread == PageSpread.PAN
                    slideOrigin = args.origin
                    if (flipping) { if (args.released) flip.reset() else flip.beginDrag(!forward, seconds()) }
                    // A tap starts from the flat sheet.
                    if (args.released && !bufferedRelease) { dragged = 0f; progress = 0f; grabY = args.grabY }
                    else if (trackNativeTouch) updateFinger()
                    else drag(if (bufferedRelease) args.progress.coerceAtMost(0.5f) else args.progress, args.grabY, args.row)
                    if (flipping) pushFlip() else view?.setFlip(null)
                    view?.setSpread(spread, args.facing)
                    view!!.scene(current, destination, forward, rtl, progress, grabY, args.columns, sliding) { error ->
                        if (!p.live) return@scene
                        if (error != null) failAll(error.message ?: "Native pages not ready")
                        else if (cancelled) {
                            // A cancel that overtook scene preparation already hid
                            // the cover; animate and finish settle this scene hidden.
                            active = true; dragging = false
                            p.resolve(JSObject().put("touchTracked", false))
                        } else {
                            active = true; dragging = !bufferedRelease; view?.host?.alpha = 1f
                            if (trackNativeTouch && finger) { updateFinger(); requestDraw() }
                            // Only the RuntimeShader surface takes uploads off the thread that draws the settle.
                            p.resolve(JSObject().put("touchTracked", trackNativeTouch)
                                .put("canPipelineCapture", view?.usesRuntimeShader == true))
                        }
                    }
                }
                "move" -> {
                    if (active && dragging && !finger && animationPending == null) {
                        drag(args.progress, args.grabY, args.row)
                        requestDraw()
                    }
                    p.resolve()
                }
                "animate" -> if (flipping) animateFlip(args, p) else animate(args, p)
                "complete" -> { completeRequested = true; p.resolve() }
                "cancel" -> {
                    dragging = false
                    cancelled = true; animationTarget = 0f
                    if (animationPending != null) completeAnimation()
                    else {
                        progress = 0f
                        if (flipping) { flip.reset(); pushFlip() }
                        view?.host?.alpha = 0f; requestDraw()
                    }
                    p.resolve()
                }
                "finish" -> {
                    if (args.keepCover && !dirtyAfterFinish) {
                        active = false; dragging = false
                        p.resolve(JSObject().put("coverHeld", true))
                    } else {
                        presented(p) {
                            if (args.turnId != turnId) {
                                p.resolve(JSObject().put("ready", false).put("cancelled", true)); return@presented
                            }
                            active = false; dragging = false
                            view?.host?.alpha = if (dirtyAfterFinish) 0f else 0.004f
                            if (dirtyAfterFinish) { view?.clear(false); dirtyAfterFinish = false }
                            p.resolve()
                        }
                    }
                }
                "invalidate" -> {
                    captures.values.toList().forEach { it.resolve(JSObject().put("ready", false)) }
                    captures.clear(); latestCapture.clear()
                    dirtyAfterFinish = active
                    if (!active) view?.host?.alpha = 0f
                    view?.clear(active)
                    p.resolve()
                }
                "dispose" -> { disposeExcept(p); p.resolve() }
                else -> p.reject("Unknown native paper command")
            }
        } catch (error: Exception) { failAll(error.message ?: "Native paper failed") }
        catch (error: OutOfMemoryError) { failAll("Not enough memory for native paper") }
    }

    /** Capture the Activity pixels beneath the popup and upload a generation-checked page texture. */
    private fun capture(args: NativePaperArgs, p: Pending) {
        val allowWhileActive = {
            args.allowActive && !dragging && !cancelled &&
                args.key != current && args.key != destination
        }
        if (abortedRequests.remove("${args.owner}:${args.requestId}") || (active && !allowWhileActive())) {
            p.resolve(JSObject().put("ready", false)); return
        }
        captures[args.requestId] = p
        latestCapture[args.key] = args.requestId
        requestKeys[args.requestId] = args.key
        while (requestKeys.size > 32) {
            val oldest = requestKeys.keys.first()
            requestKeys.remove(oldest); uploadedRequests.remove(oldest)
        }
        val valid = {
            p.live && owner == args.owner && generation == args.generation &&
                latestCapture[args.key] == args.requestId &&
                (!active || allowWhileActive())
        }
        presented(p) {
            if (!valid()) { p.resolve(JSObject().put("ready", false)); return@presented }
            val location = IntArray(2); webView.getLocationInWindow(location)
            val (left, top, w, h) = region(args)
            val x = location[0] + left
            val y = location[1] + top
            val failOrSkip = { message: String ->
                captures.remove(args.requestId)
                if (args.allowActive) {
                    if (p.live) p.resolve(JSObject().put("ready", false))
                } else {
                    failAll(message)
                }
            }
            val bitmap = try { Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888) }
                catch (error: OutOfMemoryError) { failOrSkip("Not enough memory for native page bitmap"); return@presented }
            try {
                PixelCopy.request(activity.window, Rect(x, y, x + w, y + h), bitmap, { result ->
                    if (!valid() || result != PixelCopy.SUCCESS) {
                        bitmap.recycle(); captures.remove(args.requestId)
                        if (result != PixelCopy.SUCCESS && p.live) {
                            if (args.allowActive) p.resolve(JSObject().put("ready", false))
                            else failAll("Native page PixelCopy failed: $result")
                        } else p.resolve(JSObject().put("ready", false))
                    } else {
                      uploadedRequests.add(args.requestId)
                      view?.upload(args.key, bitmap, valid) { accepted, keys, error ->
                        captures.remove(args.requestId)
                        if (!p.live) return@upload
                        if (error != null) {
                            if (args.allowActive) p.resolve(JSObject().put("ready", false))
                            else failAll(error.message ?: "Native page upload failed")
                        } else p.resolve(
                            JSObject()
                                .put("ready", accepted)
                                .put("keys", JSArray().apply { keys.forEach { put(it) } })
                        )
                      } ?: run { bitmap.recycle(); p.resolve(JSObject().put("ready", false)) }
                    }
                }, main)
            } catch (error: Exception) { bitmap.recycle(); failOrSkip(error.message ?: "Invalid native capture region") }
        }
    }

    /** Track the native finger without consuming the WebView touch sequence. */
    fun touch(event: MotionEvent) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x; downY = event.y; lastX = event.x; lastY = event.y; finger = true
                if (animationPending != null) completeRequested = true
            }
            MotionEvent.ACTION_MOVE -> {
                lastX = event.x; lastY = event.y
                if (event.pointerCount > 1) { finger = false; return }
                if (active && dragging && trackNativeTouch && animationPending == null) { updateFinger(); requestDraw() }
            }
            MotionEvent.ACTION_UP -> {
                lastX = event.x; lastY = event.y
                if (active && dragging && trackNativeTouch && animationPending == null && finger) { updateFinger(); requestDraw() }
                finger = false; dragging = false
            }
            MotionEvent.ACTION_CANCEL -> { finger = false; dragging = false }
        }
    }
    /** Translate the latest native finger position into the current sheet pose. */
    private fun updateFinger() {
        drag((fingerDistance() - slideOrigin).coerceIn(0f, 1f), 0.5f + (lastY - downY) / height,
            ((downY - regionY) / height).coerceIn(0f, 1f))
    }
    /** How far the finger has gone in the turn's direction, in page widths. */
    private fun fingerDistance() = (if (forward != rtl) downX - lastX else lastX - downX) / width
    /** Pose the sheet for a finger that has moved [distance] page widths: its edge moves as far. */
    private fun drag(distance: Float, y: Float, row: Float) {
        dragged = distance; draggedY = y; draggedRow = row
        if (sliding) progress = distance
        else if (flipping) { progress = distance; grabY = y; flip.moveDrag(distance.toDouble(), seconds()) }
        else poseAt(distance, y).let { progress = it.first; grabY = it.second }
    }
    private fun poseAt(distance: Float, y: Float) =
        spread?.following(poses, width, height, distance, y, draggedRow, forward)
            ?: poses.following(width, height, distance, y, draggedRow, forward, columns)
    private fun seconds() = System.nanoTime() / 1e9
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
            if (active && animationPending == null) { if (flipping) pushFlip(); view?.draw(progress, grabY) }
        }
    }
    /** Settle the released sheet, advancing only after each native pose is presented. */
    private fun animate(args: NativePaperArgs, p: Pending) {
        if (!active) { p.resolve(JSObject().put("cancelled", true)); return }
        if (animationPending != null) { p.reject("Native paper already settling"); return }
        dragging = false
        animationPending = p
        // Settle from the pose actually selected for rendering. A buffered JS
        // release can be far ahead of that pose and must not erase the leaf
        // before the first animation frame.
        animationTarget = if (args.commit && !cancelled) 1f else 0f
        val from = progress
        val span = abs(animationTarget - from)
        val boost = PageSlide.boost(args.velocity * sign(animationTarget - from))
        // A two-sided leaf crosses the view and then pans to the page it landed.
        val crossing = spread == PageSpread.LEAF
        val whole = if (crossing) LEAF_MS else 240f
        val duration = if (sliding) PageSlide.duration(span, boost) else maxOf(100f, minOf(whole, if (abs(args.velocity) > 0.3f)
            span * width * (if (crossing) 2 else 1) / (abs(args.velocity) * webView.resources.displayMetrics.density) else whole * span))
        if (span < 0.001f) { completeAnimation(); return }
        // A dragged sheet leaves at the finger's speed and gathers pace; a tapped one turns evenly.
        val start = if (sliding || dragged == 0f) 1f else {
            val next = (dragged + args.velocity * webView.resources.displayMetrics.density * FRAME_MS / width).coerceIn(0f, 1f)
            val pace = (poseAt(next, draggedY).first - from) / (animationTarget - from)
            (pace * duration / FRAME_MS).coerceIn(0f, 1f)
        }
        var last = 0L
        var elapsed = 0f
        val callback = object : Choreographer.FrameCallback {
            override fun doFrame(now: Long) {
                if (animationPending !== p || !p.live) return
                // Draw a pose every vsync, but hold the clock while an earlier
                // one has yet to reach the screen: a stall must not spend the
                // entire animation on unseen frames.
                if (view?.behind == true) { choreographer.postFrameCallback(this); return }
                if (last != 0L) {
                    val ms = ((now - last) / 1_000_000f).coerceIn(0f, 100f / 6f)
                    elapsed += if (sliding) PageSlide.step(ms, duration, completeRequested) else ms
                }
                last = now
                // A following gesture accelerates the tail, but cannot erase
                // a scene before its first curved frame. Keep the 100ms
                // minimum even when completion arrived before animate.
                val settleDuration = if (completeRequested && !sliding) minOf(duration, 100f) else duration
                val t = (elapsed / settleDuration).coerceAtMost(1f)
                progress = from + (animationTarget - from) * when {
                    sliding -> PageSlide.ease(t, boost)
                    crossing -> PageSpread.ease(t, start)
                    else -> t * (start + (1 - start) * t)
                }
                if (t >= 1f) completeAnimation()
                else { view?.draw(progress, grabY); choreographer.postFrameCallback(this) }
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
        view?.drawPresented(progress, grabY) { error ->
            if (error != null) failAll(error.message ?: "Native final frame failed")
            else painted(p) {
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
        popup?.dismiss(); popup = null; view?.onFailure = null; view?.dispose(); view = null
        latestCapture.clear(); requestKeys.clear(); uploadedRequests.clear(); owner = 0
    }
    /** Release the scene and all outstanding native commands. */
    fun dispose() = disposeExcept(null)

    private companion object {
        /** One 60 Hz frame, over which a released sheet's first speed is measured. */
        const val FRAME_MS = 1000f / 60
        /** How long a tapped two-sided leaf takes to turn and pan. */
        const val LEAF_MS = 450f
    }
}
