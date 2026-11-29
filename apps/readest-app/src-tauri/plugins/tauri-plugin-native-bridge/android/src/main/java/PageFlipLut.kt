package com.readest.native_bridge

import kotlin.math.abs
import kotlin.math.exp

/**
 * CPU-computed 1D lookup table for [PageFlipModel] rendered on AGSL `RuntimeShader`.
 *
 * Because the fold in Page Flip is strictly vertical, every pixel in column `x`
 * shares the same visible paper layer, horizontal source coordinate, shading
 * factor, perspective scale, and cast shadow. Pre-solving those quantities once
 * per frame into a horizontal 1D strip avoids repeating 28 binary-search iterations
 * per screen pixel on the GPU.
 *
 * Layout per `RGBA_F16` texel (linear extended sRGB, `FILTER_MODE_NEAREST`, `A = 1.0`):
 * - Base exposed (`B < 0.25`): `R = 0`, `G = 1 - shadowAlpha`, `B = MODE_BASE (0.0)`.
 * - Paper back (`0.25 <= B < 0.65`): `R = 0`, `G = shade`, `B = MODE_BACK (0.5)`.
 * - Front sheet (`B >= 0.65`): `R = material`, `G = shade`, `B = invPscale` (`[0.746, 1.0]`).
 */
internal object PageFlipLut {
    const val LUT_WIDTH = 2048
    const val MODE_BASE = 0.0f
    const val MODE_BACK = 0.5f

    private const val HALF_ZERO: Short = 0x0000
    private const val HALF_ONE: Short = 0x3C00
    private val HALF_MODE_BASE: Short = floatToHalf(MODE_BASE)
    private val HALF_MODE_BACK: Short = floatToHalf(MODE_BACK)

    fun pscale(depth: Float): Float =
        minOf(1.34f, 4.0f / maxOf(0.001f, 4.0f - maxOf(0.0f, depth)))

    fun fill(frame: FloatArray, outShorts: ShortArray, width: Int = LUT_WIDTH) {
        val runsOffset = PageFlipModel.POINTS * 4
        val shadowOffset = runsOffset + PageFlipModel.RUNS * 4
        val shadowX = frame[shadowOffset]
        val shadowWidth = frame[shadowOffset + 1]
        val shadowStrength = frame[shadowOffset + 2]
        val shadowDenom = maxOf(0.035f, shadowWidth)
        val spineWeight = minOf(0.07f, shadowStrength * 0.32f)

        for (i in 0 until width) {
            val bookX = (i + 0.5f) / width.toFloat()

            var bestMaterial = 0.0f
            var bestShade = 1.0f
            var bestDepth = -100000.0f
            var bestFrontFacing = false

            for (r in 0 until PageFlipModel.RUNS) {
                val ro = runsOffset + r * 4
                if (frame[ro + 3] < 0.5f) continue
                var low = frame[ro].toInt()
                var high = frame[ro + 1].toInt()
                val dir = frame[ro + 2]
                val lowX = frame[low * 4]
                val highX = frame[high * 4]
                val minX = minOf(lowX, highX)
                val maxX = maxOf(lowX, highX)
                if (bookX < minX || bookX > maxX) continue

                for (step in 0 until 7) {
                    if (high - low > 1) {
                        val middle = (low + high) ushr 1
                        val middleX = frame[middle * 4]
                        if (if (dir > 0.0f) middleX <= bookX else middleX >= bookX) {
                            low = middle
                        } else {
                            high = middle
                        }
                    }
                }

                val beforeIdx = low * 4
                val afterIdx = high * 4
                val beforeX = frame[beforeIdx]
                val afterX = frame[afterIdx]
                val deltaX = afterX - beforeX
                if (abs(deltaX) < 0.000001f) continue

                val t = ((bookX - beforeX) / deltaX).coerceIn(0.0f, 1.0f)
                val beforeY = frame[beforeIdx + 1]
                val afterY = frame[afterIdx + 1]
                val a = pscale(beforeY)
                val b = pscale(afterY)
                val d = (1.0f - t) * a + t * b
                val progress = if (d <= 0.000001f) t else (t * b / d)
                val depth = beforeY + (afterY - beforeY) * progress
                if (depth > bestDepth) {
                    val beforeW = frame[beforeIdx + 3]
                    val afterW = frame[afterIdx + 3]
                    val normalZ = abs(beforeW + (afterW - beforeW) * progress)
                    val frontFacing = deltaX > 0.0f
                    val deformation = 1.0f - normalZ
                    val shade = deformation * 0.16f + (if (frontFacing) 0.0f else deformation * 0.055f)
                    bestMaterial = (low.toFloat() + progress) / 64.0f
                    bestShade = 1.0f - minOf(0.2f, shade)
                    bestDepth = depth
                    bestFrontFacing = frontFacing
                }
            }

            val outIdx = i * 4
            if (bestDepth < -99999.0f) {
                val distFromRoll = (bookX - shadowX) / shadowDenom
                val castShadow = exp(-distFromRoll * distFromRoll * 2.4f) * shadowStrength
                val spineShadow = exp(-abs(bookX) * 44.0f) * spineWeight
                val shadowAlpha = (castShadow + spineShadow).coerceIn(0.0f, 0.42f)
                outShorts[outIdx] = HALF_ZERO
                outShorts[outIdx + 1] = floatToHalf(1.0f - shadowAlpha)
                outShorts[outIdx + 2] = HALF_MODE_BASE
                outShorts[outIdx + 3] = HALF_ONE
            } else if (!bestFrontFacing) {
                outShorts[outIdx] = HALF_ZERO
                outShorts[outIdx + 1] = floatToHalf(bestShade)
                outShorts[outIdx + 2] = HALF_MODE_BACK
                outShorts[outIdx + 3] = HALF_ONE
            } else {
                val invPscale = (1.0f / pscale(bestDepth)).coerceIn(0.66f, 1.0f)
                outShorts[outIdx] = floatToHalf(bestMaterial.coerceIn(0.0f, 1.0f))
                outShorts[outIdx + 1] = floatToHalf(bestShade)
                outShorts[outIdx + 2] = floatToHalf(invPscale)
                outShorts[outIdx + 3] = HALF_ONE
            }
        }
    }

