package com.readest.native_bridge

import android.content.Context
import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLExt
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES20 as GL
import android.opengl.GLUtils
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.view.Surface
import android.view.TextureView
import android.view.View
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

/** A native GL scene in a separate window: Activity PixelCopy never sees it. */
internal class NativePaperView(context: Context) : TextureView(context),
    TextureView.SurfaceTextureListener, PaperSurface {
    override val host: View get() = this
    override var windowAlpha: Float
        get() = alpha
        set(value) { alpha = value }
    override val isUsable: Boolean get() = true
    private val maxCachedPages = paperPageCacheSize(context)
    private val thread = HandlerThread("ReadestPaperGL", android.os.Process.THREAD_PRIORITY_DISPLAY).apply { start() }
    private val worker = Handler(thread.looper)
    private val main = Handler(Looper.getMainLooper())
    private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var eglContext: EGLContext = EGL14.EGL_NO_CONTEXT
    private var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE
    private var windowSurface: Surface? = null
    private var ready = false
    @Volatile private var dead = false
    private val waiting = ArrayList<() -> Unit>()
    private val textures = LinkedHashMap<String, Int>()
    private val mesh = NativePaperMesh()
    private val buffer = ByteBuffer.allocateDirect(8192 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    private val queued = AtomicBoolean(false)
    override val isDrawQueued: Boolean get() = queued.get()
    private val stats = FrameStats()
    private val bitmaps = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<Bitmap, Boolean>())
    private val retainBitmaps = PREFER_RUNTIME_SURFACE && android.os.Build.VERSION.SDK_INT >= 33
    private val retainedBitmaps = LinkedHashMap<String, Bitmap>()
    override var onFailure: ((Exception) -> Unit)? = null
    private var program = 0
    private var pageUniform = 0
    private var textureUniform = 0
    private var backUniform = 0
    private var spreadUniform = 0
    private var posAttribute = 0
    private var surfaceAttribute = 0
    private var shadeAttribute = 0
    private var pixelsWide = 1
    private var pixelsHigh = 1
    private var isEs3 = false
    private var current: String? = null
    private var destination: String? = null
    private var forward = true
    private var rtl = false
    private var columns = 1
    private data class PoseSnapshot(val progress: Float, val grabY: Float)
    @Volatile private var poseSnapshot = PoseSnapshot(0f, 0.5f)
    private class PresentedFrame(val done: (Exception?) -> Unit) {
        @Volatile var timestamp = 0L
    }
    @Volatile private var presentation: PresentedFrame? = null
    // Page Flip: the sheet's projected side-view profile, drawn per pixel.
    @Volatile private var flipProgram = 0
    private var shadowProgram = 0
    private val quad = ByteBuffer.allocateDirect(8 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
        .apply { put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)); position(0) }
    private val flipFrame = FloatArray(PageFlipModel.FRAME_SIZE)
    private val flipDraw = FloatArray(PageFlipModel.FRAME_SIZE)
    @Volatile private var flipMode = false
    /** Each page's paper colour, shown on the back of a flipped sheet. */
    private val paperColors = java.util.concurrent.ConcurrentHashMap<String, Int>()
    /** Page Flip needs GLSL ES 3.00; without it the scene curls. */
    override val supportsFlip get() = flipProgram != 0

    init {
        isOpaque = false
        // Captures already contain the reader's final theme colours.
        if (android.os.Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
        surfaceTextureListener = this
    }

    /** Run GL work on the EGL thread once its surface is ready. */
    private fun execute(action: () -> Unit) {
        worker.post { if (!dead) { if (ready) {
            try { action() } catch (error: Exception) { main.post { onFailure?.invoke(error) } }
        } else waiting.add(action) } }
    }
    /** Run GL work and deliver its result on the Android main thread. */
    private fun report(done: (Exception?) -> Unit, action: () -> Unit) {
        execute {
            val error = try { action(); null } catch (e: Exception) { e }
            main.post { done(error) }
        }
    }

    override fun whenReady(done: () -> Unit) {
        execute { main.post(done) }
    }

    override fun takeBitmaps(): Map<String, Bitmap> = synchronized(retainedBitmaps) {
        val snapshot = retainedBitmaps.filterValues { !it.isRecycled }
        retainedBitmaps.clear()
        snapshot
    }

    private fun pruneRetainedBitmapsLocked() {
        val iterator = retainedBitmaps.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (!textures.containsKey(entry.key)) {
                val bmp = entry.value
                iterator.remove()
                if (!bmp.isRecycled) bmp.recycle()
            }
        }
    }

    /** Upload a valid keyed bitmap, optionally recycling its pixels, and retain up to cache limit textures. */
    override fun upload(
        key: String,
        bitmap: Bitmap,
        valid: () -> Boolean,
        recycleBitmap: Boolean,
        done: (Boolean, List<String>, Exception?) -> Unit
    ) {
        if (dead) {
            if (recycleBitmap) bitmap.recycle()
            done(false, emptyList(), IllegalStateException("Paper surface disposed"))
            return
        }
        if (recycleBitmap) bitmaps.add(bitmap)
        execute {
            var accepted = false
            var keepBitmap = false
            val error = try {
                if (valid() && !bitmap.isRecycled) {
                    // A replacement goes into a new texture, so a request that
                    // turns stale cannot take the resident page with it.
                    val id = IntArray(1).also { GL.glGenTextures(1, it, 0) }[0]
                    GL.glBindTexture(GL.GL_TEXTURE_2D, id)
                    GL.glTexParameteri(
                        GL.GL_TEXTURE_2D,
                        GL.GL_TEXTURE_MIN_FILTER,
                        GL.GL_LINEAR
                    )
                    GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MAG_FILTER, GL.GL_LINEAR)
                    GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_WRAP_S, GL.GL_CLAMP_TO_EDGE)
                    GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_WRAP_T, GL.GL_CLAMP_TO_EDGE)
                    paperColors[key] = samplePaperColor(bitmap)
                    GLUtils.texImage2D(GL.GL_TEXTURE_2D, 0, bitmap, 0)
                    check(GL.glGetError() == GL.GL_NO_ERROR) { "Cannot upload native page texture" }
                    if (!valid()) {
                        GL.glDeleteTextures(1, intArrayOf(id), 0)
                    } else {
                        textures.remove(key)?.let { GL.glDeleteTextures(1, intArrayOf(it), 0) }
                        textures[key] = id
                        while (textures.size > maxCachedPages) {
                            val oldest = textures.keys.firstOrNull { it != current && it != destination } ?: break
                            val old = textures.remove(oldest)!!
                            GL.glDeleteTextures(1, intArrayOf(old), 0)
                        }
                        if (retainBitmaps) {
                            synchronized(retainedBitmaps) {
                                val previous = retainedBitmaps.remove(key)
                                if (previous != null && previous !== bitmap && !previous.isRecycled) {
                                    previous.recycle()
                                }
                                retainedBitmaps[key] = bitmap
                                pruneRetainedBitmapsLocked()
                            }
                            keepBitmap = true
                        }
                        accepted = true
                    }
                }
                null
            } catch (e: Exception) { e }
            finally {
                if (recycleBitmap) {
                    bitmaps.remove(bitmap)
                    if (!keepBitmap && !bitmap.isRecycled) bitmap.recycle()
                }
            }
            paperColors.keys.retainAll(textures.keys)
            val keys = textures.keys.toList()
            main.post { done(accepted, keys, error) }
        }
    }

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

    /** Select the resident source and destination textures and draw the initial pose. */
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
        report(done) {
            check(textures.containsKey(from) && textures.containsKey(to)) { "Native page textures are not ready" }
            current = from; destination = to; forward = forwards; rtl = mirrored; this.columns = columns
            poseSnapshot = PoseSnapshot(progress.coerceIn(0f, 1f), grabY)
            render()
        }
    }

    /** Hand over the latest [PageFlipModel.frame], or null to curl this scene. */
    override fun setFlip(frame: FloatArray?) {
        if (frame == null) { flipMode = false; return }
        synchronized(flipFrame) { frame.copyInto(flipFrame) }
        flipMode = true
    }

    /** Draw the newest pose, coalescing updates that do not require an acknowledgement. */
    fun draw(p: Float, y: Float, done: ((Exception?) -> Unit)? = null) {
        poseSnapshot = PoseSnapshot(p.coerceIn(0f, 1f), y)
        if (done != null) {
            report(done) { render() }
            return
        }
        if (queued.compareAndSet(false, true)) {
            execute {
                queued.set(false)
                render()
            }
        }
    }

    override fun draw(progress: Float, grabY: Float) = draw(progress, grabY, null)

    /** A swap submission is not yet an image acquired by TextureView. */
    override fun drawPresented(progress: Float, grabY: Float, done: (Exception?) -> Unit) {
        check(presentation == null) { "A native paper frame is still awaiting presentation" }
        val frame = PresentedFrame(done)
        presentation = frame
        report({ error ->
            if (presentation === frame) {
                if (error != null) { discardPresentation(); done(error) }
                else {
                    if (android.os.Build.VERSION.SDK_INT >= 29 && isHardwareAccelerated)
                        viewTreeObserver.registerFrameCommitCallback { main.post { acknowledgePresentation(frame) } }
                    else postOnAnimation { acknowledgePresentation(frame) }
                    postInvalidateOnAnimation()
                }
            }
        }) {
            if (presentation === frame) {
                poseSnapshot = PoseSnapshot(progress.coerceIn(0f, 1f), grabY)
                val stamp = System.nanoTime()
                frame.timestamp = stamp
                render(stamp)
            }
        }
    }

    /** Invalidate an old frame callback so it cannot complete a replacement submission. */
    override fun discardPresentation() { presentation = null }

    /** Confirm the hardware layer acquired this request's timestamp before completing it. */
    private fun acknowledgePresentation(frame: PresentedFrame) {
        if (presentation !== frame) return
        // TextureView updates its hardware layer on RenderThread. The Java
        // onSurfaceTextureUpdated callback can still see the previous timestamp.
        if (frame.timestamp > 0L && (surfaceTexture?.timestamp ?: 0L) >= frame.timestamp) {
            discardPresentation(); frame.done(null)
        } else postOnAnimation { acknowledgePresentation(frame) }
    }

    /** Evict obsolete textures, optionally preserving both sheets of the active scene. */
    override fun clear(preserveScene: Boolean) {
        execute {
            val removed = textures.filterKeys { !preserveScene || (it != current && it != destination) }
            for ((key, id) in removed) { GL.glDeleteTextures(1, intArrayOf(id), 0); textures.remove(key) }
            synchronized(retainedBitmaps) { pruneRetainedBitmapsLocked() }
            if (!preserveScene) { current = null; destination = null; render() }
        }
    }

    /** Remove a captured texture only if its request is still the latest owner of that key. */
    override fun drop(key: String, valid: () -> Boolean, done: () -> Unit) {
        execute {
            if (valid()) {
                textures.remove(key)?.let { GL.glDeleteTextures(1, intArrayOf(it), 0) }
                synchronized(retainedBitmaps) { pruneRetainedBitmapsLocked() }
            }
            main.post { done() }
        }
    }

    /** Render one textured sheet using the reusable mesh and explicit paper-side shading.
     * A spread sheet turns only its outer column; [back] is the spread its leaf lands on. */
    private fun drawPage(key: String?, p: Float, y: Float, spreadColumns: Int = 1, back: String? = null) {
        val texture = textures[key] ?: return
        val backTexture = back?.let { textures[it] }
        val count = mesh.build(pixelsWide, pixelsHigh, p, y, rtl, spreadColumns)
        if (count == 0) return
        buffer.position(0); buffer.put(mesh.vertices, 0, mesh.count); buffer.position(0)
        // A flat physical-pixel sheet must not blend adjacent text pixels.
        // Only the projected, moving leaf needs interpolation.
        val filter = if (p <= 0f) GL.GL_NEAREST else GL.GL_LINEAR
        GL.glUniform1f(spreadUniform, if (backTexture != null) 1f else 0f)
        if (backTexture != null) {
            GL.glActiveTexture(GL.GL_TEXTURE1)
            GL.glBindTexture(GL.GL_TEXTURE_2D, backTexture)
            GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MIN_FILTER, filter)
            GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MAG_FILTER, filter)
            GL.glActiveTexture(GL.GL_TEXTURE0)
        }
        GL.glBindTexture(GL.GL_TEXTURE_2D, texture)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MIN_FILTER, filter)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MAG_FILTER, filter)
        buffer.position(0); GL.glVertexAttribPointer(posAttribute, 2, GL.GL_FLOAT, false, 24, buffer)
        buffer.position(2); GL.glVertexAttribPointer(surfaceAttribute, 3, GL.GL_FLOAT, false, 24, buffer)
        buffer.position(5); GL.glVertexAttribPointer(shadeAttribute, 1, GL.GL_FLOAT, false, 24, buffer)
        GL.glEnableVertexAttribArray(posAttribute)
        GL.glEnableVertexAttribArray(surfaceAttribute)
        GL.glEnableVertexAttribArray(shadeAttribute)
        GL.glDrawArrays(GL.GL_TRIANGLES, 0, count)
    }

    /** Draw the flipped sheet's cast shadow, then the sheet, over the flat page beneath. */
    private fun drawFlip(sheet: String?) {
        val texture = textures[sheet] ?: return
        synchronized(flipFrame) { flipFrame.copyInto(flipDraw) }
        val runs = PageFlipModel.POINTS * 4
        val shadow = runs + PageFlipModel.RUNS * 4
        val mirror = if (rtl) 1f else 0f
        GL.glDisable(GL.GL_DEPTH_TEST)
        GL.glUseProgram(shadowProgram)
        GL.glUniform2f(GL.glGetUniformLocation(shadowProgram, "uPage"), pixelsWide.toFloat(), pixelsHigh.toFloat())
        GL.glUniform1f(GL.glGetUniformLocation(shadowProgram, "uMirror"), mirror)
        GL.glUniform4fv(GL.glGetUniformLocation(shadowProgram, "uShadow"), 1, flipDraw, shadow)
        drawQuad(shadowProgram)
        GL.glUseProgram(flipProgram)
        GL.glActiveTexture(GL.GL_TEXTURE0)
        GL.glBindTexture(GL.GL_TEXTURE_2D, texture)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MIN_FILTER, GL.GL_LINEAR)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MAG_FILTER, GL.GL_LINEAR)
        GL.glUniform1i(GL.glGetUniformLocation(flipProgram, "uTex"), 0)
        GL.glUniform2f(GL.glGetUniformLocation(flipProgram, "uPage"), pixelsWide.toFloat(), pixelsHigh.toFloat())
        GL.glUniform1f(GL.glGetUniformLocation(flipProgram, "uMirror"), mirror)
        GL.glUniform4fv(GL.glGetUniformLocation(flipProgram, "uProfile"), PageFlipModel.POINTS, flipDraw, 0)
        GL.glUniform4fv(GL.glGetUniformLocation(flipProgram, "uRuns"), PageFlipModel.RUNS, flipDraw, runs)
        val paper = paperColors[sheet] ?: android.graphics.Color.WHITE
        GL.glUniform3f(GL.glGetUniformLocation(flipProgram, "uPaper"),
            android.graphics.Color.red(paper) / 255f, android.graphics.Color.green(paper) / 255f, android.graphics.Color.blue(paper) / 255f)
        drawQuad(flipProgram)
        GL.glEnable(GL.GL_DEPTH_TEST)
        GL.glUseProgram(program)
    }

    private fun drawQuad(target: Int) {
        val position = GL.glGetAttribLocation(target, "aQuad")
        GL.glEnableVertexAttribArray(position)
        quad.position(0)
        GL.glVertexAttribPointer(position, 2, GL.GL_FLOAT, false, 0, quad)
        // Left enabled: it may share a location with the page program's attributes.
        GL.glDrawArrays(GL.GL_TRIANGLE_STRIP, 0, 4)
    }

    private fun link(vertexSource: String, fragmentSource: String): Int {
        val vertex = shader(GL.GL_VERTEX_SHADER, vertexSource)
        val fragment = shader(GL.GL_FRAGMENT_SHADER, fragmentSource)
        val id = GL.glCreateProgram()
        GL.glAttachShader(id, vertex); GL.glAttachShader(id, fragment); GL.glLinkProgram(id)
        val status = IntArray(1); GL.glGetProgramiv(id, GL.GL_LINK_STATUS, status, 0)
        GL.glDeleteShader(vertex); GL.glDeleteShader(fragment)
        check(status[0] != 0) { GL.glGetProgramInfoLog(id) }
        return id
    }

    /** Draw both layers and submit the EGL buffer with a producer presentation timestamp. */
    private fun render(stamp: Long = System.nanoTime()) {
        if (!ready) return
        val snap = poseSnapshot
        val progress = snap.progress
        val grabY = snap.grabY
        GL.glViewport(0, 0, pixelsWide, pixelsHigh)
        // Always clear color and depth before drawing so uninitialized VRAM or
        // stale depth values never corrupt startup, clear, or transitions, and
        // TBDR GPUs can discard the previous tile buffer cleanly.
        GL.glClearColor(0f, 0f, 0f, 0f)
        GL.glClear(GL.GL_COLOR_BUFFER_BIT or GL.GL_DEPTH_BUFFER_BIT)
        val base = if (forward) destination else current
        val sheet = if (forward) current else destination
        val pose = if (forward) progress else 1f - progress
        GL.glUseProgram(program)
        GL.glUniform2f(pageUniform, pixelsWide.toFloat(), pixelsHigh.toFloat())
        GL.glUniform1i(textureUniform, 0)
        GL.glUniform1i(backUniform, 1)
        GL.glFrontFace(if (rtl) GL.GL_CW else GL.GL_CCW)
        GL.glActiveTexture(GL.GL_TEXTURE0)
        drawPage(base, 0f, 0.5f)
        if (flipMode && flipProgram != 0 && columns < 2) drawFlip(sheet)
        // A backward spread turn is the previous spread's forward turn, reversed.
        else if (columns >= 2) drawPage(sheet, pose, grabY, columns, base)
        else drawPage(sheet, pose, grabY)
        check(EGLExt.eglPresentationTimeANDROID(display, eglSurface, stamp)) { "Cannot timestamp native paper frame" }
        check(EGL14.eglSwapBuffers(display, eglSurface)) { "Native paper frame could not be presented" }
        stats.record(stamp)
    }

    /** Start a fresh frame-timing sample for one turn on the GL worker. */
    override fun resetFrameStats() {
        worker.post { if (!dead) stats.reset() }
    }

    /** Log this turn's submitted-frame gaps on the GL worker; no-op unless the log tag is enabled. */
    override fun logFrameStats(label: String, skipped: Int) {
        worker.post { if (!dead) stats.log(label, skipped) }
    }

    /** Compile a GL shader and surface its compile diagnostic on failure. */
    private fun shader(type: Int, source: String): Int {
        val id = GL.glCreateShader(type)
        GL.glShaderSource(id, source); GL.glCompileShader(id)
        val status = IntArray(1); GL.glGetShaderiv(id, GL.GL_COMPILE_STATUS, status, 0)
        check(status[0] != 0) { GL.glGetShaderInfoLog(id) }
        return id
    }

    /** Initialize EGL and shader resources on the worker, then drain queued GL work. */
    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        worker.post {
            if (dead) return@post
            try {
            display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            check(EGL14.eglInitialize(display, null, 0, null, 0))
            val configs = arrayOfNulls<EGLConfig>(1); val count = IntArray(1)
            fun attrs(renderable: Int) = intArrayOf(EGL14.EGL_RENDERABLE_TYPE, renderable,
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
                EGL14.EGL_ALPHA_SIZE, 8, EGL14.EGL_DEPTH_SIZE, 16, EGL14.EGL_NONE)
            // Page Flip's shader indexes its profile dynamically (GLSL ES 3.00);
            // an ES3 context also runs the curl's ES2 shaders unchanged.
            val es3 = EGL14.eglChooseConfig(display, attrs(EGLExt.EGL_OPENGL_ES3_BIT_KHR), 0, configs, 0, 1, count, 0) && count[0] > 0
            if (!es3) check(EGL14.eglChooseConfig(display, attrs(EGL14.EGL_OPENGL_ES2_BIT), 0, configs, 0, 1, count, 0) && count[0] > 0)
            isEs3 = es3
            val config = configs[0]!!
            eglContext = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT,
                intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, if (es3) 3 else 2, EGL14.EGL_NONE), 0)
            windowSurface = Surface(texture)
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                try {
                    val dm = context.getSystemService(Context.DISPLAY_SERVICE) as? android.hardware.display.DisplayManager
                    val currentDisplay = dm?.getDisplay(android.view.Display.DEFAULT_DISPLAY)
                    // The rate the panel is already running at, not its peak:
                    // asking for the peak forces a display mode switch at the
                    // start of every turn, which itself drops frames.
                    val hz = currentDisplay?.mode?.refreshRate ?: 0f
                    if (hz > 1f) stats.refreshNs = (1_000_000_000.0 / hz).toLong()
                } catch (_: Throwable) {}
            }
            eglSurface = EGL14.eglCreateWindowSurface(display, config, windowSurface,
                intArrayOf(EGL14.EGL_NONE), 0)
            check(EGL14.eglMakeCurrent(display, eglSurface, eglSurface, eglContext))
            // Vsync-locked producer: the pose is already paced by Choreographer,
            // so swapping in step with the consumer keeps latency flat instead
            // of letting the buffer queue drift a frame or two behind the finger.
            EGL14.eglSwapInterval(display, 0)
            pixelsWide = width; pixelsHigh = height
            val precision = IntArray(1)
            GL.glGetShaderPrecisionFormat(GL.GL_FRAGMENT_SHADER, GL.GL_HIGH_FLOAT, IntArray(2), 0, precision, 0)
            val useHighPrecision = precision[0] > 0
            val vertex = shader(GL.GL_VERTEX_SHADER, if (useHighPrecision) VERTEX.replace("mediump", "highp") else VERTEX)
            val fragment = shader(GL.GL_FRAGMENT_SHADER, if (useHighPrecision) FRAGMENT.replace("mediump", "highp") else FRAGMENT)
            program = GL.glCreateProgram()
            GL.glAttachShader(program, vertex); GL.glAttachShader(program, fragment); GL.glLinkProgram(program)
            val status = IntArray(1); GL.glGetProgramiv(program, GL.GL_LINK_STATUS, status, 0)
            check(status[0] != 0) { GL.glGetProgramInfoLog(program) }
            GL.glDeleteShader(vertex); GL.glDeleteShader(fragment)
            pageUniform = GL.glGetUniformLocation(program, "uPage")
            textureUniform = GL.glGetUniformLocation(program, "uTex")
            backUniform = GL.glGetUniformLocation(program, "uBack")
            spreadUniform = GL.glGetUniformLocation(program, "uSpread")
            posAttribute = GL.glGetAttribLocation(program, "aPos")
            surfaceAttribute = GL.glGetAttribLocation(program, "aSurface")
            shadeAttribute = GL.glGetAttribLocation(program, "aShade")
            GL.glEnableVertexAttribArray(posAttribute); GL.glEnableVertexAttribArray(surfaceAttribute)
            GL.glEnableVertexAttribArray(shadeAttribute)
            if (es3) try {
                shadowProgram = link(QUAD_VERTEX, SHADOW_FRAGMENT)
                flipProgram = link(QUAD_VERTEX, FLIP_FRAGMENT)
            } catch (error: Exception) {
                android.util.Log.w("ReadestPaper", "Page Flip unavailable: ${error.message}")
            }
            GL.glUseProgram(program)
            GL.glEnable(GL.GL_DEPTH_TEST); GL.glDepthFunc(GL.GL_LEQUAL)
            GL.glEnable(GL.GL_BLEND); GL.glBlendFuncSeparate(GL.GL_SRC_ALPHA, GL.GL_ONE_MINUS_SRC_ALPHA, GL.GL_ONE, GL.GL_ONE_MINUS_SRC_ALPHA)
            ready = true
            val tasks = waiting.toList(); waiting.clear(); tasks.forEach { it() }
            render()
            } catch (error: Exception) { main.post { onFailure?.invoke(error) } }
        }
    }
    /** Schedule a redraw using the resized surface dimensions. */
    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {
        execute { pixelsWide = width; pixelsHigh = height; render() }
    }
    /** Leave acquisition acknowledgement to the timestamp and frame-commit barrier. */
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}
    /** Dispose worker resources while allowing TextureView to release its surface. */
    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        worker.post { release() }; return true
    }
    /** Clear page identities and destroy EGL resources on the rendering worker. */
    private fun release() {
        ready = false; textures.clear(); current = null; destination = null
        synchronized(retainedBitmaps) {
            retainedBitmaps.values.forEach { if (!it.isRecycled) it.recycle() }
            retainedBitmaps.clear()
        }
        if (display != EGL14.EGL_NO_DISPLAY) {
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            EGL14.eglDestroySurface(display, eglSurface); EGL14.eglDestroyContext(display, eglContext)
            EGL14.eglTerminate(display)
        }
        windowSurface?.release(); windowSurface = null
        display = EGL14.EGL_NO_DISPLAY; eglContext = EGL14.EGL_NO_CONTEXT; eglSurface = EGL14.EGL_NO_SURFACE
    }
    /** Stop presentation callbacks and enqueue final worker resource cleanup. */
    override fun dispose() {
        dead = true
        discardPresentation()
        worker.post {
            release(); waiting.clear()
            bitmaps.forEach { if (!it.isRecycled) it.recycle() }; bitmaps.clear()
            thread.quitSafely()
        }
    }

    companion object {
        private const val QUAD_VERTEX = """#version 300 es
            in vec2 aQuad;
            void main() { gl_Position = vec4(aQuad, 0.0, 1.0); }
        """
        // Adapted from page-turn-core's page and shadow shaders (MIT, see
        // PageFlipModel.kt): each pixel inverts the side-view profile along up
        // to four screen-monotonic runs and keeps the paper nearest the viewer,
        // with a perspective-correct lookup. uMirror puts the spine on the right.
        private const val FLIP_FRAGMENT = """#version 300 es
            precision highp float;
            uniform sampler2D uTex;
            uniform vec2 uPage;
            uniform float uMirror;
            uniform vec4 uProfile[65];
            uniform vec4 uRuns[4];
            uniform vec3 uPaper;
            out vec4 color;
            float pscale(float depth) { return min(1.34, 4.0 / max(0.001, 4.0 - max(0.0, depth))); }
            vec4 sampleRun(float bookX, vec4 run) {
              vec4 none = vec4(0.0, 1.0, -100000.0, 0.0);
              if (run.w < 0.5) return none;
              int low = int(run.x); int high = int(run.y);
              float lowX = uProfile[low].x; float highX = uProfile[high].x;
              if (bookX < min(lowX, highX) || bookX > max(lowX, highX)) return none;
              for (int i = 0; i < 7; i++) {
                if (high - low > 1) {
                  int middle = (low + high) / 2;
                  float middleX = uProfile[middle].x;
                  if (run.z > 0.0 ? middleX <= bookX : middleX >= bookX) low = middle; else high = middle;
                }
              }
              vec4 before = uProfile[low]; vec4 after = uProfile[high];
              float deltaX = after.x - before.x;
              if (abs(deltaX) < 0.000001) return none;
              float t = clamp((bookX - before.x) / deltaX, 0.0, 1.0);
              float a = pscale(before.y); float b = pscale(after.y);
              float d = (1.0 - t) * a + t * b;
              float progress = d <= 0.000001 ? t : t * b / d;
              float material = (float(low) + progress) / 64.0;
              float depth = mix(before.y, after.y, progress);
              float normalZ = abs(mix(before.w, after.w, progress));
              bool frontFacing = deltaX > 0.0;
              float deformation = 1.0 - normalZ;
              float shade = deformation * 0.16 + (frontFacing ? 0.0 : deformation * 0.055);
              return vec4(material, 1.0 - min(0.2, shade), depth, frontFacing ? 1.0 : -1.0);
            }
            void main() {
              vec2 position = vec2(gl_FragCoord.x, uPage.y - gl_FragCoord.y);
              float bookX = mix(position.x / uPage.x, 1.0 - position.x / uPage.x, uMirror);
              vec4 visible = vec4(0.0, 1.0, -100000.0, 0.0);
              for (int r = 0; r < 4; r++) {
                vec4 candidate = sampleRun(bookX, uRuns[r]);
                if (candidate.z > visible.z) visible = candidate;
              }
              if (visible.z < -99999.0) { color = vec4(0.0); return; }
              if (visible.w < 0.0) { color = vec4(uPaper * visible.y, 1.0); return; }
              float sourceX = mix(visible.x, 1.0 - visible.x, uMirror);
              float sourceY = 0.5 + (position.y / uPage.y - 0.5) / pscale(visible.z);
              vec4 paper = texture(uTex, vec2(clamp(sourceX, 0.0, 1.0), clamp(sourceY, 0.0, 1.0)));
              color = vec4(paper.rgb * visible.y, 1.0);
            }
        """
        private const val SHADOW_FRAGMENT = """#version 300 es
            precision highp float;
            uniform vec2 uPage;
            uniform float uMirror;
            uniform vec4 uShadow;
            out vec4 color;
            void main() {
              float bookX = mix(gl_FragCoord.x / uPage.x, 1.0 - gl_FragCoord.x / uPage.x, uMirror);
              float distanceFromRoll = (bookX - uShadow.x) / max(0.035, uShadow.y);
              float castShadow = exp(-distanceFromRoll * distanceFromRoll * 2.4) * uShadow.z;
              float spineShadow = exp(-abs(bookX) * 44.0) * min(0.07, uShadow.z * 0.32);
              color = vec4(0.0, 0.0, 0.0, clamp(castShadow + spineShadow, 0.0, 0.42));
            }
        """
        private const val VERTEX = """
            attribute vec2 aPos; attribute vec3 aSurface; attribute float aShade;
            uniform mediump vec2 uPage;
            varying mediump vec2 vUv; varying mediump float vShade; varying mediump float vHeight;
            void main() {
              vUv=aPos; vShade=aShade; vHeight=aSurface.z;
              float depth=2.0*aSurface.z/(7.0*uPage.x);
              vec2 clip=aSurface.xy/uPage*2.0-1.0;
              gl_Position=vec4(clip.x,-clip.y+depth,-depth,1.0-depth);
            }
        """
        private const val FRAGMENT = """
            precision mediump float;
            uniform sampler2D uTex; uniform sampler2D uBack; uniform float uSpread; uniform mediump vec2 uPage;
            varying mediump vec2 vUv; varying mediump float vShade; varying mediump float vHeight;
            void main() {
              vec4 page=texture2D(uTex,vUv);
              float back=step(0.5,vShade);
              vec3 color=mix(page.rgb,mix(vec3(0.5),page.rgb,0.6),back);
              // A spread leaf's back is the facing column of the spread it lands on,
              // mirrored about the spine, so the landed leaf matches that page.
              if(uSpread>0.5 && back>0.5) { page=texture2D(uBack,vec2(1.0-vUv.x,vUv.y)); color=page.rgb; }
              color=mix(color,vec3(0.5),vShade-back);
              if(vHeight>10.0) {
                vec2 edge=min(vUv,1.0-vUv)*uPage/2.0;
                float border=clamp(1.0-min(edge.x,edge.y),0.0,1.0);
                color=mix(color,vec3(0.5),0.4*border);
              }
              // Paper is never see-through: a texture whose alpha is stale must not
              // composite the reader underneath, which reads as full-screen noise.
              gl_FragColor=vec4(color,1.0);
            }
        """
    }
}
