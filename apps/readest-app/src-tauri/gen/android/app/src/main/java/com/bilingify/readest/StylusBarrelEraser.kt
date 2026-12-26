package com.bilingify.readest

import android.view.MotionEvent

/** Preserves a button-held pen contact as an eraser in Android WebView. */
internal class StylusBarrelEraser {
    private var pointerId: Int? = null

    /** Returns a replacement owned by the caller, or null to forward the original event. */
    fun convert(event: MotionEvent): MotionEvent? {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pointerId = null
                trackContact(event)
            }
            MotionEvent.ACTION_POINTER_DOWN -> trackContact(event)
        }

        // WebView forwards the eraser tool type, but drops barrel-button state
        // from stylus contact events. Keep the tool type stable through lift.
        val eraserIndex = pointerId?.let(event::findPointerIndex) ?: -1
        when (event.actionMasked) {
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> pointerId = null
            MotionEvent.ACTION_POINTER_UP -> {
                if (event.actionIndex == eraserIndex) pointerId = null
            }
        }
        return if (eraserIndex < 0) null else eraserTouchEvent(event, eraserIndex)
    }

    private fun trackContact(event: MotionEvent) {
        val index = event.actionIndex
        if (event.getToolType(index) == MotionEvent.TOOL_TYPE_STYLUS &&
            (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
        ) {
            pointerId = event.getPointerId(index)
        }
    }

    private fun eraserTouchEvent(event: MotionEvent, eraserIndex: Int): MotionEvent {
        val properties = Array(event.pointerCount) { index ->
            MotionEvent.PointerProperties().apply { event.getPointerProperties(index, this) }
        }
        properties[eraserIndex].toolType = MotionEvent.TOOL_TYPE_ERASER
        val coords = Array(event.pointerCount) { MotionEvent.PointerCoords() }

        fun readSample(sample: Int): Long {
            if (sample == event.historySize) {
                coords.forEachIndexed { index, coord -> event.getPointerCoords(index, coord) }
                return event.eventTime
            }
            coords.forEachIndexed { index, coord ->
                event.getHistoricalPointerCoords(index, sample, coord)
            }
            return event.getHistoricalEventTime(sample)
        }

        val converted = MotionEvent.obtain(
            event.downTime, readSample(0), event.action, event.pointerCount, properties, coords,
            event.metaState, event.buttonState, event.xPrecision, event.yPrecision,
            event.deviceId, event.edgeFlags, event.source, event.flags,
        )
        for (sample in 1..event.historySize) {
            converted.addBatch(readSample(sample), coords, event.metaState)
        }
        return converted
    }
}
