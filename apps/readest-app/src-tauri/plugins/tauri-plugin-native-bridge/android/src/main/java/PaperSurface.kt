package com.readest.native_bridge

import android.content.Context
import android.graphics.Bitmap
import android.view.View

/**
 * Use the API 33+ HWUI RuntimeShader surface for single-column Curl and Page Flip
 * turns instead of the EGL TextureView surface. Two-column spreads and API < 33
 * use the EGL surface on demand.
 */
internal const val PREFER_RUNTIME_SURFACE = true

/**
 * The surface [NativePaperTurn] draws a turn on. Two implementations exist: the
 * EGL/TextureView surface (any API level, also covers two-column spreads) and the
 * API 33+ HWUI RuntimeShader surface, which handles single-column Curl and Page Flip
 * with no second thread, no SurfaceTexture buffer queue, and no cross-thread
 * presentation handshake.
 */
internal interface PaperSurface {
    /** The view the popup window hosts. */
    val host: View

    /** Alpha of the popup layer: the cover state fades it to almost nothing. */
    var windowAlpha: Float

    var onFailure: ((Exception) -> Unit)?

    /** True while a frame queued for drawing has not started yet. */
    val isDrawQueued: Boolean

    /** Whether this surface can render Page Flip turns (ES3 on EGL, or AGSL flip shader on RuntimeShader). */
    val supportsFlip: Boolean

    /** True once this surface can draw turns at all (shader compiled). */
    val isUsable: Boolean

    /** Whether idle mode must keep a tiny non-zero alpha to prevent EGL teardown. */
    val needsLowAlphaKeepAlive: Boolean get() = true

    /** Whether scene() commits synchronously on the UI thread with resident textures. */
    val supportsSyncScene: Boolean get() = false

    /** Transfer cached sheet bitmaps away from this surface before replacing it. */
    fun takeBitmaps(): Map<String, Bitmap> = emptyMap()

    /** Invoke [done] on the main thread once this surface's rendering context is initialized. */
    fun whenReady(done: () -> Unit) = done()

    fun setFlip(frame: FloatArray?)

    fun upload(
        key: String,
        bitmap: Bitmap,
        valid: () -> Boolean,
        recycleBitmap: Boolean = true,
        done: (Boolean, List<String>, Exception?) -> Unit
    )

    fun scene(
        from: String,
        to: String,
        forwards: Boolean,
        mirrored: Boolean,
        progress: Float,
        grabY: Float,
        columns: Int,
        done: (Exception?) -> Unit
    )

    /** Draw the newest pose, coalescing updates that do not need an acknowledgement. */
    fun draw(progress: Float, grabY: Float)

    /** Commit a pose and acknowledge it once the frame is presented. */
    fun drawPresented(progress: Float, grabY: Float, done: (Exception?) -> Unit)

    fun discardPresentation()

    fun clear(preserveScene: Boolean)

    fun drop(key: String, valid: () -> Boolean, done: () -> Unit)

    fun dispose()

    /** Start a fresh frame-timing sample for one turn. */
    fun resetFrameStats() = Unit

    /** Log this turn's frame timing; no-op unless the device enables the log tag. */
    fun logFrameStats(label: String, skipped: Int) = Unit
}

/**
 * Sheets kept resident per page identity: source, destination, and adjacent neighbor,
 * matching upstream Readest's 3-page GPU cache footprint.
 */
internal fun paperPageCacheSize(@Suppress("UNUSED_PARAMETER") context: Context): Int = 3

/**
 * Per-turn frame timing so a device run can state p50/p95 and the dropped-frame
 * count instead of "it felt smooth". Collection is off unless the device enables
 * `log.tag.ReadestPaperPerf`.
 */
internal class FrameStats(private val tag: String = "ReadestPaperPerf") {
    private val enabled = android.util.Log.isLoggable(tag, android.util.Log.INFO)
    private val gapsTenths = IntArray(240)
    private var count = 0
    private var last = 0L

    /** Panel refresh period, used for the dropped-frame test. */
    @Volatile var refreshNs = 16_666_667L

    fun reset() {
        last = 0L
        count = 0
    }

    /** Note the gap since the previous submitted frame, in tenths of a millisecond. */
    fun record(nowNs: Long) {
        if (!enabled) return
        val previous = last
        last = nowNs
        if (previous == 0L) return
        if (count < gapsTenths.size) {
            val gap = (nowNs - previous) / 100_000L
            gapsTenths[count++] = if (gap > Int.MAX_VALUE) Int.MAX_VALUE else gap.toInt()
        }
    }

    fun log(label: String, skipped: Int) {
        if (!enabled || count == 0) return
        val sorted = gapsTenths.copyOf(count)
        sorted.sort()
        val p50 = sorted[sorted.size / 2] / 10f
        val p95 = sorted[(sorted.size * 95) / 100] / 10f
        val worst = sorted.last() / 10f
        val budget = refreshNs / 100_000L
        val jank = sorted.count { it.toLong() * 2 > budget * 3 }
        android.util.Log.i(tag,
            "$label frames=$count p50=${p50}ms p95=${p95}ms max=${worst}ms " +
                "jank=$jank skipped=$skipped refresh=${10_000f / budget}Hz")
    }
}

