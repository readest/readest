package com.readest.native_bridge

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.graphics.Rect
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import java.lang.reflect.Method

/**
 * Paints the stroke being drawn in a layer over the WebView, straight from the
 * touch events, so ink reaches a slow e-ink screen without waiting for the page.
 * It uses no vendor SDK. The page still gets every event and owns the ink: it
 * paints the finished stroke itself, and this layer then drops its copy.
 */
internal class NativeInkController : PenInputController {
    private var layer: InkLayer? = null

    override fun isBooxDevice() = false
    override fun canRawDraw() = false
    override fun paintsInk() = true

    override fun start(
        view: View,
        region: PenRegion,
        pen: PenStyle,
        onBatch: (List<PenPoint>, PenEventKind) -> Unit,
    ) {
        val webView = view as? WebView ?: return
        val parent = webView.parent as? ViewGroup ?: return
        val layer = layer ?: InkLayer(webView).also {
            layer = it
            parent.addView(it, ViewGroup.LayoutParams(MATCH, MATCH))
        }
        layer.region = region
        layer.pen = pen
    }

    override fun stop() {
        layer?.let { (it.parent as? ViewGroup)?.removeView(it) }
        layer = null
    }

    override fun onViewTouch(event: MotionEvent) {
        layer?.onPen(event)
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
    }
}

/** The page's own width for a pressure; see `pressureScale` in renderer.ts. */
internal fun inkWidth(pen: PenStyle, pressure: Float): Float =
    if (pen.marker) pen.widthPx else pen.widthPx * (0.5f + pressure.coerceIn(0f, 1f))

/** Whether a pen coming down here leaves ink: not on the bars, nor as an eraser. */
internal fun inkStartsAt(pen: PenStyle, x: Float, y: Float): Boolean =
    !pen.erasing && pen.excludes.none { it.holds(x, y) }

private fun PenRegion.holds(x: Float, y: Float) =
    x >= left && x < left + width && y >= top && y < top + height

/**
 * iReader's firmware picks how the next frame reaches the panel. An app's frame
 * gets a slow gray mode; its own pen gets DU, black and white and much faster.
 * Null where the firmware has no such call.
 */
private val setNextPostMode: Method? by lazy {
    try {
        Class.forName("android.eink.EPDCDevice").getMethod("setForceNextPostMode", Integer.TYPE)
    } catch (e: ReflectiveOperationException) {
        null
    }
}

/** DU, with the flag that iReader's own reader sets on every mode it forces. */
private const val IREADER_DU = 0x01000001

