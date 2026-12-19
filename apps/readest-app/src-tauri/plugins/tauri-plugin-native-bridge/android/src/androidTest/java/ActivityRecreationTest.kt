package com.readest.native_bridge

import android.app.Activity
import android.content.Intent
import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.tauri.plugin.PluginManager
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

class RecreationTestActivity : Activity(), KeyDownInterceptor {
    var backKey: Boolean? = null

    override fun interceptVolumeKeys(enabled: Boolean) {}
    override fun interceptBackKey(enabled: Boolean) {
        backKey = enabled
    }
    override fun interceptPageTurnerKeys(enabled: Boolean) {}
    override fun setKeyLearnMode(enabled: Boolean) {}
}

@RunWith(AndroidJUnit4::class)
class ActivityRecreationTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun launch() = instrumentation.startActivitySync(
        Intent(instrumentation.targetContext, RecreationTestActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK),
    ) as RecreationTestActivity

    private fun interceptBackKey() {
        try {
            PluginManager.runCommand(1, "native-bridge", "intercept_keys", """{"backKey":true}""")
        } catch (_: UnsatisfiedLinkError) {
            // The command ran; its answer needs the app's native library.
        }
    }

    // #9019: after a font size change, Back left the app from inside a book.
    @Test
    fun theRecreatedActivityGetsTheBackKeyInterception() {
        val first = launch()
        val second = launch()
        instrumentation.runOnMainSync {
            PluginManager.load(null, "native-bridge", NativeBridgePlugin(first), "{}")
            PluginManager.onWebViewCreated(WebView(first))
            interceptBackKey()
            assertEquals(true, first.backKey)

            NativeBridgePlugin.getInstance()!!.onDestroy()
            NativeBridgePlugin.replaceDestroyed(second)
            PluginManager.onWebViewCreated(WebView(second))
            interceptBackKey()
            assertEquals(true, second.backKey)
        }
        instrumentation.runOnMainSync {
            first.finish()
            second.finish()
        }
    }
}
