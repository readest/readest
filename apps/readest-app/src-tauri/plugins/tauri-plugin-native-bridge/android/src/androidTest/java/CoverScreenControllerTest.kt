package com.readest.native_bridge

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.widget.ImageView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Needs an unfolded foldable that can show content on its outer screen; skipped elsewhere. */
@RunWith(AndroidJUnit4::class)
class CoverScreenControllerTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var activity: Activity
    private lateinit var controller: CoverScreenController
    private lateinit var cover: File

    @Before
    fun open() {
        activity = instrumentation.startActivitySync(
            Intent(instrumentation.targetContext, RecreationTestActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        instrumentation.runOnMainSync {
            controller = CoverScreenController(activity, scope) { _, _ -> }
        }
        assumeTrue("no outer screen to show content on", status() == "available")

        // A portrait, blue cover with a green left edge and a yellow right edge.
        cover = File(instrumentation.targetContext.cacheDir, "cover-screen-test.png")
        val bitmap = Bitmap.createBitmap(400, 600, Bitmap.Config.ARGB_8888)
        for (x in 0 until 400) for (y in 0 until 600) {
            bitmap.setPixel(x, y, if (x < 20) Color.GREEN else if (x >= 380) Color.YELLOW else Color.BLUE)
        }
        cover.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @After
    fun close() {
        instrumentation.runOnMainSync {
            controller.close()
            activity.finish()
        }
        scope.cancel()
    }

    private fun status() = runBlocking(Dispatchers.Main) { controller.status().second }

    private fun show(crop: Boolean) {
        instrumentation.runOnMainSync {
            controller.setBook(CoverScreenController.Book("Title", "Author", cover.path, 0, crop))
            controller.start()
        }
        Thread.sleep(2500)
        assertEquals("active", status())
    }

    @Test
    fun theCoverComesBackWhenTurnedOffAndOnAtOnce() {
        show(crop = false)
        instrumentation.runOnMainSync {
            controller.stop()
            controller.start()
        }
        Thread.sleep(2500)
        assertEquals("active", status())
    }

    @Test
    fun itIsStillAvailableRightAfterTheAppComesBack() {
        instrumentation.runOnMainSync {
            instrumentation.callActivityOnPause(activity)
            instrumentation.callActivityOnResume(activity)
        }
        assertEquals("available", status())
    }

    @Test
    fun aCroppedCoverStillSpansTheScreenAfterItRotates() {
        show(crop = true)
        val field = CoverScreenController::class.java.getDeclaredField("imageView")
        field.isAccessible = true
        val edges = IntArray(2)
        instrumentation.runOnMainSync {
            val shown = field.get(controller) as ImageView
            val rotated = ImageView(activity).apply {
                scaleType = shown.scaleType
                setImageDrawable(shown.drawable)
                measure(
                    View.MeasureSpec.makeMeasureSpec(2424, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY),
                )
                layout(0, 0, 2424, 1080)
            }
            val drawn = Bitmap.createBitmap(2424, 1080, Bitmap.Config.ARGB_8888)
            rotated.draw(Canvas(drawn))
            edges[0] = drawn.getPixel(20, 540)
            edges[1] = drawn.getPixel(2403, 540)
        }
        assertEquals("left edge of the cover", Color.GREEN, edges[0])
        assertEquals("right edge of the cover", Color.YELLOW, edges[1])
    }
}
