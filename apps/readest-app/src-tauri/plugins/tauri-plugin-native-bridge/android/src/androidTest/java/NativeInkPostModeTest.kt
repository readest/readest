package com.readest.native_bridge

import android.content.Intent
import android.eink.EPDCDevice
import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The ink layer on a device, with a fake of iReader's display class (#9748). */
@RunWith(AndroidJUnit4::class)
class NativeInkPostModeTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val ink = NativeInkController()

    private fun pen(action: Int, x: Float, downTime: Long): MotionEvent {
        val properties = arrayOf(MotionEvent.PointerProperties().apply {
            id = 0
            toolType = MotionEvent.TOOL_TYPE_STYLUS
        })
        val coords = arrayOf(MotionEvent.PointerCoords().apply {
            this.x = x
            y = 200f
            pressure = 0.5f
        })
        return MotionEvent.obtain(
            downTime, SystemClock.uptimeMillis(), action, 1, properties, coords,
            0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_STYLUS, 0,
        )
    }

    private fun touch(action: Int, x: Float, downTime: Long) = instrumentation.runOnMainSync {
        val event = pen(action, x, downTime)
        ink.onViewTouch(event)
        event.recycle()
    }

    /** Runs [test] on the ink layer of an empty page. */
    private fun withLayer(test: (SurfaceView) -> Unit) {
        EPDCDevice.modes.clear()
        val activity = instrumentation.startActivitySync(
            Intent(instrumentation.targetContext, ClipUrlTestActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        lateinit var parent: ViewGroup
        try {
            instrumentation.runOnMainSync {
                parent = FrameLayout(activity)
                val page = WebView(activity)
                parent.addView(page)
                activity.setContentView(parent)
                ink.start(
                    page,
                    PenRegion(0f, 0f, 2000f, 2000f),
                    PenStyle(4f, Color.BLACK, marker = false, erasing = false, excludes = emptyList()),
                ) { _, _ -> }
            }
            val layer = parent.getChildAt(1) as SurfaceView
            val until = SystemClock.uptimeMillis() + 5000
            while (!layer.holder.surface.isValid && SystemClock.uptimeMillis() < until) Thread.sleep(20)
            assertTrue("the layer has a surface", layer.holder.surface.isValid)
            instrumentation.waitForIdleSync()
            test(layer)
        } finally {
            instrumentation.runOnMainSync {
                ink.stop()
                activity.finish()
            }
        }
    }

    @Test
    fun theStrokeBeingDrawnIsShownInTheFirmwaresFastMode() = withLayer {
        assertEquals("an empty layer needs no mode", emptyList<Int>(), EPDCDevice.modes.toList())

        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, 100f, down)
        touch(MotionEvent.ACTION_MOVE, 140f, down)
        touch(MotionEvent.ACTION_UP, 180f, down)
        assertEquals("a mode for each frame of ink", List(3) { 0x01000001 }, EPDCDevice.modes.toList())

        // A cancelled stroke clears the layer at once: one frame of ink, then the clear.
        touch(MotionEvent.ACTION_DOWN, 100f, down)
        touch(MotionEvent.ACTION_CANCEL, 100f, down)
        assertEquals("clearing keeps the device's own mode", 4, EPDCDevice.modes.size)
    }

    @Test
    fun clearingErasesTheStrokeAndNothingElse() = withLayer { layer ->
        val bitmap = layer.javaClass.getDeclaredField("bitmap")
            .apply { isAccessible = true }
            .get(layer) as Bitmap
        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, 100f, down)
        touch(MotionEvent.ACTION_MOVE, 140f, down)
        assertEquals("the stroke is on the layer", Color.BLACK, bitmap.getPixel(120, 200))

        // Never inked, so a clear that keeps to the stroke leaves it alone.
        bitmap.setPixel(0, 0, Color.BLACK)
        touch(MotionEvent.ACTION_CANCEL, 140f, down)
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        assertEquals("the pixels left after the clear", listOf(0), pixels.indices.filter { pixels[it] != 0 })
    }
}
