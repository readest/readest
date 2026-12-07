package com.readest.native_bridge

import android.app.Activity
import android.graphics.Rect
import android.view.View
import android.view.ViewTreeObserver
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/** Keep the edge-to-edge reader clear of the navigation buttons or gesture area. */
internal class ReaderNavigationBar(private val activity: Activity) {
    private var host: View? = null
    private var originalPadding: Rect? = null
    private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener(::applyInsets)

    fun update(visible: Boolean, darkMode: Boolean) {
        val window = activity.window
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        val navigationBars = WindowInsetsCompat.Type.navigationBars()

        if (visible) {
            val content = activity.findViewById<View>(android.R.id.content)
            if (content != null && host !== content) {
                restorePadding()
                host = content
                originalPadding = Rect(content.paddingLeft, content.paddingTop, content.paddingRight, content.paddingBottom)
                content.viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
            }
            // Read stable insets before showing the bar to avoid a frame of overlap.
            applyInsets()
            controller.isAppearanceLightNavigationBars = !darkMode
            controller.show(navigationBars)
        } else {
            controller.hide(navigationBars)
            restorePadding()
        }
    }

    private fun applyInsets() {
        val content = host ?: return
        val original = originalPadding ?: return
        val insets = ViewCompat.getRootWindowInsets(content)
            ?.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.navigationBars()) ?: return
        val left = original.left + insets.left
        val top = original.top + insets.top
        val right = original.right + insets.right
        val bottom = original.bottom + insets.bottom
        if (left != content.paddingLeft || top != content.paddingTop ||
            right != content.paddingRight || bottom != content.paddingBottom) {
            content.setPadding(left, top, right, bottom)
        }
    }

    private fun restorePadding() {
        val content = host ?: return
        if (content.viewTreeObserver.isAlive) {
            content.viewTreeObserver.removeOnGlobalLayoutListener(layoutListener)
        }
        originalPadding?.let { content.setPadding(it.left, it.top, it.right, it.bottom) }
        host = null
        originalPadding = null
    }
}
