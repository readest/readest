package com.readest.native_bridge

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Production cylindrical curl parameters and analytical perspective-inverse sampler
 * shared by [NativePaperRuntimeView] and JVM parity tests against [NativePaperMesh].
 */
internal object CylindricalCurlMath {
    data class Params(
        val fold: Float,
        val nx: Float,
        val ny: Float,
        val radius: Float,
        val arcLen: Float,
    )

    data class Sample(
        val qx: Float,
        val qy: Float,
        val shade: Float,
        val back: Boolean,
    )

    /** Match [NativePaperMesh] single-column cylindrical curl parameters 1:1. */
    fun params(width: Float, pose: Float, grabY: Float): Params {
        val w = width.toDouble()
        val p = pose.coerceIn(0f, 1f).toDouble()
        val slope = (0.2 - 2.0 * (grabY - 0.5)) * (1.0 - p)
        val norm = hypot(1.0, slope)
        val nx = (1.0 / norm).toFloat()
        val ny = (slope / norm).toFloat()
        val bend = w * 0.7
        val fold = (w - (w + bend) * p).toFloat()
        val arcLen = (bend / norm).toFloat()
        val radius = (arcLen / PI).toFloat()
        return Params(fold = fold, nx = nx, ny = ny, radius = radius, arcLen = arcLen)
    }

    /**
     * Evaluate the front-most visible sheet hit at screen pixel `(sx, sy)` under
     * [NativePaperView]'s perspective camera (`k = 2 / (7 * w)`).
     *
     * Mirrors `CURL_AGSL_SHADER` in [NativePaperRuntimeView]:
     * - Lower cylinder root `zLo = (B - sqrt(disc)) / A` has `f'(zLo) < 0` (ray enters the
     *   outer front face, matching `NativePaperMesh` projected triangle winding `area > 0`).
     * - Upper cylinder root `zHi = (B + sqrt(disc)) / A` has `f'(zHi) > 0` (ray hits the
     *   inner back face, matching `NativePaperMesh` projected triangle winding `area < 0`).
     */
    fun inverseSample(
        width: Float,
        height: Float,
        params: Params,
        sx: Float,
        sy: Float,
    ): Sample? {
        val w = width.toDouble()
        val h = height.toDouble()
        val nx = params.nx.toDouble()
        val ny = params.ny.toDouble()
        val fold = params.fold.toDouble()
        val r = max(params.radius.toDouble(), 1e-4)
        val arcLen = max(params.arcLen.toDouble(), 1e-4)

        val k = 2.0 / (7.0 * max(w, 1.0))
        val vx = k * (w * 0.5 - sx)
        val vy = k * (h - sy)
        val d0 = (sx - fold) * nx + (sy - h * 0.5) * ny
        val vd = vx * nx + vy * ny

        // Region 4 (highest z = 2*R): flat folded back flap past the roll.
        val z4 = 2.0 * r
        val d4 = d0 + z4 * vd
        if (d4 <= 0.0) {
            val qx = sx + z4 * vx + nx * (arcLen - 2.0 * d4)
            val qy = sy + z4 * vy + ny * (arcLen - 2.0 * d4)
            if (qx in 0.0..w && qy in 0.0..h) {
                return Sample(qx.toFloat(), qy.toFloat(), 0f, back = true)
            }
        }

        // Regions 3 & 2: cylindrical roll, upper root (back-facing, closer) before lower root (front-facing).
        val a = 1.0 + vd * vd
        val b = r - d0 * vd
        val disc = b * b - a * d0 * d0
        if (disc >= 0.0) {
            val sq = sqrt(disc)
            val zHi = (b + sq) / a
            val dHi = d0 + zHi * vd
            if (zHi in 0.0..(2.0 * r) && dHi >= 0.0) {
                val thetaHi = atan2(dHi, r - zHi)
                val sHi = r * thetaHi
                val qx = sx + zHi * vx + nx * (sHi - dHi)
                val qy = sy + zHi * vy + ny * (sHi - dHi)
                if (qx in 0.0..w && qy in 0.0..h) {
                    val shade = max(0.0, 0.25 - abs(0.25 - (sHi / arcLen).coerceIn(0.0, 1.0) * 0.5))
                    return Sample(qx.toFloat(), qy.toFloat(), shade.toFloat(), back = true)
                }
            }

            val zLo = (b - sq) / a
            val dLo = d0 + zLo * vd
            if (zLo in 0.0..(2.0 * r) && dLo >= 0.0) {
                val thetaLo = atan2(dLo, r - zLo)
                val sLo = r * thetaLo
                val qx = sx + zLo * vx + nx * (sLo - dLo)
                val qy = sy + zLo * vy + ny * (sLo - dLo)
                if (qx in 0.0..w && qy in 0.0..h) {
                    val shade = max(0.0, 0.25 - abs(0.25 - (sLo / arcLen).coerceIn(0.0, 1.0) * 0.5))
                    return Sample(qx.toFloat(), qy.toFloat(), shade.toFloat(), back = false)
                }
            }
        }

        // Region 1: flat front sheet before the fold (z = 0).
        if (d0 <= 0.0 && sx in 0.0f..width && sy in 0.0f..height) {
            return Sample(sx, sy, 0f, back = false)
        }
        return null
    }
}
