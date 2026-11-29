package com.readest.native_bridge

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import android.view.View
import androidx.annotation.RequiresApi
import java.nio.ShortBuffer

/**
 * Hardware-accelerated API 33+ single-pass paper turn view driven directly by HWUI
 * RenderThread via AGSL RuntimeShader (covering both Curl and single-column Page Flip).
 * Avoids TextureView, SurfaceTexture triple-buffering, and cross-thread EGL stalls.
 */
@RequiresApi(33)
internal class NativePaperRuntimeView(context: Context) : View(context), PaperSurface {
    override val host: View get() = this
    override var windowAlpha: Float
        get() = alpha
        set(value) { alpha = value }
    override val isDrawQueued: Boolean get() = false
    override val supportsFlip: Boolean get() = flipShader != null
    override val needsLowAlphaKeepAlive: Boolean get() = false
    override val supportsSyncScene: Boolean get() = true
    override var onFailure: ((Exception) -> Unit)? = null
    override val isUsable: Boolean get() = runtimeShader != null
    override fun setFlip(frame: FloatArray?) {
        if (frame == null) {
            flipMode = false
            flipLutDirty = false
            return
        }
        frame.copyInto(flipFrame, 0, 0, minOf(frame.size, flipFrame.size))
        flipMode = true
        flipLutDirty = true
    }
    private class PageEntry(
        val bitmap: Bitmap,
        val shader: BitmapShader,
        val paperColor: Int
    ) {
        var scaledW = bitmap.width
        var scaledH = bitmap.height
        private val matrix = Matrix()

        fun ensureScale(w: Int, h: Int) {
            if (scaledW == w && scaledH == h) return
            scaledW = w
            scaledH = h
            if (w == bitmap.width && h == bitmap.height) {
                matrix.reset()
            } else {
                matrix.setScale(
                    w.toFloat() / bitmap.width.coerceAtLeast(1),
                    h.toFloat() / bitmap.height.coerceAtLeast(1)
                )
            }
            shader.setLocalMatrix(matrix)
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var uploadThread: HandlerThread? = null
    private var uploadHandler: Handler? = null
    @Volatile private var disposed = false
    private val pages = LinkedHashMap<String, PageEntry>()
    private val runtimeShader: RuntimeShader? = runCatching { RuntimeShader(CURL_AGSL_SHADER) }
        .onFailure { Log.w("ReadestPaper", "Curl RuntimeShader unavailable: ${it.message}") }
        .getOrNull()
    private val flipShader: RuntimeShader? = runCatching { RuntimeShader(FLIP_AGSL_SHADER) }
        .onFailure { Log.w("ReadestPaper", "Flip RuntimeShader unavailable: ${it.message}") }
        .getOrNull()
    private val stats = FrameStats()
    private val maxCachedPages = paperPageCacheSize(context)
    private val shaderPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG).apply {
        shader = runtimeShader
    }
    private val flipShaderPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG).apply {
        shader = flipShader
    }
    private val flatPaint = Paint(Paint.DITHER_FLAG).apply {
        isFilterBitmap = false
        isAntiAlias = false
    }
    private val dstRect = Rect()
    private val dstRectF = RectF()

    private var flipMode = false
    private val flipFrame = FloatArray(PageFlipModel.FRAME_SIZE)
    private var flipLutDirty = false
    private val flipLutShorts = ShortArray(PageFlipLut.LUT_WIDTH * 4)
    private val flipLutBuffer = ShortBuffer.wrap(flipLutShorts)
    private var flipLutBitmap: Bitmap? = null
    private var flipLutShader: BitmapShader? = null

    private var currentKey: String? = null
    private var destinationKey: String? = null
    private var forward = true
    private var rtl = false
    private var progress = 0f
    private var grabY = 0.5f
    private var presentationToken = 0L
    private val displayRefreshHz: Float

