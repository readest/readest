package com.readest.native_bridge

import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import com.onyx.android.sdk.api.device.epd.EpdController
import com.onyx.android.sdk.data.note.TouchPoint
import com.onyx.android.sdk.pen.RawInputCallback
import com.onyx.android.sdk.pen.TouchHelper
import com.onyx.android.sdk.pen.data.TouchPointList
import org.lsposed.hiddenapibypass.HiddenApiBypass

/**
 * `booxPen` flavor: drives BOOX low-latency raw drawing through the Onyx Pen
 * SDK. This file and its Gradle dependency are the whole BOOX-specific surface.
 */
object PenInputControllerFactory {
    fun create(): PenInputController = BooxPenInputController()
}

private class BooxPenInputController : PenInputController {
    private var helper: TouchHelper? = null
    private var erasing = false
    private var excludes: List<Rect> = emptyList()
    private var onBars = false
    private val main = Handler(Looper.getMainLooper())
    private val resume = Runnable { resumeInk() }

    /**
     * The SDK reaches BOOX's pen functions by reflection and looks them up once,
     * when EpdController loads. Android blocks them as hidden APIs, and the SDK
     * then fails quietly: it can't map the drawing region and drops every stroke.
     * So they are exempted before anything touches EpdController.
     */
    private val hiddenApisExempted: Boolean by lazy {
        Build.VERSION.SDK_INT < Build.VERSION_CODES.P ||
            HiddenApiBypass.addHiddenApiExemptions("Landroid/onyx/", "Landroid/view/View;")
    }

    override fun isBooxDevice(): Boolean {
        val manufacturer = Build.MANUFACTURER.lowercase()
        val brand = Build.BRAND.lowercase()
        return manufacturer.contains("onyx") || brand.contains("onyx") || brand.contains("boox")
    }

    /**
     * Raw drawing reads an EMR pen layer. Pen-less BOOX readers (the Leaf line)
     * still advertise STYLUS on their capacitive panel, which reports a contact
     * size; a pen digitizer doesn't. Without one, drawing stays on pointer events
     * so a finger still works.
     */
    private fun hasPenDigitizer(): Boolean =
        InputDevice.getDeviceIds().any { id ->
            val device = InputDevice.getDevice(id) ?: return@any false
            device.supportsSource(InputDevice.SOURCE_STYLUS) &&
                device.getMotionRange(MotionEvent.AXIS_TOUCH_MAJOR) == null
        }

    override fun canRawDraw(): Boolean {
        if (!isBooxDevice() || !hasPenDigitizer()) return false
        return try {
            // The SDK loads without an error even when it can't reach the firmware's
            // pen functions. Only then does it know no digitizer size, and pointer
            // events must do the drawing.
            hiddenApisExempted && EpdController.getTouchWidth() > 0f
        } catch (e: Throwable) {
            Log.w(TAG, "BOOX pen SDK unavailable: ${e.message}")
            false
        }
    }

    override fun start(
        view: View,
        region: PenRegion,
        pen: PenStyle,
        onBatch: (List<PenPoint>, PenEventKind) -> Unit,
    ) {
        stop()
        if (!canRawDraw()) return
        val maxPressure = EpdController.getMaxTouchPressure().takeIf { it > 0f } ?: 1f
        fun report(points: TouchPointList, kind: PenEventKind) {
            Log.i(TAG, "$kind points=${points.points.size}")
            onBatch(
                points.points.map {
                    PenPoint(it.x, it.y, (it.pressure / maxPressure).coerceIn(0f, 1f), it.timestamp)
                },
                kind,
            )
        }

        // The SDK paints the stroke itself while the pen moves and hands over
        // the whole stroke on pen-up, so each stroke reaches JS as one batch.
        val callback = object : RawInputCallback() {
            override fun onBeginRawDrawing(b: Boolean, touchPoint: TouchPoint) {
                main.post { resumeInk() }
            }
            override fun onEndRawDrawing(b: Boolean, touchPoint: TouchPoint) {}
            override fun onRawDrawingTouchPointMoveReceived(touchPoint: TouchPoint) {}
            override fun onRawDrawingTouchPointListReceived(touchPointList: TouchPointList) {
                report(touchPointList, PenEventKind.DRAW_END)
            }
            override fun onPenUpRefresh(refreshRect: RectF) {
                main.post { showPage() }
            }
            override fun onBeginRawErasing(b: Boolean, touchPoint: TouchPoint) {
                main.post { pauseInk() }
            }
            override fun onEndRawErasing(b: Boolean, touchPoint: TouchPoint) {
                main.post { showPage() }
            }
            override fun onRawErasingTouchPointMoveReceived(touchPoint: TouchPoint) {}
            override fun onRawErasingTouchPointListReceived(touchPointList: TouchPointList) {
                report(touchPointList, PenEventKind.ERASE_END)
            }
        }
        try {
            erasing = pen.erasing
            excludes = pen.excludes.map { it.toRect() }
            helper = TouchHelper.create(view, callback)
                .setStrokeWidth(pen.widthPx)
                .setStrokeColor(if (pen.marker) withAlpha(pen.color, MARKER_ALPHA) else pen.color)
                .setLimitRect(region.toRect(), excludes)
                .openRawDrawing()
            if (pen.marker) helper?.setStrokeStyle(TouchHelper.STROKE_STYLE_MARKER)
            helper?.setPenUpRefreshEnabled(true)
            helper?.setRawDrawingEnabled(true)
            if (erasing) pauseInk()
        } catch (e: Throwable) {
            Log.e(TAG, "failed to start BOOX raw drawing", e)
            helper = null
        }
    }

    override fun stop() {
        main.removeCallbacks(resume)
        try {
            helper?.closeRawDrawing()
        } catch (e: Throwable) {
            Log.w(TAG, "closeRawDrawing failed: ${e.message}")
        } finally {
            helper = null
        }
    }

    /**
     * While the SDK paints ink it holds back the rest of the screen, so a tap on
     * the drawing bars works but nothing shows it did. Touches on the page are
     * left out: a resting palm must not switch the fast ink off mid-word.
     */
    override fun onViewTouch(event: MotionEvent) {
        if (helper == null) return
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                onBars = excludes.any { it.contains(event.x.toInt(), event.y.toInt()) }
                if (onBars) pauseInk()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (onBars) showPage()
        }
    }

    /** Stops painting ink, which lets the page on screen. The pen is still read. */
    private fun pauseInk() {
        main.removeCallbacks(resume)
        helper?.setRawDrawingRenderEnabled(false)
    }

    /** Back to fast ink; the eraser never paints any. */
    private fun resumeInk() {
        main.removeCallbacks(resume)
        if (!erasing) helper?.setRawDrawingRenderEnabled(true)
    }

    /** Lets the page on screen for long enough to repaint, then resumes the ink. */
    private fun showPage() {
        pauseInk()
        main.postDelayed(resume, PAGE_REPAINT_MS)
    }

    private fun PenRegion.toRect() =
        Rect(left.toInt(), top.toInt(), (left + width).toInt(), (top + height).toInt())

    private fun withAlpha(color: Int, alpha: Int) = (color and 0x00FFFFFF) or (alpha shl 24)

    companion object {
        private const val TAG = "BooxPenController"

        /** Time for the WebView to paint and the panel to show it. */
        private const val PAGE_REPAINT_MS = 600L

        /** The marker's opacity on the page (MARKER_OPACITY in renderer.ts). */
        private const val MARKER_ALPHA = 115
    }
}
