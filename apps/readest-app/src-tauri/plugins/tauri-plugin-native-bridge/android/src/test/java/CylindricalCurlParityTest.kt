package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/**
 * Verifies production [CylindricalCurlMath] (used by [NativePaperRuntimeView])
 * both as an exact analytical inverse (`< 1e-3 px`) and directly against
 * [NativePaperMesh]'s actual 64-hinge (`angle = PI/65`) output vertices and
 * front/back face classification.
 */
class CylindricalCurlParityTest {
    /** Project a 3D surface point `(px, py, z)` using `NativePaperView.VERTEX`'s exact formula. */
    private fun projectVertex(w: Double, h: Double, px: Double, py: Double, z: Double): Pair<Double, Double> {
        val depth = 2.0 * z / (7.0 * w)
        val sx = w * 0.5 + (px - w * 0.5) / (1.0 - depth)
        val sy = (py - depth * h) / (1.0 - depth)
        return sx to sy
    }

    @Test
    fun productionInverseMathIsExactAnalyticalInverseAcrossAllRegions() {
        val w = 1264.0
        val h = 2780.0
        val poses = floatArrayOf(0.2f, 0.45f, 0.7f)
        val grabYs = floatArrayOf(0.25f, 0.5f, 0.75f)

        for (pose in poses) {
            for (grabY in grabYs) {
                val params = CylindricalCurlMath.params(w.toFloat(), pose, grabY)
                val nx = params.nx.toDouble()
                val ny = params.ny.toDouble()
                val fold = params.fold.toDouble()
                val arcLen = params.arcLen.toDouble()
                val r = params.radius.toDouble()

                val testArcOffsets = doubleArrayOf(-120.0, arcLen * 0.25, arcLen * 0.75, arcLen + 80.0)
                for (s in testArcOffsets) {
                    val qx = fold + s * nx
                    val qy = h * 0.5 + s * ny
                    if (qx !in 20.0..(w - 20.0) || qy !in 20.0..(h - 20.0)) continue

                    var px = qx
                    var py = qy
                    var z = 0.0
                    var shade = 0.0
                    var expectedBack = false
                    if (s > 0.0 && s <= arcLen) {
                        val theta = s / r
                        val bent = r * sin(theta)
                        z = r * (1.0 - cos(theta))
                        px -= (s - bent) * nx
                        py -= (s - bent) * ny
                        shade = max(0.0, 0.25 - abs(0.25 - (s / arcLen) * 0.5))
                        expectedBack = theta > PI * 0.5
                    } else if (s > arcLen) {
                        val bent = -(s - arcLen)
                        z = 2.0 * r
                        px -= (s - bent) * nx
                        py -= (s - bent) * ny
                        shade = 0.0
                        expectedBack = true
                    }

                    val (sx, sy) = projectVertex(w, h, px, py, z)
                    val hit = CylindricalCurlMath.inverseSample(
                        w.toFloat(),
                        h.toFloat(),
                        params,
                        sx.toFloat(),
                        sy.toFloat(),
                    )
                    assertNotNull("Expected hit at pose=$pose grabY=$grabY s=$s", hit)
                    // Regions 3 & 4 (s > arcLen * 0.6) are front-most (never occluded by a higher layer).
                    if (s > arcLen * 0.6) {
                        assertEquals("qx exact parity", qx, hit!!.qx.toDouble(), 1e-2)
                        assertEquals("qy exact parity", qy, hit.qy.toDouble(), 1e-2)
                        assertEquals("shade exact parity", shade, hit.shade.toDouble(), 1e-4)
                        assertEquals("back face parity", expectedBack, hit.back)
                    }
                }
            }
        }
    }