    init {
        if (Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
        val display = (context.getSystemService(Context.DISPLAY_SERVICE) as? android.hardware.display.DisplayManager)
            ?.getDisplay(android.view.Display.DEFAULT_DISPLAY)
        val hz = display?.mode?.refreshRate ?: 0f
        displayRefreshHz = hz
        if (hz > 1f) stats.refreshNs = (1_000_000_000.0 / hz).toLong()
        warmUp()
    }

    /**
     * Recycle an evicted or replaced bitmap once HWUI RenderThread has finished
     * any in-flight frame that may still reference its [BitmapShader].
     */
    private fun recycleDeferred(entry: PageEntry?) {
        val bmp = entry?.bitmap ?: return
        if (bmp.isRecycled) return
        main.postDelayed({ if (!bmp.isRecycled) bmp.recycle() }, 50L)
    }

    private fun drawFlat(canvas: Canvas, entry: PageEntry) {
        val bmp = entry.bitmap
        if (bmp.isRecycled) return
        if (!canvas.isHardwareAccelerated && bmp.config == Bitmap.Config.HARDWARE) return
        canvas.drawBitmap(bmp, null, dstRect, flatPaint)
    }

    override fun takeBitmaps(): Map<String, Bitmap> {
        val snapshot = LinkedHashMap<String, Bitmap>()
        for ((k, entry) in pages) {
            val bmp = entry.bitmap
            if (bmp.isRecycled) continue
            if (bmp.config == Bitmap.Config.HARDWARE) {
                val sw = runCatching { bmp.copy(Bitmap.Config.ARGB_8888, false) }.getOrNull()
                if (sw != null) snapshot[k] = sw
                recycleDeferred(entry)
            } else {
                snapshot[k] = bmp
            }
        }
        pages.clear()
        currentKey = null
        destinationKey = null
        return snapshot
    }

    /**
     * Promote a captured software bitmap to a GPU-only [Bitmap.Config.HARDWARE]
     * texture on a background worker (keeping the UI thread free and freeing the
     * CPU Native Heap copy immediately), bounded by [maxCachedPages] with
     * deferred safe recycling of evicted pages.
     */
    override fun upload(
        key: String,
        bitmap: Bitmap,
        valid: () -> Boolean,
        recycleBitmap: Boolean,
        done: (Boolean, List<String>, Exception?) -> Unit
    ) {
        if (disposed || !valid()) {
            if (recycleBitmap && !bitmap.isRecycled) bitmap.recycle()
            done(false, pages.keys.toList(), null)
            return
        }
        val handler = uploadHandler ?: HandlerThread(
            "ReadestPaperUpload",
            android.os.Process.THREAD_PRIORITY_DISPLAY
        ).let { thread ->
            thread.start()
            uploadThread = thread
            Handler(thread.looper).also { uploadHandler = it }
        }
        handler.post bg@{
            if (disposed || !valid() || bitmap.isRecycled) {
                if (recycleBitmap && !bitmap.isRecycled) bitmap.recycle()
                main.post { done(false, pages.keys.toList(), null) }
                return@bg
            }
            val paperColor = try {
                if (bitmap.config != Bitmap.Config.HARDWARE) samplePaperColor(bitmap) else Color.WHITE
            } catch (_: Exception) {
                Color.WHITE
            }
            val storedBitmap = try {
                if (bitmap.config != Bitmap.Config.HARDWARE) {
                    bitmap.copy(Bitmap.Config.HARDWARE, false) ?: bitmap
                } else {
                    bitmap
                }
            } catch (_: Throwable) {
                bitmap
            }
            if (storedBitmap !== bitmap && recycleBitmap && !bitmap.isRecycled) {
                bitmap.recycle()
            }
            main.post commit@{
                if (disposed || !valid() || storedBitmap.isRecycled) {
                    if ((storedBitmap !== bitmap || recycleBitmap) && !storedBitmap.isRecycled) {
                        storedBitmap.recycle()
                    }
                    done(false, pages.keys.toList(), null)
                    return@commit
                }
                try {
                    storedBitmap.prepareToDraw()
                    val shader = BitmapShader(storedBitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                        filterMode = BitmapShader.FILTER_MODE_LINEAR
                    }
                    // Touch LRU order by removing before re-inserting.
                    val replaced = pages.remove(key)
                    if (replaced != null && replaced.bitmap !== storedBitmap) recycleDeferred(replaced)
                    pages[key] = PageEntry(storedBitmap, shader, paperColor)
                    while (pages.size > maxCachedPages) {
                        val oldest = pages.keys.firstOrNull { it != currentKey && it != destinationKey } ?: break
                        recycleDeferred(pages.remove(oldest))
                    }
                    done(true, pages.keys.toList(), null)
                } catch (error: Exception) {
                    if ((storedBitmap !== bitmap || recycleBitmap) && !storedBitmap.isRecycled) {
                        storedBitmap.recycle()
                    }
                    done(false, pages.keys.toList(), error)
                }
            }
        }
    }

    override fun scene(
        from: String,
        to: String,
        forwards: Boolean,
        mirrored: Boolean,
        progress: Float,
        grabY: Float,
        columns: Int,
        done: (Exception?) -> Unit
    ) {
        if (!pages.containsKey(from) || !pages.containsKey(to)) {
            done(IllegalStateException("Native page textures are not ready"))
            return
        }
        currentKey = from
        destinationKey = to
        forward = forwards
        rtl = mirrored
        this.progress = progress.coerceIn(0f, 1f)
        this.grabY = grabY
        invalidate()
        done(null)
    }

    override fun draw(progress: Float, grabY: Float) {
        this.progress = progress.coerceIn(0f, 1f)
        this.grabY = grabY
        invalidate()
    }

    /** Commit the terminal pose to RenderThread and invoke [done] once the frame commits. */
    override fun drawPresented(
        progress: Float,
        grabY: Float,
        done: (Exception?) -> Unit
    ) {
        val token = ++presentationToken
        this.progress = progress.coerceIn(0f, 1f)
        this.grabY = grabY
        if (isAttachedToWindow && isHardwareAccelerated) {
            viewTreeObserver.registerFrameCommitCallback {
                main.post {
                    if (presentationToken == token) done(null)
                }
            }
            invalidate()
        } else {
            invalidate()
            postOnAnimation {
                if (presentationToken == token) done(null)
            }
        }
    }

    override fun discardPresentation() {
        presentationToken++
    }

    override fun clear(preserveScene: Boolean) {
        if (!preserveScene) {
            val evicted = pages.values.toList()
            pages.clear()
            currentKey = null
            destinationKey = null
            invalidate()
            evicted.forEach { recycleDeferred(it) }
            return
        }
        val toRemove = pages.keys.filter { it != currentKey && it != destinationKey }
        toRemove.forEach { recycleDeferred(pages.remove(it)) }
    }

    override fun drop(key: String, valid: () -> Boolean, done: () -> Unit) {
        if (valid()) recycleDeferred(pages.remove(key))
        done()
    }

    override fun dispose() {
        disposed = true
        discardPresentation()
        uploadThread?.quitSafely()
        uploadThread = null
        uploadHandler = null
        val evicted = pages.values.toList()
        pages.clear()
        currentKey = null
        destinationKey = null
        evicted.forEach { recycleDeferred(it) }
        flipMode = false
        flipLutDirty = false
        flipLutShader = null
        flipLutBitmap?.let { if (!it.isRecycled) it.recycle() }
        flipLutBitmap = null
    }

    override fun onDraw(canvas: Canvas) {
        val w = width
        val h = height
        if (w <= 0 || h <= 0) return
        val baseKey = if (forward) destinationKey else currentKey
        val sheetKey = if (forward) currentKey else destinationKey
        val baseEntry = baseKey?.let { pages[it] }
        val sheetEntry = sheetKey?.let { pages[it] }
        if (sheetEntry == null && baseEntry == null) return

        dstRect.set(0, 0, w, h)

        if (flipMode && flipShader != null) {
            if (sheetEntry == null || baseEntry == null ||
                sheetEntry.bitmap.isRecycled || baseEntry.bitmap.isRecycled ||
                !canvas.isHardwareAccelerated
            ) {
                val target = baseEntry ?: sheetEntry ?: return
                drawFlat(canvas, target)
                return
            }

            sheetEntry.ensureScale(w, h)
            baseEntry.ensureScale(w, h)

            var lutBmp = flipLutBitmap
            if (lutBmp == null || lutBmp.isRecycled) {
                lutBmp = Bitmap.createBitmap(
                    PageFlipLut.LUT_WIDTH,
                    1,
                    Bitmap.Config.RGBA_F16,
                    false,
                    ColorSpace.get(ColorSpace.Named.LINEAR_EXTENDED_SRGB)
                )
                flipLutBitmap = lutBmp
                flipLutDirty = true
            }
            if (flipLutDirty || flipLutShader == null) {
                PageFlipLut.fill(flipFrame, flipLutShorts, PageFlipLut.LUT_WIDTH)
                flipLutBuffer.rewind()
                lutBmp.copyPixelsFromBuffer(flipLutBuffer)
                flipLutShader = BitmapShader(lutBmp, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                    filterMode = BitmapShader.FILTER_MODE_NEAREST
                }
                flipLutDirty = false
            }

            flipShader.setInputShader("uFront", sheetEntry.shader)
            flipShader.setInputShader("uBack", baseEntry.shader)
            flipShader.setInputBuffer("uLut", flipLutShader!!)
            flipShader.setFloatUniform("uSize", w.toFloat(), h.toFloat())
            flipShader.setFloatUniform("uMirror", if (rtl) 1f else 0f)
            flipShader.setFloatUniform("uLutWidth", PageFlipLut.LUT_WIDTH.toFloat())
            flipShader.setColorUniform("uPaper", sheetEntry.paperColor or (0xFF shl 24))

            dstRectF.set(0f, 0f, w.toFloat(), h.toFloat())
            canvas.drawRect(dstRectF, flipShaderPaint)
            stats.record(System.nanoTime())
            return
        }

        val pose = (if (forward) progress else 1f - progress).coerceIn(0f, 1f)

        if (pose >= 0.9995f || sheetEntry == null) {
            val target = baseEntry ?: sheetEntry ?: return
            drawFlat(canvas, target)
            return
        }
        if (pose <= 0.0005f || baseEntry == null) {
            drawFlat(canvas, sheetEntry)
            return
        }
        if (sheetEntry.bitmap.isRecycled || baseEntry.bitmap.isRecycled) return

        if (!canvas.isHardwareAccelerated) {
            drawFlat(canvas, sheetEntry)
            return
        }

        sheetEntry.ensureScale(w, h)
        baseEntry.ensureScale(w, h)

        val shader = runtimeShader ?: run { drawFlat(canvas, sheetEntry); return }
        // Match NativePaperMesh single-column cylindrical curl parameters 1:1.
        val curl = CylindricalCurlMath.params(w.toFloat(), pose, grabY)

        shader.setInputShader("uFront", sheetEntry.shader)
        shader.setInputShader("uBack", baseEntry.shader)
        shader.setFloatUniform("uSize", w.toFloat(), h.toFloat())
        shader.setFloatUniform("uMirror", if (rtl) 1f else 0f)
        shader.setFloatUniform("uFold", curl.fold)
        shader.setFloatUniform("uNormal", curl.nx, curl.ny)
        shader.setFloatUniform("uRadius", curl.radius)
        shader.setFloatUniform("uArcLen", curl.arcLen)

        dstRectF.set(0f, 0f, w.toFloat(), h.toFloat())
        canvas.drawRect(dstRectF, shaderPaint)
        stats.record(System.nanoTime())
    }

    override fun resetFrameStats() = stats.reset()

    override fun logFrameStats(label: String, skipped: Int) = stats.log(label, skipped)

    private fun samplePaperColor(bitmap: Bitmap): Int {
        val w = bitmap.width
        val h = bitmap.height
        val x0 = 2.coerceAtMost(w - 1)
        val y0 = 2.coerceAtMost(h - 1)
        val x1 = (w - 3).coerceAtLeast(0)
        val y1 = (h - 3).coerceAtLeast(0)
        val c0 = bitmap.getPixel(x0, y0) or (0xFF shl 24)
        val c1 = bitmap.getPixel(x1, y0) or (0xFF shl 24)
        val c2 = bitmap.getPixel(x0, y1) or (0xFF shl 24)
        val c3 = bitmap.getPixel(x1, y1) or (0xFF shl 24)
        return when {
            c0 == c1 || c0 == c2 || c0 == c3 -> c0
            c1 == c2 || c1 == c3 -> c1
            c2 == c3 -> c2
            else -> c0
        }
    }

    companion object {

        @Volatile private var warmed = false

        /**
         * Pre-compile the AGSL shaders offscreen on a 1x1 HardwareRenderer so the
         * first page turn does not stall waiting for Skia/driver shader compilation.
         */
        fun warmUp() {
            if (warmed) return
            warmed = true
            val worker = HandlerThread("ReadestCurlWarmUp").apply { start() }
            Handler(worker.looper).post {
                var reader: ImageReader? = null
                var renderer: android.graphics.HardwareRenderer? = null
                var bmp: Bitmap? = null
                var lutBmp: Bitmap? = null
                try {
                    reader = ImageReader.newInstance(
                        1, 1, android.graphics.PixelFormat.RGBA_8888, 2,
                        HardwareBuffer.USAGE_GPU_COLOR_OUTPUT or HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE
                    )
                    reader.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, null)
                    bmp = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply {
                        eraseColor(Color.WHITE)
                    }
                    val bs = BitmapShader(bmp, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
                    val curlShader = RuntimeShader(CURL_AGSL_SHADER).apply {
                        setInputShader("uFront", bs)
                        setInputShader("uBack", bs)
                        setFloatUniform("uSize", 1f, 1f)
                        setFloatUniform("uMirror", 0f)
                        setFloatUniform("uFold", 0.5f)
                        setFloatUniform("uNormal", 1f, 0f)
                        setFloatUniform("uRadius", 0.22f)
                        setFloatUniform("uArcLen", 0.7f)
                    }
                    lutBmp = Bitmap.createBitmap(
                        1, 1, Bitmap.Config.RGBA_F16, false,
                        ColorSpace.get(ColorSpace.Named.LINEAR_EXTENDED_SRGB)
                    ).apply {
                        copyPixelsFromBuffer(ShortBuffer.wrap(shortArrayOf(0, 0x3C00.toShort(), 0, 0x3C00.toShort())))
                    }
                    val lutBs = BitmapShader(lutBmp, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                        filterMode = BitmapShader.FILTER_MODE_NEAREST
                    }
                    val flipWarmShader = RuntimeShader(FLIP_AGSL_SHADER).apply {
                        setInputShader("uFront", bs)
                        setInputShader("uBack", bs)
                        setInputBuffer("uLut", lutBs)
                        setFloatUniform("uSize", 1f, 1f)
                        setFloatUniform("uMirror", 0f)
                        setFloatUniform("uLutWidth", 1f)
                        setColorUniform("uPaper", Color.WHITE)
                    }
                    val curlPaint = Paint(Paint.FILTER_BITMAP_FLAG).apply { this.shader = curlShader }
                    val flipPaint = Paint(Paint.FILTER_BITMAP_FLAG).apply { this.shader = flipWarmShader }
                    val root = RenderNode("ReadestCurlWarmUp").apply {
                        setPosition(0, 0, 1, 1)
                        val c = beginRecording(1, 1)
                        c.drawRect(0f, 0f, 1f, 1f, curlPaint)
                        c.drawRect(0f, 0f, 1f, 1f, flipPaint)
                        endRecording()
                    }
                    renderer = android.graphics.HardwareRenderer().apply {
                        setSurface(reader.surface)
                        setContentRoot(root)
                    }
                    renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw()
                } catch (error: Throwable) {
                    Log.w("ReadestPaper", "RuntimeShader warm-up skipped: ${error.message}")
                } finally {
                    renderer?.destroy()
                    reader?.close()
                    bmp?.recycle()
                    lutBmp?.recycle()
                    worker.quitSafely()
                }
            }
        }

        /**
         * Analytical single-pass inverse of [NativePaperMesh] + [NativePaperView]'s
         * GLSL shader: exact quadratic ray-cylinder intersection under upstream's
         * perspective projection `depth = 2*z / (7*W)` with identical fold shading,
         * back-face tint, and lifted-edge border.
         */
        private const val CURL_AGSL_SHADER = """
            uniform shader uFront;
            uniform shader uBack;
            uniform float2 uSize;
            uniform float uMirror;
            uniform float uFold;
            uniform float2 uNormal;
            uniform float uRadius;
            uniform float uArcLen;

            float pageSdf(float2 q) {
                return min(min(q.x, uSize.x - q.x), min(q.y, uSize.y - q.y));
            }

            half3 sampleSheet(float2 q) {
                float2 layerPos = float2(uMirror > 0.5 ? uSize.x - q.x : q.x, q.y);
                return uFront.eval(clamp(layerPos, float2(0.0), uSize)).rgb;
            }

            half3 shadePaper(float2 q, float shade, float back, float z) {
                half3 rgb = sampleSheet(q);
                rgb = mix(rgb, mix(half3(0.5), rgb, half(0.6)), half(back));
                rgb = mix(rgb, half3(0.5), half(shade));
                if (z > 10.0) {
                    float2 edge = min(q, uSize - q) * 0.5;
                    float border = clamp(1.0 - min(edge.x, edge.y), 0.0, 1.0);
                    rgb = mix(rgb, half3(0.5), half(0.4 * border));
                }
                return rgb;
            }

            half4 main(float2 fragCoord) {
                float2 P = float2(uMirror > 0.5 ? uSize.x - fragCoord.x : fragCoord.x, fragCoord.y);
                float2 O = float2(uFold, uSize.y * 0.5);
                float k = 2.0 / (7.0 * max(uSize.x, 1.0));
                float2 V = k * float2(uSize.x * 0.5 - P.x, uSize.y - P.y);
                float d0 = dot(P - O, uNormal);
                float vd = dot(V, uNormal);

                half3 color = uBack.eval(fragCoord).rgb;

                // Region 1: flat front sheet before the fold (z = 0).
                if (d0 <= 0.0) {
                    color = sampleSheet(P);
                }

                // Regions 2 & 3: cylindrical roll (0 <= z <= 2*R), exact perspective inverse.
                float R = max(uRadius, 1e-4);
                float A = 1.0 + vd * vd;
                float B = R - d0 * vd;
                float disc = B * B - A * d0 * d0;
                if (disc >= 0.0) {
                    float sq = sqrt(disc);
                    float silAlpha = clamp(disc / max(2.0 * R * A, 1.0) + 0.5, 0.0, 1.0);

                    // Lower root: ray enters outer front face (f'(zLo) < 0, matching NativePaperMesh area > 0).
                    float zLo = (B - sq) / A;
                    float dLo = d0 + zLo * vd;
                    if (zLo >= 0.0 && zLo <= 2.0 * R && dLo >= 0.0) {
                        float thetaLo = atan(dLo, R - zLo);
                        float sLo = R * thetaLo;
                        float2 qLo = (P + zLo * V) + uNormal * (sLo - dLo);
                        float maskLo = clamp(pageSdf(qLo) + 0.5, 0.0, 1.0) * silAlpha;
                        if (maskLo > 0.0) {
                            float shadeLo = max(0.0, 0.25 - abs(0.25 - clamp(sLo / max(uArcLen, 1e-4), 0.0, 1.0) * 0.5));
                            color = mix(color, shadePaper(qLo, shadeLo, 0.0, zLo), half(maskLo));
                        }
                    }

                    // Upper root: ray hits inner back face (f'(zHi) > 0, matching NativePaperMesh area < 0).
                    float zHi = (B + sq) / A;
                    float dHi = d0 + zHi * vd;
                    if (zHi >= 0.0 && zHi <= 2.0 * R && dHi >= 0.0) {
                        float thetaHi = atan(dHi, R - zHi);
                        float sHi = R * thetaHi;
                        float2 qHi = (P + zHi * V) + uNormal * (sHi - dHi);
                        float maskHi = clamp(pageSdf(qHi) + 0.5, 0.0, 1.0) * silAlpha;
                        if (maskHi > 0.0) {
                            float shadeHi = max(0.0, 0.25 - abs(0.25 - clamp(sHi / max(uArcLen, 1e-4), 0.0, 1.0) * 0.5));
                            color = mix(color, shadePaper(qHi, shadeHi, 1.0, zHi), half(maskHi));
                        }
                    }
                }

                // Region 4: flat folded back flap past the roll (z = 2*R, highest z).
                float z4 = 2.0 * R;
                float d4 = d0 + z4 * vd;
                if (d4 <= 0.0) {
                    float2 q4 = (P + z4 * V) + uNormal * (uArcLen - 2.0 * d4);
                    float mask4 = clamp(pageSdf(q4) + 0.5, 0.0, 1.0);
                    if (mask4 > 0.0) {
                        color = mix(color, shadePaper(q4, 0.0, 1.0, z4), half(mask4));
                    }
                }

                return half4(color, half(1.0));
            }
        """

        private const val FLIP_AGSL_SHADER = """
            uniform shader uFront;
            uniform shader uBack;
            uniform shader uLut;
            uniform float2 uSize;
            uniform float uMirror;
            uniform float uLutWidth;
            layout(color) uniform half4 uPaper;

            half4 main(float2 fragCoord) {
                float xNorm = fragCoord.x / uSize.x;
                float bookX = uMirror > 0.5 ? 1.0 - xNorm : xNorm;
                half4 lut = uLut.eval(float2(clamp(bookX * uLutWidth, 0.5, uLutWidth - 0.5), 0.5));
                if (lut.b < half(0.25)) {
                    return half4(uBack.eval(fragCoord).rgb * lut.g, half(1.0));
                }
                if (lut.b < half(0.65)) {
                    return half4(uPaper.rgb * lut.g, half(1.0));
                }
                float2 texCoord;
                if (abs(float(lut.b) - 1.0) < 0.0005 && abs(float(lut.g) - 1.0) < 0.0005 && abs(float(lut.r) - bookX) < 1.5 / uLutWidth) {
                    // Flat resting/unbent columns keep exact pixel-center alignment to avoid linear-filter softening.
                    texCoord = fragCoord;
                } else {
                    float sourceX = uMirror > 0.5 ? 1.0 - float(lut.r) : float(lut.r);
                    float sourceY = 0.5 + (fragCoord.y / uSize.y - 0.5) * float(lut.b);
                    texCoord = clamp(float2(sourceX, sourceY), float2(0.0), float2(1.0)) * uSize;
                }
                half4 paper = uFront.eval(texCoord);
                half3 rgb = paper.rgb + uPaper.rgb * (half(1.0) - paper.a);
                return half4(rgb * lut.g, half(1.0));
            }
        """
    }
}
