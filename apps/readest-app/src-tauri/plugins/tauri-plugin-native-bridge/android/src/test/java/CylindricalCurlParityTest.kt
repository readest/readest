package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The RuntimeShader curl must draw what the GL surface draws. The oracle rasterizes
 * [NativePaperMesh]'s triangles as NativePaperView does (VERTEX's perspective,
 * perspective-correct attributes, nearest triangle wins); [shaderSample] is
 * CURL_SHADER's per-pixel inverse over [CylindricalCurlMath.params].
 */
class CylindricalCurlParityTest {
    /** Texture position (px), fold shade, and whether the page's back shows. */
    private class Hit(val x: Double, val y: Double, val shade: Double, val back: Boolean)

    private fun shaderSample(w: Double, h: Double, c: CylindricalCurlMath.Params, mirrored: Boolean, fx: Double, fy: Double): Hit? {
        val r = c.radius.toDouble(); val flat = c.flat.toDouble(); val arcLen = c.arcLen.toDouble()
        val nx = c.nx.toDouble(); val ny = c.ny.toDouble(); val roll = CylindricalCurlMath.ROLL.toDouble()
        val px = if (mirrored) w - fx else fx
        val k = 2.0 / (7.0 * w)
        val vx = k * (w / 2 - px); val vy = k * (h - fy)
        val d0 = (px - c.fold) * nx + (fy - h / 2) * ny
        val vd = vx * nx + vy * ny
        fun at(z: Double, s: Double, back: Boolean): Hit? {
            val d = d0 + z * vd
            val qx = px + z * vx + nx * (s - d); val qy = fy + z * vy + ny * (s - d)
            if (qx < 0 || qx > w || qy < 0 || qy > h) return null
            val shade = max(0.0, 0.25 - abs(0.25 - min(s / arcLen, 1.0) * 0.5))
            return Hit(if (mirrored) w - qx else qx, qy, shade, back)
        }
        val cs = cos(roll); val sn = sin(roll); val zEnd = r * (1 - cs)
        val t = (d0 + zEnd * vd - (flat + r * sn)) / (cs - sn * vd)
        if (t >= 0) at(zEnd + t * sn, flat + arcLen + t, true)?.let { return it }
        val d = d0 - flat; val a = 1 + vd * vd; val b = r - d * vd; val disc = b * b - a * d * d
        if (disc >= 0) {
            for ((z, back) in listOf((b + sqrt(disc)) / a to true, (b - sqrt(disc)) / a to false)) {
                val phi = atan2(d + z * vd, r - z)
                if (phi in 0.0..roll) at(z, flat + r * phi, back)?.let { return it }
            }
        }
        return if (d0 <= flat) at(0.0, d0, false)?.let { Hit(it.x, it.y, 0.0, false) } else null
    }

    private fun meshSample(v: FloatArray, count: Int, w: Double, h: Double, fx: Double, fy: Double): Hit? {
        var best: Hit? = null
        var bestZ = -1.0
        val sx = DoubleArray(3); val sy = DoubleArray(3); val iw = DoubleArray(3)
        for (t in 0 until count / 3) {
            val base = t * 18
            for (i in 0..2) {
                val o = base + i * 6
                val depth = 2.0 * v[o + 4] / (7.0 * w)
                sx[i] = w / 2 + (v[o + 2] - w / 2) / (1 - depth)
                sy[i] = (v[o + 3] - depth * h) / (1 - depth)
                iw[i] = 1 / (1 - depth)
            }
            if (fx < minOf(sx[0], sx[1], sx[2]) || fx > maxOf(sx[0], sx[1], sx[2]) ||
                fy < minOf(sy[0], sy[1], sy[2]) || fy > maxOf(sy[0], sy[1], sy[2])) continue
            val area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sy[1] - sy[0]) * (sx[2] - sx[0])
            if (abs(area) < 1e-9) continue
            val l1 = ((fx - sx[0]) * (sy[2] - sy[0]) - (fy - sy[0]) * (sx[2] - sx[0])) / area
            val l2 = ((sx[1] - sx[0]) * (fy - sy[0]) - (sy[1] - sy[0]) * (fx - sx[0])) / area
            val l0 = 1 - l1 - l2
            if (l0 < 0 || l1 < 0 || l2 < 0) continue
            val a0 = l0 * iw[0]; val a1 = l1 * iw[1]; val a2 = l2 * iw[2]; val sum = a0 + a1 + a2
            fun attr(k: Int) = (a0 * v[base + k] + a1 * v[base + 6 + k] + a2 * v[base + 12 + k]) / sum
            val z = attr(4)
            if (z > bestZ) {
                val raw = attr(5)
                val back = raw >= 0.5
                best = Hit(attr(0) * w, attr(1) * h, if (back) raw - 1 else raw, back)
                bestZ = z
            }
        }
        return best
    }

    @Test
    fun runtimeCurlDrawsWhatTheGlMeshDraws() {
        val w = 1264.0
        val h = 2780.0
        val mesh = NativePaperMesh()
        var compared = 0
        var outline = 0
        var flap = 0; var backRoll = 0; var frontRoll = 0
        for (mirrored in listOf(false, true)) for (pose in floatArrayOf(0.05f, 0.2f, 0.45f, 0.7f, 0.9f)) for (grabY in floatArrayOf(0.1f, 0.5f, 0.9f)) {
            val count = mesh.build(w.toInt(), h.toInt(), pose, grabY, mirrored, columns = 1)
            val c = CylindricalCurlMath.params(w.toFloat(), pose, grabY)
            fun shader(x: Double, y: Double) = shaderSample(w, h, c, mirrored, x, y)
            var fy = 6.5
            while (fy < h) {
                var fx = 6.5
                while (fx < w) {
                    val gl = meshSample(mesh.vertices, count, w, h, fx, fy)
                    val rt = shader(fx, fy)
                    // Both pixel samplers place an outline (page edge, roll silhouette, layer
                    // boundary) differently by up to a few pixels; compare only away from one.
                    val near = listOf(fx - 3 to fy, fx + 3 to fy, fx to fy - 3, fx to fy + 3).any { (x, y) ->
                        val n = shader(x, y)
                        (n == null) != (rt == null) || (n != null && rt != null && (n.back != rt.back || hypot(n.x - rt.x, n.y - rt.y) > 12))
                    }
                    if (near) outline++
                    else {
                        val where = "at ($fx, $fy) pose=$pose grabY=$grabY mirrored=$mirrored"
                        assertEquals("sheet covers the pixel $where", gl != null, rt != null)
                        if (gl != null && rt != null) {
                            val error = hypot(gl.x - rt.x, gl.y - rt.y)
                            assertTrue("texture position off by $error px $where", error < 0.5)
                            assertEquals("back face $where", gl.back, rt.back)
                            assertEquals("fold shade $where", gl.shade, rt.shade, 0.01)
                            compared++
                            when {
                                rt.back && rt.shade == 0.0 -> flap++
                                rt.back -> backRoll++
                                rt.shade > 0.0 -> frontRoll++
                            }
                        }
                    }
                    fx += 12
                }
                fy += 12
            }
        }
        assertTrue("outline pixels stay a small share ($outline of ${compared + outline})", outline < (compared + outline) / 20)
        assertTrue("the flap was compared ($flap)", flap > 1000)
        assertTrue("the roll's back was compared ($backRoll)", backRoll > 1000)
        assertTrue("the roll's front was compared ($frontRoll)", frontRoll > 1000)
    }
}
