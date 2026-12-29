package com.readest.native_bridge

import android.graphics.Bitmap
import android.view.View

/**
 * The surface [NativePaperTurn] draws a turn on: the EGL [NativePaperView] on any
 * API level and for two-column spreads, or the API 33+ [NativePaperRuntimeView]
 * for single-column Curl, Page Flip and Slide.
 */
internal interface PaperSurface {
    /** The view the popup window hosts. */
    val host: View
    var onFailure: ((Exception) -> Unit)?
    val supportsFlip: Boolean
    /** Draws in the popup's own HWUI frames on the UI thread, not on a GL worker. */
    val usesRuntimeShader: Boolean get() = false
    /** A pose drawn before the last one has yet to reach the screen. */
    val behind: Boolean get() = false

    fun upload(key: String, bitmap: Bitmap, valid: () -> Boolean, done: (Boolean, List<String>, Exception?) -> Unit)
    /** Show the turn from one resident page to another, as a [slide] or else on paper. */
    fun scene(from: String, to: String, forwards: Boolean, mirrored: Boolean,
              p: Float, y: Float, spreadColumns: Int, slide: Boolean = false, done: (Exception?) -> Unit)
    fun setFlip(frame: FloatArray?)
    fun draw(p: Float, y: Float)
    fun drawPresented(p: Float, y: Float, done: (Exception?) -> Unit)
    fun discardPresentation()
    fun clear(preserveScene: Boolean)
    fun drop(key: String, valid: () -> Boolean, done: () -> Unit)
    fun dispose()
}
