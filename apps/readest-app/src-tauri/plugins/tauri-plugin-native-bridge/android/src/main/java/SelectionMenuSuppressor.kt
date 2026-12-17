package com.readest.native_bridge

import android.util.Log
import android.view.ActionMode
import android.view.Menu
import android.view.MenuInflater
import android.view.View
import android.widget.PopupMenu

/**
 * Suppresses the system floating text-selection toolbar (Copy / Share /
 * Select all / Web search) so it can never cover Readest's own annotation
 * toolbar (#5427), mirroring the iOS ContextMenuSuppressor (#4218).
 *
 * Chromium presents and re-presents that toolbar through paths that never
 * fire a cancelable `contextmenu` DOM event — handle-drag adjustments
 * (MenuSourceType.ADJUST_SELECTION), restoreSelectionPopupsIfNecessary on
 * window focus regain, and TextClassifier callbacks in its
 * SelectionPopupControllerImpl — so the JS-level preventDefault in
 * useTextSelector cannot reliably block it (first reported on Pixel /
 * Android 17 / WebView 150). The
 * only stable seam left is `Activity.onWindowStartingActionMode`: while the
 * JS side keeps [suppressed] set, hand the framework a [NoOpActionMode] so no
 * FloatingToolbar UI is ever built.
 *
 * Returning null instead would NOT work: Chromium's SelectionPopupController
 * treats a failed ActionMode start as "selection UI unavailable" and clears
 * the selection, which would break selection entirely. The mode must exist —
 * it just draws nothing. Selection and drag handles stay fully functional.
 *
 * The JS side (useTextSelector) keeps the flag set exactly while reader text
 * is selected, so with no reader selection the system Cut/Copy/Paste menus in
 * app text fields keep working.
 */
object SelectionMenuSuppressor {
    @JvmStatic
    @Volatile
    var suppressed = false

    /**
     * Told when a drag of the WebView's selection handles starts (true) and
     * ends (false). The handles are windows of their own, so the activity's
     * dispatchTouchEvent never sees that drag (#8220). A scroll, which hides
     * the menu too, is reported the same way; the page sees its touch.
     */
    @JvmStatic
    var onHandleDrag: ((Boolean) -> Unit)? = null

    private val handleDragCue = SelectionHandleDragCue { onHandleDrag?.invoke(it) }

    /**
     * Returns a UI-less ActionMode when suppression applies, or null to let
     * the framework present the mode normally.
     */
    @JvmStatic
    fun onWindowStartingActionMode(
        decorView: View?,
        callback: ActionMode.Callback?,
        type: Int,
    ): ActionMode? {
        if (!suppressed || type != ActionMode.TYPE_FLOATING) return null
        if (decorView == null || callback == null) return null
        Log.d("SelectionMenuSuppressor", "Suppressing floating selection ActionMode")
        return NoOpActionMode(decorView, callback)
    }

    /**
     * An ActionMode that renders nothing. It must still honor the ActionMode
     * contract: `finish()` notifies the callback (DecorView's wrapper), which
     * lets Chromium run `onDestroyActionMode` — deciding there whether to keep
     * or clear the selection — and lets DecorView drop its floating-mode
     * reference and fire `onActionModeFinished`.
     */
    private class NoOpActionMode(
        private val view: View,
        private val callback: ActionMode.Callback,
    ) : ActionMode() {
        // A real (never displayed) Menu so callers that inspect it don't
        // crash; PopupMenu is the only public factory for a Menu instance.
        private val noOpMenu: Menu = PopupMenu(view.context, view).menu
        private var finished = false

        init {
            type = ActionMode.TYPE_FLOATING
        }

        override fun setTitle(title: CharSequence?) {}

        override fun setTitle(resId: Int) {}

        override fun setSubtitle(subtitle: CharSequence?) {}

        override fun setSubtitle(resId: Int) {}

        override fun setCustomView(view: View?) {}

        // The menu is never shown, so skip the onPrepareActionMode round-trip
        // a real mode would make.
        override fun invalidate() {}

        override fun hide(duration: Long) = handleDragCue.onHide(duration)

        override fun finish() {
            if (finished) return
            finished = true
            handleDragCue.onFinish()
            callback.onDestroyActionMode(this)
        }

        override fun getMenu(): Menu = noOpMenu

        override fun getTitle(): CharSequence? = null

        override fun getSubtitle(): CharSequence? = null

        override fun getCustomView(): View? = null

        override fun getMenuInflater(): MenuInflater = MenuInflater(view.context)
    }
}

/**
 * Reads a selection-handle drag from what Chromium does to its floating menu
 * (SelectionPopupControllerImpl): it hides the menu when a handle drag starts,
 * renewing the hide with the platform default (2 s) for as long as it lasts,
 * and on release finishes the mode and starts a new one. A short hide (its
 * 300 ms show delay) brings a menu hidden for a scroll back. Only changes of
 * state are reported.
 */
internal class SelectionHandleDragCue(private val notify: (Boolean) -> Unit) {
    private var dragging = false

    fun onHide(duration: Long) = update(duration > CHROMIUM_SHOW_DELAY_MS)

    fun onFinish() = update(false)

    private fun update(value: Boolean) {
        if (dragging == value) return
        dragging = value
        notify(value)
    }

    private companion object {
        const val CHROMIUM_SHOW_DELAY_MS = 300L
    }
}