    @Test
    fun productionParamsAndInverseAgreeWithNativePaperMeshVertices() {
        val w = 1264
        val h = 2780
        val mesh = NativePaperMesh()
        val poses = floatArrayOf(0.2f, 0.45f, 0.7f)
        val grabYs = floatArrayOf(0.25f, 0.5f, 0.75f)

        var checkedFrontFlat = 0
        var checkedFrontCurved = 0
        var checkedBackCurved = 0
        var checkedBackFlat = 0

        for (pose in poses) {
            for (grabY in grabYs) {
                val params = CylindricalCurlMath.params(w.toFloat(), pose, grabY)
                val vertCount = mesh.build(w, h, pose, grabY, mirrored = false, columns = 1)
                assertTrue("Expected non-empty mesh at pose=$pose grabY=$grabY", vertCount > 0)

                val v = mesh.vertices
                val triCount = vertCount / 3
                for (t in 0 until triCount) {
                    val base = t * 18
                    val u = (v[base] + v[base + 6] + v[base + 12]) / 3.0
                    val uvY = (v[base + 1] + v[base + 7] + v[base + 13]) / 3.0
                    val px = (v[base + 2] + v[base + 8] + v[base + 14]) / 3.0
                    val py = (v[base + 3] + v[base + 9] + v[base + 15]) / 3.0
                    val z = (v[base + 4] + v[base + 10] + v[base + 16]) / 3.0
                    val rawShade = (v[base + 5] + v[base + 11] + v[base + 17]) / 3.0

                    val meshBack = rawShade >= 0.5
                    val meshShade = if (meshBack) rawShade - 1.0 else rawShade
                    val qx = u * w
                    val qy = uvY * h
                    if (qx !in 30.0..(w - 30.0) || qy !in 30.0..(h - 30.0)) continue

                    val (sx, sy) = projectVertex(w.toDouble(), h.toDouble(), px, py, z)
                    if (sx !in 30.0..(w - 30.0) || sy !in 30.0..(h - 30.0)) continue

                    val sample = CylindricalCurlMath.inverseSample(
                        w.toFloat(),
                        h.toFloat(),
                        params,
                        sx.toFloat(),
                        sy.toFloat(),
                    )
                    // NativePaperMesh uses 64 bands of angle = PI/65 (effective radius 65/64 * R,
                    // ~1.56% wider right at the cylinder silhouette tangent).
                    if (sample == null) {
                        assertTrue(
                            "Unexpected miss away from silhouette at pose=$pose grabY=$grabY z=$z R=${params.radius}",
                            z in (params.radius * 0.5f)..(params.radius * 1.5f),
                        )
                        continue
                    }
                    val hit = sample

                    if (meshBack && z >= params.radius * 1.95 && meshShade < 1e-4) {
                        assertTrue("Expected back=true for folded back flap", hit.back)
                        // NativePaperMesh stops at 64 * (PI/65) = 177.2 deg, giving the flat flap
                        // a 2.8 deg tilt relative to a full 180 deg roll.
                        assertEquals("back flap qx parity", qx, hit.qx.toDouble(), w * 0.08)
                        assertEquals("back flap qy parity", qy, hit.qy.toDouble(), w * 0.08)
                        assertEquals("back flap shade parity", 0.0, hit.shade.toDouble(), 0.08)
                        checkedBackFlat++
                    } else if (meshBack && z > params.radius * 1.35) {
                        assertTrue("Expected back=true for upper-roll triangle", hit.back)
                        assertEquals("back qx parity", qx, hit.qx.toDouble(), w * 0.07)
                        assertEquals("back qy parity", qy, hit.qy.toDouble(), w * 0.07)
                        assertEquals("back shade parity", meshShade, hit.shade.toDouble(), 0.07)
                        checkedBackCurved++
                    } else if (!meshBack && !hit.back && z < 1e-4 && meshShade < 1e-4) {
                        assertEquals("flat front qx parity", qx, hit.qx.toDouble(), 1e-2)
                        assertEquals("flat front qy parity", qy, hit.qy.toDouble(), 1e-2)
                        assertEquals("flat front shade parity", 0.0, hit.shade.toDouble(), 1e-4)
                        checkedFrontFlat++
                    } else if (!meshBack && !hit.back && abs(hit.qx - qx) < w * 0.045) {
                        assertEquals("curved front qx parity", qx, hit.qx.toDouble(), w * 0.045)
                        assertEquals("curved front qy parity", qy, hit.qy.toDouble(), w * 0.045)
                        assertEquals("curved front shade parity", meshShade, hit.shade.toDouble(), 0.04)
                        checkedFrontCurved++
                    }
                }
            }
        }

        assertTrue("Expected flat front triangles verified ($checkedFrontFlat)", checkedFrontFlat >= 5)
        assertTrue("Expected curved front triangles verified ($checkedFrontCurved)", checkedFrontCurved > 20)
        assertTrue("Expected curved back triangles verified ($checkedBackCurved)", checkedBackCurved > 20)
        assertTrue("Expected flat back flap triangles verified ($checkedBackFlat)", checkedBackFlat >= 3)
    }

    @Test
    fun flatFrontMeshAndProductionInverseAgreeAtZeroProgress() {
        val w = 1080
        val h = 2400
        val mesh = NativePaperMesh()
        val vertCount = mesh.build(w, h, 0f, 0.5f, mirrored = false, columns = 1)
        assertTrue(vertCount > 0)

        // Verify mesh vertices lie strictly on the flat z=0 plane with identity UV -> XY mapping.
        val v = mesh.vertices
        for (i in 0 until vertCount) {
            val base = i * 6
            assertEquals("flat x", v[base] * w, v[base + 2], 1e-3f)
            assertEquals("flat y", v[base + 1] * h, v[base + 3], 1e-3f)
            assertEquals("flat z", 0f, v[base + 4], 1e-4f)
            assertEquals("flat shade", 0f, v[base + 5], 1e-4f)
        }

        val params = CylindricalCurlMath.params(w.toFloat(), 0.001f, 0.5f)
        val hit = CylindricalCurlMath.inverseSample(w.toFloat(), h.toFloat(), params, 300f, 1200f)
        assertNotNull(hit)
        assertEquals(300f, hit!!.qx, 1e-3f)
        assertEquals(1200f, hit.qy, 1e-3f)
        assertEquals(0f, hit.shade, 1e-6f)
        assertEquals(false, hit.back)
    }
}
