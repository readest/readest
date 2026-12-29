package com.readest.native_bridge

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.HardwareRenderer
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RenderNode
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.WindowManager
import android.view.Gravity
import android.widget.PopupWindow
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.tauri.plugin.JSObject
import org.junit.Assert.*
import org.junit.Assume.assumeFalse
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** The surface's last frame, like TextureView.getBitmap: the cover's alpha is not applied. */
internal fun paperFrame(surface: PaperSurface): Bitmap? {
    if (surface is NativePaperView) return surface.bitmap
    val view = surface.host
    if (view.width == 0 || view.height == 0) return null
    val reader = ImageReader.newInstance(view.width, view.height, PixelFormat.RGBA_8888, 1,
        HardwareBuffer.USAGE_GPU_COLOR_OUTPUT or HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE)
    val renderer = HardwareRenderer()
    try {
        val root = RenderNode("frame").apply { setPosition(0, 0, view.width, view.height) }
        val canvas = root.beginRecording(); view.draw(canvas); root.endRecording()
        renderer.setSurface(reader.surface); renderer.setContentRoot(root)
        renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw()
        return reader.acquireNextImage()?.use { image ->
            image.hardwareBuffer?.use { Bitmap.wrapHardwareBuffer(it, null)?.copy(Bitmap.Config.ARGB_8888, false) }
        }
    } finally { renderer.destroy(); reader.close() }
}

/** The controller on the GL surface; [NativePaperTurnRuntimeShaderTest] runs the same tests on RuntimeShader. */
@RunWith(AndroidJUnit4::class)
open class NativePaperTurnTest {
    protected open val runtimeShader = false
    protected val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    protected val w = 360
    protected val h = 640

