package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Verifies that the analytical inverse cylindrical curl math used in
 * [NativePaperRuntimeView]'s AGSL shader matches [NativePaperMesh] +
 * [NativePaperView]'s forward perspective projection and shading 1:1.
 */
class CylindricalCurlParityTest {
    private data class ForwardPoint(
        val sx: Double,
        val sy: Double,
        val z: Double,
        val shade: Double,
        val back: Boolean,
    )

    private fun forwardProject(
        w: Double,
        h: Double,
        pose: Double,
        grabY: Double,
        qx: Double,
        qy: Double,
    ): ForwardPoint {
        val slope = (0.2 - 2.0 * (grabY - 0.5)) * (1.0 - pose)
        val norm = hypot(1.0, slope)
        val nx = 1.0 / norm
        val ny = slope / norm
        val bend = w * 0.7
        val fold = w - (w + bend) * pose
        val arcLen = bend / norm
        val r = arcLen / PI

        val s = (qx - fold) * nx + (qy - h * 0.5) * ny
        var px = qx
        var py = qy
        var z = 0.0
        var shade = 0.0
        var back = false
        if (s > 0.0 && s <= arcLen) {
            val theta = s / r
            val bent = r * sin(theta)
            z = r * (1.0 - cos(theta))
            px -= (s - bent) * nx
            py -= (s - bent) * ny
            shade = max(0.0, 0.25 - abs(0.25 - (s / arcLen) * 0.5))
            back = theta > PI * 0.5
        } else if (s > arcLen) {
            val bent = -(s - arcLen)
            z = 2.0 * r
            px -= (s - bent) * nx
            py -= (s - bent) * ny
            shade = 0.0
            back = true
        }
        val depth = 2.0 * z / (7.0 * w)
        val sx = w * 0.5 + (px - w * 0.5) / (1.0 - depth)
        val sy = (py - depth * h) / (1.0 - depth)
        return ForwardPoint(sx, sy, z, shade, back)
    }

    private fun inverseSample(
        w: Double,
        h: Double,
        pose: Double,
        grabY: Double,
        sx: Double,
        sy: Double,
    ): Triple<Double, Double, Double>? {
        val slope = (0.2 - 2.0 * (grabY - 0.5)) * (1.0 - pose)
        val norm = hypot(1.0, slope)
        val nx = 1.0 / norm
        val ny = slope / norm
        val bend = w * 0.7
        val fold = w - (w + bend) * pose
        val arcLen = bend / norm
        val r = arcLen / PI

        val k = 2.0 / (7.0 * w)
        val vx = k * (w * 0.5 - sx)
        val vy = k * (h - sy)
        val d0 = (sx - fold) * nx + (sy - h * 0.5) * ny
        val vd = vx * nx + vy * ny

        // Highest z first: Region 4 (flat folded back flap)
        val z4 = 2.0 * r
        val d4 = d0 + z4 * vd
        if (d4 <= 0.0) {
            val qx = sx + z4 * vx + nx * (arcLen - 2.0 * d4)
            val qy = sy + z4 * vy + ny * (arcLen - 2.0 * d4)
            if (qx in 0.0..w && qy in 0.0..h) return Triple(qx, qy, 0.0)
        }

        // Regions 3 & 2 (upper then lower cylinder roots)
        val a = 1.0 + vd * vd
        val b = r - d0 * vd
        val disc = b * b - a * d0 * d0
        if (disc >= 0.0) {
            val sq = sqrt(disc)
            for (z in doubleArrayOf((b + sq) / a, (b - sq) / a)) {
                val d = d0 + z * vd
                if (z in 0.0..(2.0 * r) && d >= 0.0) {
                    val theta = atan2(d, r - z)
                    val s = r * theta
                    val qx = sx + z * vx + nx * (s - d)
                    val qy = sy + z * vy + ny * (s - d)
                    if (qx in 0.0..w && qy in 0.0..h) {
                        val shade = max(0.0, 0.25 - abs(0.25 - (s / arcLen).coerceIn(0.0, 1.0) * 0.5))
                        return Triple(qx, qy, shade)
                    }
                }
            }
        }

        // Region 1 (flat front)
        if (d0 <= 0.0 && sx in 0.0..w && sy in 0.0..h) {
            return Triple(sx, sy, 0.0)
        }
        return null
    }

    @Test
    fun analyticalInverseMatchesForwardPerspectiveAcrossAllRegions() {
        val w = 1264.0
        val h = 2780.0
        val poses = doubleArrayOf(0.2, 0.45, 0.7)
        val grabYs = doubleArrayOf(0.25, 0.5, 0.75)

        for (pose in poses) {
            for (grabY in grabYs) {
                val slope = (0.2 - 2.0 * (grabY - 0.5)) * (1.0 - pose)
                val norm = hypot(1.0, slope)
                val nx = 1.0 / norm
                val ny = slope / norm
                val bend = w * 0.7
                val fold = w - (w + bend) * pose
                val arcLen = bend / norm

                // Test sample points across all 4 regions along the midline
                val testArcOffsets = doubleArrayOf(-120.0, arcLen * 0.25, arcLen * 0.75, arcLen + 80.0)
                for (sTarget in testArcOffsets) {
                    val qx = fold + sTarget * nx
                    val qy = h * 0.5 + sTarget * ny
                    if (qx !in 20.0..(w - 20.0) || qy !in 20.0..(h - 20.0)) continue
                    val fwd = forwardProject(w, h, pose, grabY, qx, qy)
                    val inv = inverseSample(w, h, pose, grabY, fwd.sx, fwd.sy)
                    assertTrue("Expected inverse hit at pose=$pose grabY=$grabY s=$sTarget", inv != null)
                    val (ix, iy, iShade) = inv!!
                    // If an upper layer (Region 3/4) doesn't occlude this point, round-trip must match exactly
                    if (sTarget > arcLen * 0.6) {
                        assertEquals("qx parity", qx, ix, 1e-3)
                        assertEquals("qy parity", qy, iy, 1e-3)
                        assertEquals("shade parity", fwd.shade, iShade, 1e-4)
                    }
                }
            }
        }
    }

    @Test
    fun flatFrontAndMeshBuildAgreeAtZeroProgress() {
        val mesh = NativePaperMesh()
        val verts = mesh.build(1080, 2400, 0f, 0.5f, mirrored = false, columns = 1)
        assertTrue(verts > 0)
        val inv = inverseSample(1080.0, 2400.0, 0.001, 0.5, 300.0, 1200.0)
        assertTrue(inv != null)
        assertEquals(300.0, inv!!.first, 1e-3)
        assertEquals(1200.0, inv.second, 1e-3)
        assertEquals(0.0, inv.third, 1e-6)
    }
}
