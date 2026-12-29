package com.readest.native_bridge

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.HardwareRenderer
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.util.Log
import android.view.View
import androidx.annotation.RequiresApi
import java.nio.ShortBuffer
import kotlin.math.roundToInt

/**
 * Single-column Curl and Page Flip drawn by AGSL in the popup's own HWUI frames:
 * no GL thread, no SurfaceTexture queue and no cross-thread presentation. It draws
 * what [NativePaperView] draws for one column, from the same mesh and flip model.
 * Slide needs no shader and draws its pages as they are.
 */
@RequiresApi(33)
internal class NativePaperRuntimeView(context: Context) : View(context), PaperSurface {
    override val host: View get() = this
    override var onFailure: ((Exception) -> Unit)? = null
    override val supportsFlip get() = true
    override val usesRuntimeShader get() = true
    /** Both shaders compiled; otherwise every turn draws with [NativePaperView]. */
    val isUsable get() = curlShader != null && flipShader != null

    /** A resident page, its shader at view size (as GL's normalized coordinates stretch it), and its paper colour. */
    private class Page(val bitmap: Bitmap, val paperColor: Int) {
        val shader = BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            filterMode = BitmapShader.FILTER_MODE_LINEAR
        }
        private var fitW = bitmap.width
        private var fitH = bitmap.height
        fun fit(w: Int, h: Int) {
            if (fitW == w && fitH == h) return
            fitW = w; fitH = h
            shader.setLocalMatrix(Matrix().apply { setScale(w.toFloat() / bitmap.width, h.toFloat() / bitmap.height) })
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var uploads: Handler? = null
    @Volatile private var disposed = false
    private val pages = LinkedHashMap<String, Page>()
    private val curlShader = compile(CURL_SHADER)
    private val flipShader = compile(FLIP_SHADER)
    private val curlPaint = Paint().apply { shader = curlShader }
    private val flipPaint = Paint().apply { shader = flipShader }
    private val flatPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val bounds = Rect()
    private val shadowWidth = (PageSlide.SHADOW_DP * resources.displayMetrics.density).roundToInt()
    private val shadowPaint = Paint().apply {
        shader = LinearGradient(0f, 0f, shadowWidth.toFloat(), 0f, Color.BLACK, Color.TRANSPARENT, Shader.TileMode.CLAMP)
    }
    private var sliding = false
    private val flipFrame = FloatArray(PageFlipModel.FRAME_SIZE)
    private var flipMode = false
    private var lutDirty = false
    private var lutHalves = ShortArray(0)
    private var lut: Bitmap? = null
    private var lutShader: BitmapShader? = null
    private var current: String? = null
    private var destination: String? = null
    private var forward = true
    private var rtl = false
    private var progress = 0f
    private var grabY = 0.5f
    private var presentation = 0L

    init {
        isForceDarkAllowed = false
        if (isUsable) warmUp()
    }

    /** Promote the capture to a GPU-only bitmap off the UI thread, freeing its CPU copy, and keep at most three pages. */
    override fun upload(key: String, bitmap: Bitmap, valid: () -> Boolean, done: (Boolean, List<String>, Exception?) -> Unit) {
        val worker = uploads ?: HandlerThread("ReadestPaperUpload", Process.THREAD_PRIORITY_DISPLAY)
            .apply { start() }.let { Handler(it.looper) }.also { uploads = it }
        worker.post read@{
            // Like NativePaperView: refuse a stale capture unread, and fail the upload of
            // one too small to read instead of ending the app.
            val paperColor = try { if (valid()) bitmap.getPixel(2, 2) else null } catch (error: Exception) { error }
            if (paperColor !is Int) {
                bitmap.recycle()
                main.post { done(false, pages.keys.toList(), paperColor as Exception?) }
                return@read
            }
            val stored = runCatching { bitmap.copy(Bitmap.Config.HARDWARE, false) }.getOrNull() ?: bitmap
            if (stored !== bitmap) bitmap.recycle()
            main.post commit@{
                if (disposed || !valid()) { stored.recycle(); done(false, pages.keys.toList(), null); return@commit }
                pages.remove(key)?.let { recycleLater(it) }
                pages[key] = Page(stored, paperColor)
                while (pages.size > 3) {
                    val oldest = pages.keys.firstOrNull { it != current && it != destination } ?: break
                    recycleLater(pages.remove(oldest)!!)
                }
                done(true, pages.keys.toList(), null)
            }
        }
    }

    /** Let a frame already recorded with an evicted page finish before freeing it. */
    private fun recycleLater(page: Page) { main.postDelayed({ page.bitmap.recycle() }, 50) }

    override fun scene(from: String, to: String, forwards: Boolean, mirrored: Boolean,
                       p: Float, y: Float, spreadColumns: Int, slide: Boolean, done: (Exception?) -> Unit) {
        if (!pages.containsKey(from) || !pages.containsKey(to)) {
            done(IllegalStateException("Native page textures are not ready")); return
        }
        // Used last, so [upload] drops the page farther from the reader than these two.
        for (key in arrayOf(from, to)) pages[key] = pages.remove(key)!!
        current = from; destination = to; forward = forwards; rtl = mirrored; sliding = slide
        draw(p, y)
        done(null)
    }

    override fun setFlip(frame: FloatArray?) {
        flipMode = frame != null
        if (frame != null) { frame.copyInto(flipFrame); lutDirty = true }
    }

    override fun draw(p: Float, y: Float) {
        progress = p.coerceIn(0f, 1f); grabY = y
        invalidate()
    }

    /** Acknowledge once the frame holding this pose is committed. */
    override fun drawPresented(p: Float, y: Float, done: (Exception?) -> Unit) {
        val token = ++presentation
        draw(p, y)
        viewTreeObserver.registerFrameCommitCallback { main.post { if (presentation == token) done(null) } }
    }

    override fun discardPresentation() { presentation++ }

    override fun clear(preserveScene: Boolean) {
        pages.keys.filter { !preserveScene || (it != current && it != destination) }
            .forEach { recycleLater(pages.remove(it)!!) }
        if (!preserveScene) { current = null; destination = null; invalidate() }
    }

    override fun drop(key: String, valid: () -> Boolean, done: () -> Unit) {
        if (valid()) pages.remove(key)?.let { recycleLater(it) }
        done()
    }

    override fun dispose() {
        disposed = true; presentation++
        uploads?.looper?.quitSafely(); uploads = null
        pages.values.forEach { recycleLater(it) }; pages.clear()
        current = null; destination = null
    }

    override fun onDraw(canvas: Canvas) {
        val w = width; val h = height
        if (sliding) return drawSlide(canvas, w, h)
        val base = pages[(if (forward) destination else current) ?: return] ?: return
        val sheet = pages[(if (forward) current else destination) ?: return] ?: return
        base.fit(w, h); sheet.fit(w, h)
        if (flipMode) return drawFlip(canvas, base, sheet, w, h)
        val pose = if (forward) progress else 1f - progress
        bounds.set(0, 0, w, h)
        if (pose <= 0f) return canvas.drawBitmap(sheet.bitmap, null, bounds, flatPaint)
        if (pose >= 1f) return canvas.drawBitmap(base.bitmap, null, bounds, flatPaint)
        val curl = CylindricalCurlMath.params(w.toFloat(), pose, grabY)
        curlShader!!.apply {
            setInputShader("uFront", sheet.shader)
            setInputShader("uBack", base.shader)
            setFloatUniform("uSize", w.toFloat(), h.toFloat())
            setFloatUniform("uMirror", if (rtl) 1f else 0f)
            setFloatUniform("uFold", curl.fold)
            setFloatUniform("uNormal", curl.nx, curl.ny)
            setFloatUniform("uRadius", curl.radius)
            setFloatUniform("uArcLen", curl.arcLen)
            setFloatUniform("uFlat", curl.flat)
            setFloatUniform("uRoll", CylindricalCurlMath.ROLL)
        }
        canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), curlPaint)
    }

    private fun drawSlide(canvas: Canvas, w: Int, h: Int) {
        val beneath = pages[destination ?: return] ?: return
        val leaving = pages[current ?: return] ?: return
        val left = forward != rtl
        // Whole pixels, so the moving text stays as sharp as the page.
        val shift = (w * progress).roundToInt()
        bounds.set(0, 0, w, h)
        canvas.drawBitmap(beneath.bitmap, null, bounds, flatPaint)
        canvas.save()
        canvas.translate((if (left) w - shift else shift).toFloat(), 0f)
        if (!left) canvas.scale(-1f, 1f)
        shadowPaint.alpha = (255 * PageSlide.shadowAlpha(w - shift, shadowWidth)).roundToInt()
        canvas.drawRect(0f, 0f, shadowWidth.toFloat(), h.toFloat(), shadowPaint)
        canvas.restore()
        bounds.offset(if (left) -shift else shift, 0)
        canvas.drawBitmap(leaving.bitmap, null, bounds, flatPaint)
    }

    private fun drawFlip(canvas: Canvas, base: Page, sheet: Page, w: Int, h: Int) {
        if (lut?.width != w) {
            lut = Bitmap.createBitmap(w, 2, Bitmap.Config.RGBA_F16, false, ColorSpace.get(ColorSpace.Named.LINEAR_EXTENDED_SRGB))
            lutHalves = ShortArray(w * 2 * 4)
            lutDirty = true
        }
        val table = lut!!
        if (lutDirty) {
            PageFlipLut.fill(flipFrame, lutHalves, w)
            table.copyPixelsFromBuffer(ShortBuffer.wrap(lutHalves))
            // A shader made before the copy would keep sampling the old pixels.
            lutShader = BitmapShader(table, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
                filterMode = BitmapShader.FILTER_MODE_NEAREST
            }
            lutDirty = false
        }
        flipShader!!.apply {
            setInputShader("uFront", sheet.shader)
            setInputShader("uBack", base.shader)
            // Raw samples: the table holds numbers, not colours.
            setInputBuffer("uLut", lutShader!!)
            setFloatUniform("uSize", w.toFloat(), h.toFloat())
            setFloatUniform("uMirror", if (rtl) 1f else 0f)
            setColorUniform("uPaper", sheet.paperColor)
        }
        canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), flipPaint)
    }

    companion object {
        @Volatile private var warmed = false

        private fun compile(source: String) = runCatching { RuntimeShader(source) }
            .onFailure { Log.w("ReadestPaper", "RuntimeShader unavailable: ${it.message}") }.getOrNull()

        /** Draw both shaders once offscreen, so the first turn does not wait for their GPU programs. */
        private fun warmUp() {
            if (warmed) return
            warmed = true
            val worker = HandlerThread("ReadestPaperWarmUp").apply { start() }
            Handler(worker.looper).post {
                var reader: ImageReader? = null
                var renderer: HardwareRenderer? = null
                try {
                    reader = ImageReader.newInstance(1, 1, PixelFormat.RGBA_8888, 2,
                        HardwareBuffer.USAGE_GPU_COLOR_OUTPUT or HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE)
                    reader.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, null)
                    val page = BitmapShader(Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) },
                        Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
                    val table = Bitmap.createBitmap(1, 2, Bitmap.Config.RGBA_F16, false, ColorSpace.get(ColorSpace.Named.LINEAR_EXTENDED_SRGB))
                    val curl = RuntimeShader(CURL_SHADER).apply {
                        setInputShader("uFront", page); setInputShader("uBack", page)
                        setFloatUniform("uSize", 1f, 1f); setFloatUniform("uNormal", 1f, 0f)
                        setFloatUniform("uRadius", 0.2f); setFloatUniform("uArcLen", 0.6f); setFloatUniform("uRoll", CylindricalCurlMath.ROLL)
                    }
                    val flip = RuntimeShader(FLIP_SHADER).apply {
                        setInputShader("uFront", page); setInputShader("uBack", page)
                        setInputBuffer("uLut", BitmapShader(table, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP))
                        setFloatUniform("uSize", 1f, 1f); setColorUniform("uPaper", Color.WHITE)
                    }
                    val root = RenderNode("ReadestPaperWarmUp").apply {
                        setPosition(0, 0, 1, 1)
                        beginRecording(1, 1).apply {
                            drawRect(0f, 0f, 1f, 1f, Paint().apply { shader = curl })
                            drawRect(0f, 0f, 1f, 1f, Paint().apply { shader = flip })
                        }
                        endRecording()
                    }
                    renderer = HardwareRenderer().apply { setSurface(reader.surface); setContentRoot(root) }
                    renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw()
                } catch (error: Throwable) {
                    Log.w("ReadestPaper", "RuntimeShader warm-up skipped: ${error.message}")
                } finally {
                    renderer?.destroy(); reader?.close(); worker.quitSafely()
                }
            }
        }

        /**
         * [NativePaperView]'s curl, inverted per pixel: the ray through a pixel under
         * VERTEX's perspective (depth = 2z / 7w) meets the flat sheet, the cylinder through
         * [NativePaperMesh]'s hinges and the tilted flap; the nearest hit wins. FRAGMENT's
         * back tint, fold shade and lifted-edge border follow. The mesh's winding marks a
         * face as back where the ray meets the roll's outside: the upper root and the flap.
         */
        private const val CURL_SHADER = """
            uniform shader uFront;
            uniform shader uBack;
            uniform float2 uSize;
            uniform float uMirror;
            uniform float uFold;
            uniform float2 uNormal;
            uniform float uRadius;
            uniform float uArcLen;
            uniform float uFlat;
            uniform float uRoll;

            float pageSdf(float2 q) {
                return min(min(q.x, uSize.x - q.x), min(q.y, uSize.y - q.y));
            }

            half3 sampleSheet(float2 q) {
                return uFront.eval(clamp(float2(uMirror > 0.5 ? uSize.x - q.x : q.x, q.y), float2(0.0), uSize)).rgb;
            }

            half3 shadePaper(float2 q, float shade, float back, float z) {
                half3 rgb = sampleSheet(q);
                rgb = mix(rgb, mix(half3(0.5), rgb, half(0.6)), half(back));
                rgb = mix(rgb, half3(0.5), half(shade));
                if (z > 10.0) {
                    float2 edge = min(q, uSize - q) * 0.5;
                    rgb = mix(rgb, half3(0.5), half(0.4 * clamp(1.0 - min(edge.x, edge.y), 0.0, 1.0)));
                }
                return rgb;
            }

            half3 rollLayer(half3 color, float2 P, float2 V, float D0, float vd, float z, float back, float sil) {
                float D = D0 + z * vd;
                float phi = atan(D, uRadius - z);
                if (phi < 0.0 || phi > uRoll) return color;
                float s = uFlat + uRadius * phi;
                float2 q = P + z * V + uNormal * (s - uFlat - D);
                float mask = clamp(pageSdf(q) + 0.5, 0.0, 1.0) * sil;
                if (mask <= 0.0) return color;
                float shade = max(0.0, 0.25 - abs(0.25 - min(s / uArcLen, 1.0) * 0.5));
                return mix(color, shadePaper(q, shade, back, z), half(mask));
            }

            half4 main(float2 fragCoord) {
                float2 P = float2(uMirror > 0.5 ? uSize.x - fragCoord.x : fragCoord.x, fragCoord.y);
                float2 V = 2.0 / (7.0 * uSize.x) * float2(uSize.x * 0.5 - P.x, uSize.y - P.y);
                float d0 = dot(P - float2(uFold, uSize.y * 0.5), uNormal);
                float vd = dot(V, uNormal);
                half3 color = uBack.eval(fragCoord).rgb;
                if (d0 <= uFlat) color = sampleSheet(P);

                float D0 = d0 - uFlat;
                float A = 1.0 + vd * vd;
                float B = uRadius - D0 * vd;
                float disc = B * B - A * D0 * D0;
                if (disc >= 0.0) {
                    float sq = sqrt(disc);
                    float sil = clamp(disc / max(2.0 * uRadius * A, 1.0) + 0.5, 0.0, 1.0);
                    color = rollLayer(color, P, V, D0, vd, (B - sq) / A, 0.0, sil);
                    color = rollLayer(color, P, V, D0, vd, (B + sq) / A, 1.0, sil);
                }

                float c = cos(uRoll);
                float sn = sin(uRoll);
                float zEnd = uRadius * (1.0 - c);
                float t = (d0 + zEnd * vd - (uFlat + uRadius * sn)) / (c - sn * vd);
                if (t >= 0.0) {
                    float z = zEnd + t * sn;
                    float2 q = P + z * V + uNormal * (uFlat + uArcLen + t - (d0 + z * vd));
                    float mask = clamp(pageSdf(q) + 0.5, 0.0, 1.0);
                    if (mask > 0.0) color = mix(color, shadePaper(q, 0.0, 1.0, z), half(mask));
                }
                return half4(color, 1.0);
            }
        """

        /** [NativePaperView]'s FLIP_FRAGMENT and SHADOW_FRAGMENT, reading each column from [PageFlipLut]. */
        private const val FLIP_SHADER = """
            uniform shader uFront;
            uniform shader uBack;
            uniform shader uLut;
            uniform float2 uSize;
            uniform float uMirror;
            layout(color) uniform half4 uPaper;

            half4 main(float2 fragCoord) {
                float column = uMirror > 0.5 ? uSize.x - fragCoord.x : fragCoord.x;
                half4 lut = uLut.eval(float2(column, 0.5));
                if (lut.b < 0.25) return half4(uBack.eval(fragCoord).rgb * lut.g, 1.0);
                if (lut.b < 0.65) return half4(uPaper.rgb * lut.g, 1.0);
                half4 low = uLut.eval(float2(column, 1.5));
                float material = float(lut.r) + float(low.r) / 2048.0;
                float scale = float(lut.b) + float(low.g) / 2048.0;
                float sourceX = uMirror > 0.5 ? 1.0 - material : material;
                float sourceY = 0.5 + (fragCoord.y / uSize.y - 0.5) * scale;
                return half4(uFront.eval(clamp(float2(sourceX, sourceY), float2(0.0), float2(1.0)) * uSize).rgb * lut.g, 1.0);
            }
        """
    }
}