private class InkLayer(private val webView: WebView) :
    SurfaceView(webView.context), SurfaceHolder.Callback {
    lateinit var region: PenRegion
    lateinit var pen: PenStyle

    private val main = Handler(Looper.getMainLooper())
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG)
    private val copy = Paint()
    private var bitmap: Bitmap? = null
    private var canvas: Canvas? = null

    /** What the layer shows ink in. */
    private val inked = RectF()
    private var pointer: Int? = null
    private var strokes = 0L

    /** Points of the stroke painted so far. */
    private var count = 0
    private var x = 0f
    private var y = 0f

    /** Drops this copy of a finished stroke, once the page has drawn its own. */
    private val handOver = Runnable {
        webView.postVisualStateCallback(strokes, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                // A stroke begun since is still this layer's to show.
                if (requestId == strokes) clear()
            }
        })
    }

    init {
        setZOrderOnTop(true)
        holder.setFormat(PixelFormat.TRANSPARENT)
        holder.addCallback(this)
    }

    override fun surfaceCreated(holder: SurfaceHolder) {}

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { canvas = Canvas(it) }
        inked.setEmpty()
        post(Rect(0, 0, width, height))
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        main.removeCallbacks(handOver)
        bitmap = null
        canvas = null
        pointer = null
    }

    fun onPen(event: MotionEvent) {
        val index = event.actionIndex
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (event.getToolType(index) != MotionEvent.TOOL_TYPE_STYLUS) return
                if (!inkStartsAt(pen, event.getX(index), event.getY(index))) return
                main.removeCallbacks(handOver)
                webView.requestUnbufferedDispatch(event)
                pointer = event.getPointerId(index)
                strokes++
                count = 0
                draw(event, index)
            }
            MotionEvent.ACTION_MOVE -> {
                val at = pointer?.let(event::findPointerIndex) ?: return
                if (at >= 0) draw(event, at)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
                if (event.getPointerId(index) != pointer) return
                draw(event, index)
                pointer = null
                main.postDelayed(handOver, if (pen.marker) MARKER_HAND_OVER_MS else HAND_OVER_MS)
            }
            MotionEvent.ACTION_CANCEL -> if (pointer != null) {
                pointer = null
                clear()
            }
        }
    }

    private fun draw(event: MotionEvent, index: Int) {
        val dirty = RectF()
        for (i in 0 until event.historySize) {
            lineTo(
                event.getHistoricalX(index, i),
                event.getHistoricalY(index, i),
                event.getHistoricalPressure(index, i),
                dirty,
            )
        }
        lineTo(event.getX(index), event.getY(index), event.getPressure(index), dirty)
        inked.union(dirty)
        post(Rect().also { dirty.roundOut(it) }, live = true)
    }

    private fun lineTo(toX: Float, toY: Float, pressure: Float, dirty: RectF) {
        val canvas = canvas ?: return
        // The page keeps a stroke inside its own edges the same way.
        val nx = toX.coerceIn(region.left, region.left + region.width)
        val ny = toY.coerceIn(region.top, region.top + region.height)
        val width = inkWidth(pen, pressure)
        ink.color = pen.color
        ink.strokeWidth = width
        ink.strokeCap = if (pen.marker) Paint.Cap.BUTT else Paint.Cap.ROUND
        copy.alpha = if (pen.marker) MARKER_ALPHA else 255
        canvas.save()
        for (bar in pen.excludes) {
            canvas.clipOutRect(bar.left, bar.top, bar.left + bar.width, bar.top + bar.height)
        }
        if (count == 0) {
            x = nx
            y = ny
            if (!pen.marker) canvas.drawCircle(nx, ny, width / 2, ink)
        } else {
            canvas.drawLine(x, y, nx, ny, ink)
            // A marker's ends are flat; only the joints between its pieces are round.
            if (pen.marker && count > 1) canvas.drawCircle(x, y, width / 2, ink)
        }
        canvas.restore()
        val reach = width / 2 + 2
        dirty.union(
            RectF(minOf(x, nx) - reach, minOf(y, ny) - reach, maxOf(x, nx) + reach, maxOf(y, ny) + reach),
        )
        count++
        x = nx
        y = ny
    }

    private fun clear() {
        if (inked.isEmpty) return
        val area = Rect().also { inked.roundOut(it) }
        canvas?.apply {
            save()
            clipRect(area)
            drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
            restore()
        }
        inked.setEmpty()
        post(area)
    }

    /** Puts [area] of the bitmap on screen, and nothing outside it. [live] ink is in a hurry. */
    private fun post(area: Rect, live: Boolean = false) {
        val bitmap = bitmap ?: return
        if (!area.intersect(0, 0, bitmap.width, bitmap.height)) return
        val screen = holder.lockCanvas(area) ?: return
        screen.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        screen.drawBitmap(bitmap, area, area, copy)
        if (live) {
            try {
                setNextPostMode?.invoke(null, IREADER_DU)
            } catch (e: ReflectiveOperationException) {
                Log.d("NativeInk", "post mode refused: ${e.cause}")
            }
        }
        holder.unlockCanvasAndPost(screen)
    }

    private companion object {
        /** Long enough for a slow page. Two copies of a pen stroke look like one. */
        const val HAND_OVER_MS = 300L

        /** Two copies of a translucent marker look darker, so its copy goes sooner. */
        const val MARKER_HAND_OVER_MS = 50L

        /** `MARKER_OPACITY` in renderer.ts. */
        const val MARKER_ALPHA = 115
    }
}
