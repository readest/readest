package com.readest.native_bridge

import kotlin.math.PI
import kotlin.math.hypot

/**
 * [NativePaperMesh]'s single-column curl as a smooth surface, for the RuntimeShader.
 * The mesh rolls 64 bands of PI / 65 from the fold. Its hinges lie on a cylinder that
 * starts half a band past the fold, and its last band, the flap, stays tilted at
 * 64 * PI / 65 instead of lying flat.
 */
internal object CylindricalCurlMath {
    const val ROLL = (64 * PI / 65).toFloat()

    data class Params(
        val fold: Float,
        val nx: Float,
        val ny: Float,
        /** Rolled arc length: 64 bands. */
        val arcLen: Float,
        val radius: Float,
        /** Flat run past the fold before the cylinder: half a band. */
        val flat: Float,
    )

    fun params(width: Float, pose: Float, grabY: Float): Params {
        val w = width.toDouble()
        val p = pose.coerceIn(0f, 1f).toDouble()
        val slope = (0.2 - 2.0 * (grabY - 0.5)) * (1.0 - p)
        val norm = hypot(1.0, slope)
        val bend = w * 0.7
        val arcLen = bend / norm
        return Params(
            fold = (w - (w + bend) * p).toFloat(),
            nx = (1.0 / norm).toFloat(),
            ny = (slope / norm).toFloat(),
            arcLen = arcLen.toFloat(),
            radius = (arcLen / ROLL).toFloat(),
            flat = (arcLen / 128).toFloat(),
        )
    }
}
