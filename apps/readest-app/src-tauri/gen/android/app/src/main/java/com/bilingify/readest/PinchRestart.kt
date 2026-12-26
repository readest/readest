package com.bilingify.readest

import android.view.MotionEvent
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Once a finger has started a scroll, Chromium passes the page its touch moves only every 200 ms
 * until all fingers lift, so a pinch that follows on from the scroll would zoom in steps. Ends that
 * touch and starts a new one with both fingers down, which has no such limit.
 */
internal class PinchRestart(density: Float, private val dispatch: (MotionEvent) -> Unit) {
    // As for a pinch in useIframeEvents.ts.
    private val pinchThreshold = 24 * density
    private val panThreshold = 12 * density

    private var distance = 0f
    private var x = 0f
    private var y = 0f
    private var watching = false
    private var latest: MotionEvent? = null

    /** Whether the two fingers just began to pinch. The page's answer goes to [restart]. */
    fun startsPinch(event: MotionEvent): Boolean {
        if (latest != null) keep(event)
        if (event.actionMasked == MotionEvent.ACTION_POINTER_DOWN) {
            watching = event.pointerCount == 2
            measure(event)
            return false
        }
        if (event.actionMasked != MotionEvent.ACTION_MOVE || event.pointerCount != 2) watching = false
        if (!watching) return false
        val (oldDistance, oldX, oldY) = Triple(distance, x, y)
        measure(event)
        val spread = abs(distance - oldDistance)
        val pan = hypot(x - oldX, y - oldY)
        if (spread >= pinchThreshold && spread > pan) {
            watching = false
            keep(event)
            return true
        }
        if (pan < panThreshold || pan < spread) {
            distance = oldDistance
            x = oldX
            y = oldY
        }
        return false
    }

    fun restart(wanted: Boolean) {
        val event = latest ?: return
        latest = null
        if (wanted && event.actionMasked == MotionEvent.ACTION_MOVE && event.pointerCount == 2) {
            val secondDown = MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT)
            send(event, MotionEvent.ACTION_CANCEL, 2)
            send(event, MotionEvent.ACTION_DOWN, 1)
            send(event, secondDown, 2)
        }
        event.recycle()
    }

    private fun measure(event: MotionEvent) {
        if (event.pointerCount < 2) return
        distance = hypot(event.getX(1) - event.getX(0), event.getY(1) - event.getY(0))
        x = (event.getX(0) + event.getX(1)) / 2
        y = (event.getY(0) + event.getY(1)) / 2
    }

    private fun keep(event: MotionEvent) {
        latest?.recycle()
        latest = MotionEvent.obtain(event)
    }

    private fun send(event: MotionEvent, action: Int, pointerCount: Int) {
        val properties = Array(pointerCount) { index ->
            MotionEvent.PointerProperties().apply { event.getPointerProperties(index, this) }
        }
        val coords = Array(pointerCount) { index ->
            MotionEvent.PointerCoords().apply { event.getPointerCoords(index, this) }
        }
        val touch = MotionEvent.obtain(
            event.eventTime, event.eventTime, action, pointerCount, properties, coords,
            event.metaState, event.buttonState, event.xPrecision, event.yPrecision,
            event.deviceId, event.edgeFlags, event.source, event.flags,
        )
        dispatch(touch)
        touch.recycle()
    }
}
