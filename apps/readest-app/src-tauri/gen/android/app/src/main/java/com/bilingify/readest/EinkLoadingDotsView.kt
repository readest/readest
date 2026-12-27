package com.bilingify.readest

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import android.view.View

/**
 * Simple 1 fps oscillating three-dot loading placeholder for e-ink displays.
 *
 * Three solid ink dots always stay visible; the active dot is twice the
 * diameter of the other two and steps across them (1 -> 2 -> 3 -> 2 -> 1),
 * conveying motion with pure ink and shape instead of gray levels that e-ink
 * contrast/refresh processing cannot render reliably.
 *
 * The 1000 ms beat matches an e-ink panel's ~2 fps sampling (each step lands
 * in two samples). The beat starts on the first draw, so the left dot holds a
 * full interval once it is actually on screen.
 */
internal class EinkLoadingDotsView(
    context: Context,
    bgColor: Int,
) : View(context) {

    private val inkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = dotColorForBackground(bgColor)
        style = Paint.Style.FILL
    }
    private val handler = Handler(Looper.getMainLooper())
    private var stepIndex = 0 // start on first (left) dot: 1 -> 2 -> 3 -> 2 -> 1
    private var running = false
    private var beatScheduled = false

    private val step = object : Runnable {
        override fun run() {
            if (!running) return
            stepIndex = (stepIndex + 1) % SEQUENCE.size
            invalidate()
            handler.postDelayed(this, FRAME_INTERVAL_MS)
        }
    }

    fun start() {
        if (running) return
        running = true
        stepIndex = 0
        // Arm the first beat in onDraw: before first draw the window may still
        // be off-screen, and ticks spent there would warp the visible phase.
        invalidate()
    }

    fun stop() {
        running = false
        beatScheduled = false
        handler.removeCallbacks(step)
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (running && !beatScheduled) {
            beatScheduled = true
            handler.postDelayed(step, FRAME_INTERVAL_MS)
        }
        val scale = minOf(width, height) / VIEWPORT_SIZE
        val cy = DOT_Y * scale
        val activeRadius = DOT_RADIUS * scale
        val inactiveRadius = INACTIVE_DOT_RADIUS * scale
        val activeDot = SEQUENCE[stepIndex]

        for (i in dotsX.indices) {
            val cx = dotsX[i] * scale
            val radius = if (i == activeDot) activeRadius else inactiveRadius
            canvas.drawCircle(cx, cy, radius, inkPaint)
        }
    }

    companion object {
        private const val FRAME_INTERVAL_MS = 1000L
        private const val VIEWPORT_SIZE = 108f
        private const val DOT_Y = 54f
        private const val DOT_RADIUS = 6f
        private const val INACTIVE_DOT_RADIUS = 3f
        private val dotsX = floatArrayOf(30f, 54f, 78f)
        private val SEQUENCE = intArrayOf(0, 1, 2, 1)

        fun dotColorForBackground(bgColor: Int): Int {
            val luminance = Color.red(bgColor) + Color.green(bgColor) + Color.blue(bgColor)
            return if (luminance < 384) 0xFFE0E0E0.toInt() else 0xFF171717.toInt()
        }
    }
}