    internal inner class Harness : AutoCloseable {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            ClipUrlTestActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        lateinit var web: WebView
        lateinit var paper: NativePaperTurn
        var holdPresentation = false
        val heldPresentations = ArrayList<() -> Unit>()
        var request = 0
        init {
            val loaded = CountDownLatch(1)
            instrumentation.runOnMainSync {
                web = object : WebView(activity) {
                    override fun postVisualStateCallback(requestId: Long, callback: VisualStateCallback) {
                        if (holdPresentation) heldPresentations.add {
                            super.postVisualStateCallback(requestId, callback)
                        } else super.postVisualStateCallback(requestId, callback)
                    }
                }
                web.settings.javaScriptEnabled = true
                web.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) { loaded.countDown() }
                }
                val root = FrameLayout(activity)
                root.addView(web, FrameLayout.LayoutParams(w, h)); activity.setContentView(root)
                paper = NativePaperTurn(activity, web)
                if (!runtimeShader) NativePaperTurn::class.java.getDeclaredField("runtimeUnavailable")
                    .apply { isAccessible = true }.setBoolean(paper, true)
                web.setOnTouchListener { _, event -> paper.touch(event); false }
                web.loadDataWithBaseURL("https://readest-native.invalid/", """
                    <meta name="viewport" content="width=device-width,initial-scale=1">
                    <style>html,body{margin:0;height:100%;background:rgb(255,0,0)}</style>
                    <body></body>
                """, "text/html", "UTF-8", null)
            }
            assertTrue("WebView fixture loaded", loaded.await(10, TimeUnit.SECONDS))
        }
        fun args(op: String, configure: NativePaperArgs.() -> Unit = {}) = NativePaperArgs().apply {
            this.op = op; owner = 1; generation = 0
            val density = activity.resources.displayMetrics.density
            width = w / density; height = h / density
            configure()
        }
        fun command(op: String, configure: NativePaperArgs.() -> Unit = {}): JSObject {
            val done = CountDownLatch(1)
            val result = AtomicReference<JSObject>()
            val error = AtomicReference<String>()
            instrumentation.runOnMainSync {
                paper.command(args(op, configure)) { value, message ->
                    result.set(value); error.set(message); done.countDown()
                }
            }
            assertTrue("Native $op completed", done.await(6, TimeUnit.SECONDS))
            assertNull("Native $op: ${error.get()}", error.get())
            return result.get()
        }
        fun capture(key: String, columns: Int = 1, twoSided: Boolean = false): JSObject =
            command("capture") { this.key = key; requestId = ++request; this.columns = columns; this.twoSided = twoSided }.also {
                assertEquals("Surface for a $columns-column capture, twoSided=$twoSided",
                    runtimeShader && columns < 2 && !twoSided, nativeView().usesRuntimeShader)
            }
        fun color(color: String) {
            val done = CountDownLatch(1)
            instrumentation.runOnMainSync {
                web.evaluateJavascript("document.documentElement.style.background='$color';document.body.style.background='$color'") { done.countDown() }
            }
            assertTrue(done.await(3, TimeUnit.SECONDS))
        }
        fun nativeView(): PaperSurface {
            val field = NativePaperTurn::class.java.getDeclaredField("view").apply { isAccessible = true }
            return field.get(paper) as PaperSurface
        }
        fun glView() = nativeView() as NativePaperView
        fun nativePixel(x: Int = w / 2, y: Int = h / 2): Int {
            var pixel = 0
            instrumentation.runOnMainSync {
                val image = paperFrame(nativeView())
                assertNotNull("Native texture frame available", image)
                pixel = image!!.getPixel(x, y); image.recycle()
            }
            return pixel
        }
        fun nativeFrame(): IntArray {
            val pixels = IntArray(w * h)
            instrumentation.runOnMainSync {
                val image = paperFrame(nativeView())!!
                image.getPixels(pixels, 0, w, 0, 0, w, h); image.recycle()
            }
            return pixels
        }
        /** Wait for a frame that shows [page] moved right by [shift] pixels, wherever the page still is. */
        fun awaitMoved(page: IntArray, shift: Int, message: String) {
            val deadline = SystemClock.uptimeMillis() + 2000
            var wrong = -1
            while (wrong != 0 && SystemClock.uptimeMillis() < deadline) {
                val frame = nativeFrame()
                wrong = frame.indices.count { i -> i % w - shift in 0 until w && absColor(frame[i], page[i - shift]) > 1 }
                if (wrong != 0) Thread.sleep(16)
            }
            assertEquals("$message: pixels off a page moved by $shift", 0, wrong)
        }
        fun awaitNativeColor(expected: Int, x: Int = w / 2, y: Int = h / 2) {
            val deadline = SystemClock.uptimeMillis() + 2000
            var pixel = 0
            while (SystemClock.uptimeMillis() < deadline) {
                pixel = nativePixel(x, y)
                if (absColor(pixel, expected) <= 3) return
                Thread.sleep(16)
            }
            assertEquals("Native frame at $x,$y", expected, pixel)
        }
        fun activityPixel(): Int {
            val done = CountDownLatch(1)
            val image = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            var status = -1
            instrumentation.runOnMainSync {
                val position = IntArray(2); web.getLocationInWindow(position)
                PixelCopy.request(activity.window, Rect(position[0], position[1], position[0] + w, position[1] + h),
                    image, { status = it; done.countDown() }, Handler(Looper.getMainLooper()))
            }
            assertTrue(done.await(3, TimeUnit.SECONDS)); assertEquals(PixelCopy.SUCCESS, status)
            val pixel = image.getPixel(w / 2, h / 2); image.recycle(); return pixel
        }
        fun touch(action: Int, x: Float) {
            instrumentation.runOnMainSync {
                val now = SystemClock.uptimeMillis()
                val event = MotionEvent.obtain(now, now, action, x, h / 2f, 0)
                web.dispatchTouchEvent(event); event.recycle()
            }
        }
        override fun close() {
            instrumentation.runOnMainSync { paper.dispose(); web.destroy(); activity.finish() }
        }
    }

    protected fun absColor(a: Int, b: Int) = maxOf(kotlin.math.abs(Color.red(a) - Color.red(b)),
        kotlin.math.abs(Color.green(a) - Color.green(b)), kotlin.math.abs(Color.blue(a) - Color.blue(b)))

    @Test fun spreadTurnsItsOuterColumnOntoTheFacingPage() {
        Harness().use { f ->
            // A spread always turns on the GL surface; capture asserts it.
            f.color("linear-gradient(90deg,rgb(255,0,0) 50%,rgb(0,255,0) 50%)"); f.capture("current", columns = 2)
            f.command("cover") { key = "current" }
            f.color("linear-gradient(90deg,rgb(0,0,255) 50%,rgb(255,255,0) 50%)"); f.capture("next", columns = 2)
            f.command("start") { key = "current"; destination = "next"; progress = 0.6f; columns = 2 }
            // Mid-turn, the inner column is still the current spread's page.
            f.awaitNativeColor(Color.RED, 4, h / 2)
            f.command("animate") { commit = true }
            // The landed leaf shows the next spread's facing page on its back.
            f.awaitNativeColor(Color.BLUE, w / 8, h / 2)
            f.awaitNativeColor(Color.YELLOW, w * 7 / 8, h / 2)
            f.command("finish")
        }
    }

    /** Capture four pages for two-sided turns, each darker on its right half so that a mirrored one shows. */
    private fun twoSidedPages(f: Harness) {
        for ((key, color) in listOf("red" to "255,0,0", "lime" to "0,255,0", "blue" to "0,0,255", "yellow" to "255,255,0")) {
            f.color("linear-gradient(90deg,rgb($color) 50%,rgb(${color.replace("255", "128")}) 50%)")
            f.capture(key, twoSided = true)
            if (key == "red") f.command("cover") { this.key = key }
        }
    }
    private fun dark(color: Int) = Color.rgb(Color.red(color) * 128 / 255, Color.green(color) * 128 / 255, Color.blue(color) * 128 / 255)
    private fun Harness.awaitPage(color: Int) { awaitNativeColor(color, 4); awaitNativeColor(dark(color), w - 4) }

    @Test fun aTwoSidedLeafUncoversTheFacingPageAndLandsOnTheOneOnItsBack() {
        Harness().use { f ->
            twoSidedPages(f)
            var turn = 0
            for (onward in listOf(true, false)) for (mirrored in listOf(false, true)) {
                fun start(at: Float) = f.command("start") {
                    key = "red"; destination = "lime"; facing = "blue"; spread = "leaf"; twoSided = true
                    forward = onward; rtl = mirrored; progress = at; turnId = ++turn
                }
                start(0f)
                f.awaitPage(Color.RED)
                f.command("animate") { commit = false; turnId = turn }; f.command("finish") { turnId = turn }
                start(0.6f)
                // The leaf has lifted off the page it uncovers, from the outer edge or the spine.
                val lifted = if (onward != mirrored) w - 4 else 4
                f.awaitNativeColor(if (lifted == 4) Color.BLUE else dark(Color.BLUE), lifted)
                f.command("animate") { commit = true; turnId = turn }
                f.awaitPage(Color.GREEN)
                f.command("finish") { turnId = turn }
            }
        }
    }

    @Test fun aTwoSidedLeafUncoversPaperWhereNoPageFacesItsBack() {
        Harness().use { f ->
            twoSidedPages(f)
            f.awaitPage(Color.RED)
            // The paper of the page it leaves, read near a corner.
            val paper = f.nativePixel(2, 2)
            f.command("start") { key = "red"; destination = "lime"; spread = "leaf"; twoSided = true; progress = 0.6f }
            f.awaitNativeColor(paper, w - 4)
            f.command("animate") { commit = true }
            f.awaitPage(Color.GREEN)
            f.command("finish")
        }
    }

    @Test fun aTwoSidedTurnStopsOnThePageItLandsOnOrPansToIt() {
        Harness().use { f ->
            twoSidedPages(f)
            var turn = 0
            for (kind in listOf("stop", "pan")) for (onward in listOf(true, false)) for (mirrored in listOf(false, true)) {
                f.command("start") {
                    key = "red"; destination = "lime"; spread = kind; twoSided = true
                    forward = onward; rtl = mirrored; progress = 0.5f; turnId = ++turn
                }
                if (kind == "pan") {
                    // Side by side: the page it leaves is on the right going back, or on in a mirrored book.
                    val onRight = onward == mirrored
                    f.awaitNativeColor(if (onRight) Color.RED else Color.GREEN, w / 2 + 4)
                    f.awaitNativeColor(dark(if (onRight) Color.GREEN else Color.RED), w / 2 - 4)
                }
                f.command("animate") { commit = true; turnId = turn }
                f.awaitPage(Color.GREEN)
                f.command("finish") { turnId = turn }
            }
        }
    }

    @Test fun keepsFourPagesForATwoSidedTurnAndThreeOtherwise() {
        Harness().use { f ->
            fun pages(result: JSObject) = result.getJSONArray("keys").let { keys ->
                (0 until keys.length()).map { keys.getString(it) }.toSet()
            }
            for (page in listOf("1", "2", "3")) f.capture(page, twoSided = true)
            assertEquals(setOf("1", "2", "3", "0"), pages(f.capture("0", twoSided = true)))
            fun turn(from: String, to: String, configure: NativePaperArgs.() -> Unit) {
                f.command("start") { key = from; destination = to; twoSided = true; released = true; configure() }
                f.command("animate") { commit = true }
                f.command("finish"); f.command("cover") { key = to }
            }
            // The leaf's four pages are the ones the turns after it need, and the pan needs a new one.
            turn("1", "2") { spread = "leaf"; facing = "3" }
            turn("2", "3") { spread = "pan" }
            assertEquals(setOf("1", "2", "3", "4"), pages(f.capture("4", twoSided = true)))
            for (page in listOf("5", "6", "7")) f.capture(page)
            assertEquals(3, pages(f.capture("8")).size)
        }
    }

    /** Capture a page of diagonal stripes, which shows any move, and a blue one beneath. Returns the first. */
    private fun slideFixture(f: Harness, columns: Int = 1): IntArray {
        f.color("repeating-linear-gradient(30deg,rgb(255,0,0) 0 37px,rgb(0,255,0) 37px 91px)")
        f.capture("current", columns); f.command("cover") { key = "current" }
        val deadline = SystemClock.uptimeMillis() + 2000
        var page = f.nativeFrame()
        while (page.distinct().size < 2 && SystemClock.uptimeMillis() < deadline) { Thread.sleep(16); page = f.nativeFrame() }
        assertTrue("The page shows its stripes", page.distinct().size >= 2)
        f.color("rgb(0,0,255)"); f.capture("next", columns)
        return page
    }

    @Test fun slidesTheLeavingPageOffTheOneBeneath() {
        Harness().use { f ->
            val page = slideFixture(f)
            var turn = 0
            for ((onward, mirrored) in listOf(true to false, false to false, true to true, false to true)) {
                val left = onward != mirrored
                f.command("start") {
                    key = "current"; destination = "next"; slide = true; progress = 0.25f
                    forward = onward; rtl = mirrored; turnId = ++turn
                }
                f.awaitMoved(page, if (left) -w / 4 else w / 4, "forward=$onward rtl=$mirrored")
                f.awaitNativeColor(Color.BLUE, if (left) w - 3 else 2)
                val shaded = Color.blue(f.nativePixel(if (left) w * 3 / 4 + 1 else w / 4 - 2))
                assertTrue("The page casts a shadow at its edge: $shaded", shaded in 150..200)
                f.command("animate") { commit = true; turnId = turn }
                // The landed frame stays up until the live page is ready.
                for (x in listOf(1, w / 2, w - 2)) f.awaitNativeColor(Color.BLUE, x)
                f.command("finish") { turnId = turn }
            }
        }
    }

    @Test fun slidesASpreadWholeAndBackWhenCancelled() {
        Harness().use { f ->
            val page = slideFixture(f, columns = 2)
            f.command("start") { key = "current"; destination = "next"; slide = true; progress = 0.25f; columns = 2 }
            f.awaitMoved(page, -w / 4, "A spread")
            f.awaitNativeColor(Color.BLUE, w - 3)
            f.command("animate") { commit = false }
            f.awaitMoved(page, 0, "A cancelled slide")
            f.command("finish")
        }
    }

    @Test fun aSlidingPageLeavesFromUnderTheFingerWithoutAJump() {
        Harness().use { f ->
            val page = slideFixture(f)
            f.touch(MotionEvent.ACTION_DOWN, w * 0.9f)
            f.touch(MotionEvent.ACTION_MOVE, w * 0.8f)
            // JS took the drag a tenth of a page in, and counts from there. The
            // finger has gone on by the time native hears of it.
            f.touch(MotionEvent.ACTION_MOVE, w * 0.7f)
            val started = f.command("start") { key = "current"; destination = "next"; slide = true; progress = 0f; origin = 0.1f }
            assertTrue(started.getBoolean("touchTracked"))
            f.awaitMoved(page, -w / 10, "Caught up with the finger")
            f.touch(MotionEvent.ACTION_MOVE, w * 0.55f)
            f.awaitMoved(page, -w / 4, "Following the finger")
            f.touch(MotionEvent.ACTION_UP, w * 0.55f)
            f.command("animate") { commit = true; velocity = 1f }
            f.awaitNativeColor(Color.BLUE)
            f.command("finish")
        }
    }

    @Test fun aNewTouchHurriesASlideWithoutAJump() {
        Harness().use { f ->
            slideFixture(f)
            f.command("start") { key = "current"; destination = "next"; slide = true; released = true }
            val done = CountDownLatch(1)
            val error = AtomicReference<String>()
            val step = AtomicReference(0f)
            instrumentation.runOnMainSync {
                val progress = NativePaperTurn::class.java.getDeclaredField("progress").apply { isAccessible = true }
                val choreographer = android.view.Choreographer.getInstance()
                choreographer.postFrameCallback(object : android.view.Choreographer.FrameCallback {
                    var last = 0f; var touched = false
                    override fun doFrame(now: Long) {
                        val pose = progress.getFloat(f.paper)
                        if (touched) step.set(maxOf(step.get(), pose - last))
                        last = pose
                        // Well over 100 ms into the slide's 450.
                        if (pose > 0.15f && !touched) { touched = true; f.paper.command(f.args("complete")) { _, _ -> } }
                        if (done.count > 0) choreographer.postFrameCallback(this)
                    }
                })
                f.paper.command(f.args("animate") { commit = true }) { _, message -> error.set(message); done.countDown() }
            }
            assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
            assertTrue("Moved ${step.get()} of the page in one frame", step.get() in 0.01f..0.45f)
            f.awaitNativeColor(Color.BLUE)
            f.command("finish")
        }
    }

    @Test fun aCurlAfterASlideCurls() {
        Harness().use { f ->
            val page = slideFixture(f)
            f.command("start") { key = "current"; destination = "next"; slide = true; progress = 0.25f }
            f.awaitMoved(page, -w / 4, "The slide")
            f.command("animate") { commit = false }; f.command("finish")
            f.command("start") { key = "current"; destination = "next"; progress = 0.25f; turnId = 1 }
            // A curled page has not moved: its flat part is still in place.
            f.awaitNativeColor(page[h / 2 * w + 4], 4)
            assertTrue((0 until w / 2).all { absColor(f.nativePixel(it, h / 2), page[h / 2 * w + it]) <= 3 })
            f.command("animate") { commit = true; turnId = 1 }; f.command("finish") { turnId = 1 }
        }
    }

    @Test fun cancellingBeforeSettlementHidesTheNativeSheetAndAllowsTheNextTurn() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green")
            f.command("start") { key = "red"; destination = "green"; progress = 0.3f }
            instrumentation.runOnMainSync { assertEquals(1f, f.nativeView().host.alpha, 0f) }
            f.command("cancel")
            instrumentation.runOnMainSync {
                assertEquals("A cancelled drag must not leave a stale native cover", 0f, f.nativeView().host.alpha, 0f)
            }
            f.command("finish")
            f.command("start") { key = "green"; destination = "red"; forward = false; turnId = 1 }
            f.command("animate") { commit = true; turnId = 1 }
            f.awaitNativeColor(Color.RED)
            f.color("red"); f.command("finish") { turnId = 1 }
        }
    }

    @Test fun aCancelBeforeTheSceneIsReadyKeepsTheCoverHidden() {
        assumeFalse("RuntimeShader prepares its scene before start returns", runtimeShader)
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green")
            // The scene is prepared on the GL thread, so the cancel reaches
            // the main thread before the start callback does.
            val started = CountDownLatch(1)
            var alpha = -1f
            instrumentation.runOnMainSync {
                f.paper.command(f.args("start") { key = "red"; destination = "green"; progress = 0.3f }) { _, _ ->
                    alpha = f.nativeView().host.alpha; started.countDown()
                }
                f.paper.command(f.args("cancel")) { _, _ -> }
            }
            assertTrue(started.await(6, TimeUnit.SECONDS))
            assertEquals("A cancelled scene must not restore its cover", 0f, alpha, 0f)
            f.command("finish")
            instrumentation.runOnMainSync { assertNotEquals(1f, f.nativeView().host.alpha) }
        }
    }

    @Test fun anotherReadersCaptureDoesNotDestroyTheActiveOwnersPendingFinish() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green")
            f.command("start") { key = "red"; destination = "green" }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.GREEN)
            val canvas = f.nativeView()
            val finished = CountDownLatch(1)
            val finishError = AtomicReference<String>()
            instrumentation.runOnMainSync {
                f.holdPresentation = true
                f.paper.command(f.args("finish")) { _, error ->
                    finishError.set(error); finished.countDown()
                }
            }
            val other = f.command("capture") { owner = 2; key = "other"; requestId = 99 }
            assertFalse("Reject only the competing capture", other.optBoolean("ready", true))
            assertEquals("Keep the current owner's pending finish", 1L, finished.count)
            assertSame("Keep the current owner's GPU scene", canvas, f.nativeView())
            f.awaitNativeColor(Color.GREEN)
            f.color("lime")
            instrumentation.runOnMainSync {
                f.holdPresentation = false
                f.heldPresentations.toList().forEach { it() }; f.heldPresentations.clear()
            }
            assertTrue(finished.await(6, TimeUnit.SECONDS))
            assertNull(finishError.get())
            f.command("start") { key = "green"; destination = "red"; forward = false }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.RED)
            f.color("red"); f.command("finish")
        }
    }

    @Test fun keepsTheRestoredPageCoveredUntilItsWebViewFrameIsReady() {
        Harness().use { f ->
            f.capture("current")
            f.command("cover") { key = "current" }
            f.awaitNativeColor(Color.RED)
            // Neighbour preparation changes the live WebView under the cover.
            f.color("lime"); f.capture("neighbour")
            assertEquals(Color.GREEN, f.activityPixel())
            val idle = CountDownLatch(1)
            instrumentation.runOnMainSync {
                f.holdPresentation = true
                f.paper.command(f.args("idle")) { _, _ -> idle.countDown() }
                assertEquals("Do not expose the previous preview before restoration is painted",
                    1f, f.nativeView().host.alpha, 0f)
                assertEquals("Idle must wait for the restored WebView frame", 1L, idle.count)
            }
            f.color("red")
            instrumentation.runOnMainSync {
                f.holdPresentation = false
                f.heldPresentations.toList().forEach { it() }
                f.heldPresentations.clear()
            }
            assertTrue(idle.await(6, TimeUnit.SECONDS))
            assertEquals(Color.RED, f.activityPixel())
        }
    }

    @Test fun preservesSinglePixelDetailAtFullPhoneResolution() {
        Harness().use { f ->
            val rows = 2339
            lateinit var canvas: PaperSurface
            lateinit var window: PopupWindow
            val rendered = CountDownLatch(1)
            val error = AtomicReference<Exception>()
            instrumentation.runOnMainSync {
                canvas = if (runtimeShader) NativePaperRuntimeView(f.activity) else NativePaperView(f.activity)
                window = PopupWindow(canvas.host, w, rows, false).apply {
                    isClippingEnabled = false
                    showAtLocation(f.web, Gravity.TOP or Gravity.LEFT, 0, 0)
                }
                val image = Bitmap.createBitmap(w, rows, Bitmap.Config.ARGB_8888)
                val pixels = IntArray(w * rows) { if ((it / w) % 2 == 0) Color.BLACK else Color.WHITE }
                image.setPixels(pixels, 0, w, 0, 0, w, rows)
                canvas.upload("detail", image, { true }) { accepted, _, uploadError ->
                    if (!accepted || uploadError != null) { error.set(uploadError ?: Exception("Upload rejected")); rendered.countDown() }
                    else canvas.scene("detail", "detail", true, false, 0f, 0.5f, 1) {
                        error.set(it); rendered.countDown()
                    }
                }
            }
            try {
                assertTrue(rendered.await(6, TimeUnit.SECONDS)); assertNull(error.get())
                instrumentation.waitForIdleSync()
                instrumentation.runOnMainSync {
                    val image = paperFrame(canvas)!!
                    try {
                        assertEquals(rows, image.height)
                        for (y in 32 until rows - 32) {
                            val expected = if (y % 2 == 0) Color.BLACK else Color.WHITE
                            val actual = image.getPixel(w / 2, y)
                            assertTrue("Unblurred native row $y expected ${Integer.toHexString(expected)} actual ${Integer.toHexString(actual)}", absColor(expected, actual) <= 3)
                        }
                    } finally { image.recycle() }
                }
            } finally {
                instrumentation.runOnMainSync { window.dismiss(); canvas.dispose() }
            }
        }
    }

    @Test fun capturesThePageUnderTheNativeCoverWithoutReturningImageBytes() {
        Harness().use { f ->
            val metadata = f.capture("one")
            assertEquals("Source WebView pixels", Color.RED, f.activityPixel())
            assertTrue(metadata.getBoolean("ready")); assertFalse(metadata.has("data"))
            assertTrue(metadata.toString().length < 256)
            f.command("cover") { key = "one" }
            f.awaitNativeColor(Color.RED)
            f.color("rgb(0,255,0)")
            f.capture("two")
            f.awaitNativeColor(Color.RED) // Native cover did not capture itself.
            assertEquals(Color.GREEN, f.activityPixel())
            f.command("start") { key = "one"; destination = "two" }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.GREEN)
            f.command("finish")
            assertEquals(Color.GREEN, f.activityPixel())
        }
    }

    @Test fun keepsTheNativeCoverBelowTheKeyboard() {
        Harness().use { f ->
            f.capture("one")
            var attrs: WindowManager.LayoutParams? = null
            instrumentation.runOnMainSync { attrs = f.nativeView().host.rootView.layoutParams as WindowManager.LayoutParams }
            // Without ALT_FOCUSABLE_IM a not-focusable window sits above the IME, and
            // Android drops keyboard touches that pass through another app's window.
            assertEquals("Cover is Z-ordered below the keyboard", WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM,
                attrs!!.flags and WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
            assertEquals("Keyboard does not move the cover", WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING,
                attrs!!.softInputMode and WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST)
        }
    }

    @Test fun freezesTheLandedSheetWhileTheNextFingerArrivesBeforeLiveCommit() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green" }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.GREEN)
            f.touch(MotionEvent.ACTION_DOWN, w - 5f)
            f.touch(MotionEvent.ACTION_MOVE, w - 41f)
            // The old live WebView is still red. A second finger must not
            // reopen that completed red leaf while its green cover is held.
            f.awaitNativeColor(Color.GREEN, 20, h / 2)
            f.touch(MotionEvent.ACTION_UP, w - 41f)
            f.command("move") { progress = 0.1f }
            f.awaitNativeColor(Color.GREEN, 20, h / 2)
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun ignoresAnOldFinishAfterTheNextTurnHasStarted() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; turnId = 11 }
            f.command("animate") { commit = true; turnId = 11 }
            f.color("lime"); f.command("finish") { turnId = 11 }
            f.command("start") { key = "green"; destination = "red"; forward = false; turnId = 12 }
            f.command("finish") { turnId = 11 }
            instrumentation.runOnMainSync { assertEquals(1f, f.nativeView().host.alpha, 0f) }
            f.command("animate") { commit = true; turnId = 12 }
            f.awaitNativeColor(Color.RED)
            f.color("red"); f.command("finish") { turnId = 12 }
        }
    }

    @Test fun showsACurlWhenAFastFlickEndsBeforeTheNativeSceneStarts() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 1f; released = true }
            // With no finger left, a buffered 100% swipe used to start with
            // an empty leaf and skip animation entirely.
            val deadline = SystemClock.uptimeMillis() + 2000
            var visible = false
            while (!visible && SystemClock.uptimeMillis() < deadline) {
                val pixel = f.nativePixel(20, h / 2)
                visible = Color.red(pixel) > Color.green(pixel)
                if (!visible) Thread.sleep(16)
            }
            assertTrue("Fast released swipe still has a visible turning leaf", visible)
            f.command("animate") { commit = true; progress = 1f }
            f.awaitNativeColor(Color.GREEN)
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun keepsFollowingJsMovesWhenTheNativeListenerMissedTheInitialDown() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            // A controller created during this touch has no native DOWN.
            f.command("start") { key = "red"; destination = "green"; progress = 0.1f }
            f.command("move") { progress = 0.5f }
            f.awaitNativeColor(Color.GREEN, 250, h / 2)
            f.command("animate") { commit = true; progress = 0.5f }
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun aFirstTouchMovesTheEdgeAsFarAsTheFingerWhereItWentDown() {
        Harness().use { f ->
            // The leaf's front ends and its back starts where the finger is.
            fun edgeAt(distance: Float): Boolean {
                val x = ((1 - distance) * w).toInt(); val y = (h * 0.7f).toInt()
                val deadline = SystemClock.uptimeMillis() + 2000
                while (SystemClock.uptimeMillis() < deadline) {
                    if (absColor(f.nativePixel(x - 12, y), Color.RED) < 30 && absColor(f.nativePixel(x + 12, y), Color.RED) in 31..100) return true
                    Thread.sleep(16)
                }
                return false
            }
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 0.3f; grabY = 0.4f; row = 0.7f }
            assertTrue("The edge starts at the finger", edgeAt(0.3f))
            f.command("move") { progress = 0.5f; grabY = 0.35f; row = 0.7f }
            assertTrue("The edge follows the finger", edgeAt(0.5f))
            f.command("animate") { commit = true; progress = 0.5f }
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun aQueuedCompletionCannotSkipTheNextVisibleAnimation() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 0.2f; released = true }
            f.command("complete")
            val done = CountDownLatch(1)
            val error = AtomicReference<String>()
            instrumentation.runOnMainSync {
                val progress = NativePaperTurn::class.java.getDeclaredField("progress").apply { isAccessible = true }
                val visible = progress.getFloat(f.paper)
                assertTrue("The leaf is on its way at $visible", visible in 0.1f..0.9f)
                f.paper.command(f.args("animate") { commit = true }) { _, message ->
                    error.set(message); done.countDown()
                }
                val animation = NativePaperTurn::class.java.getDeclaredField("animation").apply { isAccessible = true }
                assertNotNull("A quick following gesture must leave a visible settling animation", animation.get(f.paper))
                f.paper.command(f.args("complete")) { _, _ -> }
                assertEquals("Repeated input must not snap the leaf straight to its final pose",
                    visible, progress.getFloat(f.paper), 0.001f)
            }
            assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
            f.awaitNativeColor(Color.GREEN)
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun everyTapPresentsCurvedFramesEvenWhenTheGlWorkerFallsBehind() {
        assumeFalse("RuntimeShader has no GL worker", runtimeShader)
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            for (turn in 0 until 3) {
                val forward = turn % 2 == 0
                f.command("start") {
                    key = if (forward) "red" else "green"
                    destination = if (forward) "green" else "red"
                    this.forward = forward; released = true
                }
                val curved = java.util.concurrent.atomic.AtomicInteger()
                val blocked = CountDownLatch(1)
                val release = CountDownLatch(1)
                val done = CountDownLatch(1)
                val error = AtomicReference<String>()
                instrumentation.runOnMainSync {
                    val canvas = f.glView()
                    canvas.surfaceTextureListener = object : android.view.TextureView.SurfaceTextureListener {
                        override fun onSurfaceTextureAvailable(t: android.graphics.SurfaceTexture, w: Int, h: Int) = canvas.onSurfaceTextureAvailable(t, w, h)
                        override fun onSurfaceTextureSizeChanged(t: android.graphics.SurfaceTexture, w: Int, h: Int) = canvas.onSurfaceTextureSizeChanged(t, w, h)
                        override fun onSurfaceTextureDestroyed(t: android.graphics.SurfaceTexture) = canvas.onSurfaceTextureDestroyed(t)
                        override fun onSurfaceTextureUpdated(t: android.graphics.SurfaceTexture) {
                            val image = canvas.bitmap!!
                            try {
                                // Sample the whole row: this readback delays the layer's
                                // update, so TextureView can drop a pose for the next one.
                                val first = image.getPixel(w / 16, h / 2)
                                if ((2..15).any { absColor(first, image.getPixel(w * it / 16, h / 2)) > 10 }) curved.incrementAndGet()
                            } finally { image.recycle() }
                            canvas.onSurfaceTextureUpdated(t)
                        }
                    }
                    val worker = NativePaperView::class.java.getDeclaredField("worker").apply { isAccessible = true }.get(canvas) as Handler
                    worker.post { blocked.countDown(); release.await(2, TimeUnit.SECONDS) }
                    f.paper.command(f.args("animate") { commit = true }) { _, message -> error.set(message); done.countDown() }
                    f.paper.command(f.args("complete")) { _, _ -> }
                }
                assertTrue(blocked.await(2, TimeUnit.SECONDS))
                Thread.sleep(200) // Longer than the accelerated animation's whole clock.
                release.countDown()
                assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
                assertTrue("Tap $turn must present multiple curved frames, not just its final page", curved.get() >= 2)
                f.color(if (forward) "lime" else "red"); f.command("finish")
            }
        }
    }

    @Test fun aSettleMovesTheSheetOnMostFrames() {
        assumeFalse("RuntimeShader draws in the popup's own frames", runtimeShader)
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 0f }
            val frames = java.util.concurrent.atomic.AtomicInteger()
            val still = java.util.concurrent.atomic.AtomicInteger()
            val done = CountDownLatch(1)
            val error = AtomicReference<String>()
            instrumentation.runOnMainSync {
                val progress = NativePaperTurn::class.java.getDeclaredField("progress").apply { isAccessible = true }
                val drawnBefore = NativePaperView::class.java.getDeclaredField("drawnBefore").apply { isAccessible = true }
                val view = f.glView()
                val choreographer = android.view.Choreographer.getInstance()
                choreographer.postFrameCallback(object : android.view.Choreographer.FrameCallback {
                    var last = 0f
                    var behind = false
                    override fun doFrame(now: Long) {
                        // Count the frames until the sheet lands, and those on which it
                        // stood still. A slow GPU may hold it: the pose before the last
                        // was not on screen yet.
                        val pose = progress.getFloat(f.paper)
                        if (pose >= 1f || done.count == 0L) return
                        frames.incrementAndGet()
                        if (pose == last && !behind) still.incrementAndGet()
                        last = pose
                        behind = view.surfaceTexture!!.timestamp < drawnBefore.getLong(view)
                        choreographer.postFrameCallback(this)
                    }
                })
                f.paper.command(f.args("animate") { commit = true }) { _, message -> error.set(message); done.countDown() }
            }
            assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
            // Waiting for each pose to be on screen before drawing the next
            // left the sheet still on a quarter of the frames or more.
            assertTrue("stood still on ${still.get()} of ${frames.get()} frames with the screen caught up", still.get() <= 3)
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun cancellingAnUnpresentedFrameDoesNotCompleteTheFollowingTurn() {
        assumeFalse("RuntimeShader has no GL worker to hold a frame on", runtimeShader)
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 0.2f }
            val release = CountDownLatch(1)
            val done = CountDownLatch(1)
            val result = AtomicReference<JSObject>()
            instrumentation.runOnMainSync {
                val worker = NativePaperView::class.java.getDeclaredField("worker").apply { isAccessible = true }.get(f.glView()) as Handler
                worker.post { release.await(2, TimeUnit.SECONDS) }
                f.paper.command(f.args("animate") { commit = true }) { value, _ -> result.set(value); done.countDown() }
            }
            Thread.sleep(40)
            f.command("cancel")
            release.countDown()
            assertTrue(done.await(4, TimeUnit.SECONDS))
            assertTrue(result.get().getBoolean("cancelled"))
            f.awaitNativeColor(Color.RED); f.command("finish")
            f.command("start") { key = "red"; destination = "green"; turnId = 1 }
            f.command("animate") { commit = true; turnId = 1 }
            f.awaitNativeColor(Color.GREEN)
            f.color("lime"); f.command("finish") { turnId = 1 }
        }
    }

    @Test fun startsFallbackSettlementAtTheVisiblePoseInsteadOfJumpingToAQueuedRelease() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            f.command("start") { key = "red"; destination = "green"; progress = 0.1f }
            f.command("move") { progress = 0.4f }
            val done = CountDownLatch(1)
            val error = AtomicReference<String>()
            var visible = -1f
            var startProgress = -1f
            instrumentation.runOnMainSync {
                val field = NativePaperTurn::class.java.getDeclaredField("progress").apply { isAccessible = true }
                visible = field.getFloat(f.paper)
                f.paper.command(f.args("animate") { commit = true; progress = 1f }) { _, message ->
                    error.set(message); done.countDown()
                }
                startProgress = field.getFloat(f.paper)
            }
            assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
            f.awaitNativeColor(Color.GREEN)
            assertTrue("The leaf is on its way at $visible", visible in 0.1f..0.9f)
            assertEquals("Settlement starts at the visible leaf, not the queued 100% release", visible, startProgress, 0.001f)
            f.color("lime"); f.command("finish")
        }
    }

    @Test fun followsNativeTouchAndKeepsThePreviousSheetUntilTheLivePageIsPresented() {
        Harness().use { f ->
            f.capture("one"); f.command("cover") { key = "one" }
            f.color("rgb(0,255,0)"); f.capture("two"); f.color("red")
            f.touch(MotionEvent.ACTION_DOWN, w - 5f)
            val started = f.command("start") { key = "one"; destination = "two" }
            assertTrue(started.getBoolean("touchTracked"))
            f.touch(MotionEvent.ACTION_MOVE, w * 0.4f)
            f.awaitNativeColor(Color.GREEN, w - 5, h / 2) // No JS move command.
            f.touch(MotionEvent.ACTION_UP, w * 0.4f)
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.GREEN)
            f.color("rgb(0,255,0)"); f.command("finish")

            f.command("start") { key = "two"; destination = "one"; forward = false }
            f.awaitNativeColor(Color.GREEN)
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.RED)
            assertEquals(Color.GREEN, f.activityPixel()) // Old live page still covered.
            f.color("red"); f.command("finish")
            assertEquals(Color.RED, f.activityPixel())
            instrumentation.runOnMainSync { assertTrue(f.nativeView().host.alpha < 0.01f) }
        }
    }

    @Test fun cancelsAnInFlightNativeCaptureWithoutAResultBitmap() {
        Harness().use { f ->
            val completed = CountDownLatch(2)
            val captured = AtomicReference<JSObject>()
            val error = AtomicReference<String>()
            instrumentation.runOnMainSync {
                f.paper.command(f.args("capture") { key = "obsolete"; requestId = 41 }) { result, message ->
                    captured.set(result); if (message != null) error.set(message); completed.countDown()
                }
                f.paper.command(f.args("abortCapture") { requestId = 41 }) { _, message ->
                    if (message != null) error.set(message); completed.countDown()
                }
            }
            assertTrue(completed.await(3, TimeUnit.SECONDS)); assertNull(error.get())
            assertFalse(captured.get().getBoolean("ready"))
            assertFalse(captured.get().has("data"))
            f.capture("one"); f.command("cover") { key = "one" }; f.awaitNativeColor(Color.RED)
        }
    }

    @Test fun honoursCancellationThatArrivesBeforeTheFirstCapture() {
        Harness().use { f ->
            f.command("abortCapture") { requestId = 42 }
            val cancelled = f.command("capture") { key = "obsolete"; requestId = 42 }
            assertFalse(cancelled.getBoolean("ready"))
            f.capture("current"); f.command("cover") { key = "current" }
            f.awaitNativeColor(Color.RED)
        }
    }

    @Test fun aStaleReplacementUploadKeepsTheResidentPage() {
        Harness().use { f ->
            f.capture("current")
            // The replacement is valid when its upload starts and stale once
            // its pixels are on the GPU.
            val done = CountDownLatch(1)
            var accepted = true
            var keys = emptyList<String>()
            instrumentation.runOnMainSync {
                val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLUE) }
                var checks = 0
                f.nativeView().upload("current", bitmap, { checks++ == 0 }) { ok, resident, _ ->
                    accepted = ok; keys = resident; done.countDown()
                }
            }
            assertTrue(done.await(3, TimeUnit.SECONDS))
            assertFalse(accepted)
            assertTrue("The resident page stays in the bank", "current" in keys)
            f.command("cover") { key = "current" }
            f.awaitNativeColor(Color.RED)
        }
    }

    // The page a turn leaves is one page away, so turning back starts from resident sheets.
    @Test fun keepsBothNeighboursAfterATurnEitherWay() {
        Harness().use { f ->
            fun turn(from: String, to: String, forwards: Boolean) {
                f.command("start") { key = from; destination = to; forward = forwards; released = true }
                f.command("animate") { commit = true }
                f.command("finish"); f.command("cover") { key = to }
            }
            fun pages(result: JSObject) = result.getJSONArray("keys").let { keys ->
                (0 until keys.length()).map { keys.getString(it) }.toSet()
            }
            // Warm-up takes the current page, then the next and the previous one.
            for (page in listOf("5", "6", "4")) f.capture(page)
            turn("5", "6", true)
            assertEquals("forward", setOf("5", "6", "7"), pages(f.capture("7")))
            turn("6", "5", false)
            assertEquals("back", setOf("4", "5", "6"), pages(f.capture("4")))
        }
    }

    @Test fun removesAnUploadedAbortedPageBeforeReportingTheTextureBank() {
        Harness().use { f ->
            f.capture("obsolete")
            f.command("abortCapture") { requestId = f.request }
            val next = f.capture("current")
            assertFalse(next.getJSONArray("keys").toString().contains("obsolete"))
            f.command("cover") { key = "current" }
            f.awaitNativeColor(Color.RED)
            for (key in listOf("next", "previous", "extra")) {
                val metadata = f.capture(key)
                assertTrue(metadata.getJSONArray("keys").length() <= 3)
            }
        }
    }

    @Test fun repeatedlyCompletesAnimationTailsWithoutExposingTheOldLivePage() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            for (turn in 0 until 8) {
                val forwards = turn % 2 == 0
                val source = if (forwards) "red" else "green"
                val target = if (forwards) "green" else "red"
                f.command("start") { key = source; destination = target; forward = forwards }
                val done = CountDownLatch(2)
                val error = AtomicReference<String>()
                instrumentation.runOnMainSync {
                    for (op in listOf("animate", "complete")) {
                        f.paper.command(f.args(op) { commit = true }) { _, message ->
                            if (message != null) error.set(message)
                            done.countDown()
                        }
                    }
                }
                assertTrue(done.await(4, TimeUnit.SECONDS)); assertNull(error.get())
                f.awaitNativeColor(if (forwards) Color.GREEN else Color.RED)
                assertEquals(if (forwards) Color.RED else Color.GREEN, f.activityPixel())
                f.color(if (forwards) "lime" else "red")
                f.command("finish")
                assertEquals(if (forwards) Color.GREEN else Color.RED, f.activityPixel())
            }
        }
    }

    /** Pages a | b (current, red) | c (destination, lime) are resident and the turn b -> c is settling. */
    private fun settling(f: Harness): Pair<CountDownLatch, AtomicReference<Pair<JSObject?, String?>>> {
        f.color("yellow"); f.capture("a")
        f.color("red"); f.capture("b"); f.command("cover") { key = "b" }
        f.color("lime"); f.capture("c"); f.color("red")
        f.command("start") { key = "b"; destination = "c"; progress = 0.3f }
        val done = CountDownLatch(1)
        val out = AtomicReference<Pair<JSObject?, String?>>()
        instrumentation.runOnMainSync {
            f.paper.command(f.args("animate") { commit = true }) { value, error -> out.set(value to error); done.countDown() }
        }
        return done to out
    }

    private fun Harness.speculative(key: String, configure: NativePaperArgs.() -> Unit = {}) =
        command("capture") { this.key = key; requestId = ++request; allowActive = true; configure() }

    private fun assertSettled(done: CountDownLatch, out: AtomicReference<Pair<JSObject?, String?>>) {
        assertTrue("animate completed", done.await(4, TimeUnit.SECONDS))
        assertNull("animate error", out.get().second)
        assertFalse("animate cancelled", out.get().first?.optBoolean("cancelled") ?: true)
    }

    @Test fun offersSettleCapturesOnlyOnTheRuntimeShaderSurface() {
        Harness().use { f ->
            f.capture("red"); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green"); f.color("red")
            val started = f.command("start") { key = "red"; destination = "green" }
            assertEquals(runtimeShader, started.optBoolean("canPipelineCapture", false))
            f.command("animate") { commit = true }
            f.command("finish")
        }
    }

    @Test fun capturesThePageAfterNextWhileACommittedTurnSettles() {
        Harness().use { f ->
            val (done, out) = settling(f)
            f.color("blue")
            val result = f.speculative("d")
            assertTrue("speculative capture accepted: $result", result.optBoolean("ready", false))
            val array = result.getJSONArray("keys")
            val bank = (0 until array.length()).map { array.getString(it) }
            assertTrue("live pages kept and d added: $bank", bank.containsAll(listOf("b", "c", "d")))
            assertFalse("unused page evicted: $bank", "a" in bank)
            assertSettled(done, out)
            f.awaitNativeColor(Color.GREEN)
            f.command("finish")
            // The next turn starts from resident pages only.
            f.command("start") { key = "c"; destination = "d"; turnId = 1 }
            f.command("animate") { commit = true; turnId = 1 }
            f.awaitNativeColor(Color.BLUE)
            f.command("finish") { turnId = 1 }
        }
    }

    @Test fun refusesUnflaggedAndLivePageCapturesWhileATurnSettles() {
        Harness().use { f ->
            val (done, out) = settling(f)
            f.color("blue")
            assertFalse(f.command("capture") { key = "d"; requestId = ++f.request }.optBoolean("ready", true))
            assertFalse(f.speculative("c").optBoolean("ready", true))
            assertFalse(f.speculative("b").optBoolean("ready", true))
            assertSettled(done, out)
            f.awaitNativeColor(Color.GREEN)
            f.command("finish")
        }
    }

    @Test fun keepsTheSettleWhenASpeculativeCaptureHasNoPixels() {
        Harness().use { f ->
            val (done, out) = settling(f)
            // A CSS size that rounds to no device pixels.
            val density = f.activity.resources.displayMetrics.density
            assertFalse(f.speculative("d") { width = 0.1f / density }.optBoolean("ready", true))
            assertSettled(done, out)
            f.awaitNativeColor(Color.GREEN)
            f.command("finish")
        }
    }

    @Test fun keepsTheSettleWhenASpeculativeUploadFails() {
        // RuntimeShader reads a pixel at (2,2) before storing a page, so a 1 px page fails its upload.
        assumeTrue(runtimeShader)
        Harness().use { f ->
            val (done, out) = settling(f)
            val density = f.activity.resources.displayMetrics.density
            assertFalse(f.speculative("d") { width = 1f / density; height = 1f / density }.optBoolean("ready", true))
            assertSettled(done, out)
            f.awaitNativeColor(Color.GREEN)
            f.command("finish")
        }
    }
}

/** The same controller tests on the API 33+ RuntimeShader surface, which phones use for single-column turns. */
@RunWith(AndroidJUnit4::class)
class NativePaperTurnRuntimeShaderTest : NativePaperTurnTest() {
    override val runtimeShader = true

    @Before fun needsRuntimeShader() = assumeTrue(Build.VERSION.SDK_INT >= 33)

    @Test fun aSpreadTurnsOnGlAndOneColumnTurnsBackOnRuntimeShader() {
        Harness().use { f ->
            f.capture("red")
            // Rotating to a spread relayouts and recaptures; capture asserts the surface.
            f.capture("red", columns = 2); f.command("cover") { key = "red" }
            f.color("lime"); f.capture("green", columns = 2); f.color("red")
            f.command("start") { key = "red"; destination = "green"; columns = 2 }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.GREEN)
            f.color("lime"); f.command("finish")
            f.capture("green"); f.command("cover") { key = "green" }
            f.color("red"); f.capture("red")
            f.command("start") { key = "green"; destination = "red" }
            f.command("animate") { commit = true }
            f.awaitNativeColor(Color.RED)
            f.color("red"); f.command("finish")
        }
    }
}