    /** Convert IEEE-754 binary32 float to binary16 half-float bits (no Android runtime dependency). */
    fun floatToHalf(value: Float): Short {
        val bits = value.toRawBits()
        val sign = (bits ushr 16) and 0x8000
        val absBits = bits and 0x7FFF_FFFF
        if (absBits >= 0x7F80_0000) {
            val nanPayload = if (absBits > 0x7F80_0000) 0x0200 or ((absBits ushr 13) and 0x01FF) else 0
            return (sign or 0x7C00 or nanPayload).toShort()
        }
        val exponent = (absBits ushr 23) - 127 + 15
        var mantissa = absBits and 0x007F_FFFF
        if (exponent >= 0x1F) {
            return (sign or 0x7C00).toShort()
        }
        if (exponent <= 0) {
            if (exponent < -10) return sign.toShort()
            mantissa = mantissa or 0x0080_0000
            val shift = 14 - exponent
            var halfMant = mantissa ushr shift
            val remainder = mantissa and ((1 shl shift) - 1)
            val halfway = 1 shl (shift - 1)
            if (remainder > halfway || (remainder == halfway && (halfMant and 1) != 0)) {
                halfMant++
            }
            return (sign or halfMant).toShort()
        }
        var rounded = (exponent shl 10) or (mantissa ushr 13)
        val roundBit = mantissa and 0x1FFF
        if (roundBit > 0x1000 || (roundBit == 0x1000 && (rounded and 1) != 0)) {
            rounded++
        }
        return (sign or rounded).toShort()
    }

    /** Convert IEEE-754 binary16 half-float bits back to binary32 float. */
    fun halfToFloat(bits: Short): Float {
        val h = bits.toInt() and 0xFFFF
        val sign = (h and 0x8000) shl 16
        val exp = (h ushr 10) and 0x1F
        val mant = h and 0x03FF
        val fBits = when (exp) {
            0 -> {
                if (mant == 0) {
                    sign
                } else {
                    var e = 0
                    var m = mant
                    while ((m and 0x0400) == 0) {
                        m = m shl 1
                        e--
                    }
                    m = m and 0x03FF
                    val fExp = (127 - 15 + 1 + e) shl 23
                    sign or fExp or (m shl 13)
                }
            }
            0x1F -> sign or 0x7F80_0000 or (mant shl 13)
            else -> sign or ((exp + (127 - 15)) shl 23) or (mant shl 13)
        }
        return Float.fromBits(fBits)
    }
}
