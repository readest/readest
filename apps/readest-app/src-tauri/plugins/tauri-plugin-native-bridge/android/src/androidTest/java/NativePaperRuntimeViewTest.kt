package com.readest.native_bridge

import android.graphics.Bitmap
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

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
}
