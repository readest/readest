package com.readest.native_bridge

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.util.Log
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs

@RunWith(AndroidJUnit4::class)
class NativePaperRuntimeViewTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    @Before fun needsRuntimeShader() = assumeTrue(Build.VERSION.SDK_INT >= 33)

    // NativePaperView reports a failed upload to the bridge, which ends the turn.
    // The RuntimeShader surface reads the page on its upload thread, where an
    // uncaught exception would end the app instead.
    @Test fun aCaptureTooSmallToReadFailsTheUploadNotTheApp() {
        val accepted = AtomicBoolean(true)
        val error = AtomicReference<Exception?>()
        val reported = CountDownLatch(1)
        lateinit var view: NativePaperRuntimeView
        instrumentation.runOnMainSync {
            view = NativePaperRuntimeView(instrumentation.targetContext)
            view.upload("0:0", Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888), { true }) { ok, _, e ->
                accepted.set(ok); error.set(e); reported.countDown()
            }
        }
        try {
            assertTrue("upload reported back", reported.await(5, TimeUnit.SECONDS))
            assertFalse("page not accepted", accepted.get())
            assertNotNull("failure reported to the bridge", error.get())
        } finally {
            instrumentation.runOnMainSync { view.dispose() }
        }
    }

    // Like NativePaperView, a capture that is already stale is refused before it is
    // read, so even an unreadable one reports no error and doesn't end the turn.
    @Test fun aStaleCaptureIsRefusedBeforeItIsRead() {
        val accepted = AtomicBoolean(true)
        val error = AtomicReference<Exception?>()
        val reported = CountDownLatch(1)
        lateinit var view: NativePaperRuntimeView
        instrumentation.runOnMainSync {
            view = NativePaperRuntimeView(instrumentation.targetContext)
            view.upload("0:0", Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888), { false }) { ok, _, e ->
                accepted.set(ok); error.set(e); reported.countDown()
            }
        }
        try {
            assertTrue("upload reported back", reported.await(5, TimeUnit.SECONDS))
            assertFalse("page not accepted", accepted.get())
            assertNull("a stale capture is not an error", error.get())
        } finally {
            instrumentation.runOnMainSync { view.dispose() }
        }
    }

    // Renders the same curl poses with the GL mesh and with the production CURL_SHADER:
    // geometry, back tint and fold shade must match pixel for pixel, short of filtering.
    @Test fun runtimeCurlDrawsWhatTheGlCurlDraws() {
        val w = 360; val h = 640
        fun page(next: Boolean) = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply {
            setPixels(IntArray(w * h) { i ->
                val x = i % w; val y = i / w
                if (next) Color.rgb(40, if ((y / 16) % 2 == 0) 220 else 60, if ((x / 16) % 2 == 0) 60 else 220)
                else Color.rgb(if ((x / 16) % 2 == 0) 235 else 30, y * 255 / h, if ((y / 24) % 2 == 0) 200 else 90)
            }, 0, w, 0, 0, w, h)
        }
        val flat = IntArray(w * h).also { page(false).getPixels(it, 0, w, 0, 0, w, h) }
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            ClipUrlTestActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        lateinit var surfaces: List<PaperSurface>
        instrumentation.runOnMainSync {
            surfaces = listOf(NativePaperView(activity), NativePaperRuntimeView(activity))
            activity.setContentView(FrameLayout(activity).apply {
                surfaces.forEach { addView(it.host, FrameLayout.LayoutParams(w, h)) }
            })
        }
        fun await(step: (done: (Exception?) -> Unit) -> Unit) {
            val latch = CountDownLatch(1); val error = AtomicReference<Exception?>()
            instrumentation.runOnMainSync { step { error.set(it); latch.countDown() } }
            assertTrue(latch.await(6, TimeUnit.SECONDS)); assertNull(error.get())
        }
        try {
            for (surface in surfaces) for (key in listOf("current", "next")) await { done ->
                surface.upload(key, page(key == "next"), { true }) { ok, _, e -> done(e ?: if (ok) null else Exception("$key rejected")) }
            }
            for (mirrored in listOf(false, true)) for (p in listOf(0.2f, 0.45f, 0.7f)) for (y in listOf(0.2f, 0.8f)) {
                for (surface in surfaces) await { done ->
                    surface.scene("current", "next", true, mirrored, p, y, 1) { e ->
                        if (e != null) done(e) else surface.drawPresented(p, y, done)
                    }
                }
                val frames = ArrayList<IntArray>()
                instrumentation.runOnMainSync {
                    for (surface in surfaces) {
                        val image = paperFrame(surface)!!
                        assertEquals(w, image.width); assertEquals(h, image.height)
                        frames.add(IntArray(w * h).also { image.getPixels(it, 0, w, 0, 0, w, h) }); image.recycle()
                    }
                }
                val (gl, runtime) = frames
                var near = 0; var far = 0; var curled = 0
                for (i in gl.indices) {
                    val d = diff(gl[i], runtime[i])
                    if (d > 16) near++
                    if (d > 64) far++
                    if (diff(gl[i], flat[i]) > 16) curled++
                }
                val pose = "p=$p y=$y mirrored=$mirrored"
                Log.i("PaperParity", "$pose near=$near far=$far curled=$curled of ${w * h}")
                assertTrue("$pose shows a curl", curled > w * h / 50)
                assertTrue("$pose: $far pixels differ by more than 64/255", far < w * h / 1000)
                assertTrue("$pose: $near pixels differ by more than 16/255", near < w * h / 100)
            }
        } finally {
            instrumentation.runOnMainSync { surfaces.forEach { it.dispose() }; activity.finish() }
        }
    }

    private fun diff(a: Int, b: Int) = maxOf(abs(Color.red(a) - Color.red(b)),
        abs(Color.green(a) - Color.green(b)), abs(Color.blue(a) - Color.blue(b)))
}
