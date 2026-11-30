package com.readest.native_bridge

import kotlin.math.abs
import kotlin.math.exp

/**
 * [NativePaperView]'s Page Flip fragment shader, solved once per pixel column for
 * the RuntimeShader, whose AGSL cannot index the profile with a computed index.
 * The fold is vertical, so every pixel in a column shows the same paper layer,
 * source x, shade, perspective scale and cast shadow.
 *
 * A `width x 2` RGBA_F16 table, sampled raw and nearest:
 * - row 0, base exposed: `(0, 1 - shadow, MODE_BASE, 1)`
 * - row 0, paper back: `(0, shade, MODE_BACK, 1)`
 * - row 0, front: `(material, shade, 1 / pscale, 1)`, with `1 / pscale` in `[0.746, 1]`
 * - row 1, front: `(material, 1 / pscale)` rounding error times [LOW_SCALE]; F16 alone
 *   would place the sheet up to half a pixel off on a 2560 px page.
 */
internal object PageFlipLut {
    const val MODE_BASE = 0.0f
    const val MODE_BACK = 0.5f
    const val LOW_SCALE = 2048f

    private const val HALF_ZERO: Short = 0x0000
    private const val HALF_ONE: Short = 0x3C00
    private val HALF_MODE_BACK: Short = floatToHalf(MODE_BACK)

    fun pscale(depth: Float): Float =
        minOf(1.34f, 4.0f / maxOf(0.001f, 4.0f - maxOf(0.0f, depth)))

    /** Fill [out] (`width * 2 * 4` halves) from a [PageFlipModel.frame]. */
    fun fill(frame: FloatArray, out: ShortArray, width: Int) {
        val runsOffset = PageFlipModel.POINTS * 4
        val shadowOffset = runsOffset + PageFlipModel.RUNS * 4
        val shadowX = frame[shadowOffset]
        val shadowWidth = frame[shadowOffset + 1]
        val shadowStrength = frame[shadowOffset + 2]

        for (i in 0 until width) {
            val bookX = (i + 0.5f) / width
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
                if (bookX < minOf(lowX, highX) || bookX > maxOf(lowX, highX)) continue
                for (step in 0 until 7) {
                    if (high - low > 1) {
                        val middle = (low + high) / 2
                        val middleX = frame[middle * 4]
                        if (if (dir > 0.0f) middleX <= bookX else middleX >= bookX) low = middle else high = middle
                    }
                }
                val beforeX = frame[low * 4]
                val afterX = frame[high * 4]
                val deltaX = afterX - beforeX
                if (abs(deltaX) < 0.000001f) continue
                val t = ((bookX - beforeX) / deltaX).coerceIn(0.0f, 1.0f)
                val beforeY = frame[low * 4 + 1]
                val afterY = frame[high * 4 + 1]
                val a = pscale(beforeY)
                val b = pscale(afterY)
                val d = (1.0f - t) * a + t * b
                val progress = if (d <= 0.000001f) t else t * b / d
                val depth = beforeY + (afterY - beforeY) * progress
                if (depth > bestDepth) {
                    val beforeW = frame[low * 4 + 3]
                    val normalZ = abs(beforeW + (frame[high * 4 + 3] - beforeW) * progress)
                    val frontFacing = deltaX > 0.0f
                    val deformation = 1.0f - normalZ
                    val shade = deformation * 0.16f + (if (frontFacing) 0.0f else deformation * 0.055f)
                    bestMaterial = (low + progress) / 64.0f
                    bestShade = 1.0f - minOf(0.2f, shade)
                    bestDepth = depth
                    bestFrontFacing = frontFacing
                }
            }

            val o = i * 4
            val lo = (width + i) * 4
            out[lo] = HALF_ZERO; out[lo + 1] = HALF_ZERO; out[lo + 2] = HALF_ZERO; out[lo + 3] = HALF_ONE
            out[o + 3] = HALF_ONE
            if (bestDepth < -99999.0f) {
                val distFromRoll = (bookX - shadowX) / maxOf(0.035f, shadowWidth)
                val castShadow = exp(-distFromRoll * distFromRoll * 2.4f) * shadowStrength
                val spineShadow = exp(-abs(bookX) * 44.0f) * minOf(0.07f, shadowStrength * 0.32f)
                out[o] = HALF_ZERO
                out[o + 1] = floatToHalf(1.0f - (castShadow + spineShadow).coerceIn(0.0f, 0.42f))
                out[o + 2] = HALF_ZERO
            } else if (!bestFrontFacing) {
                out[o] = HALF_ZERO
                out[o + 1] = floatToHalf(bestShade)
                out[o + 2] = HALF_MODE_BACK
            } else {
                val scale = 1.0f / pscale(bestDepth)
                val material = floatToHalf(bestMaterial)
                val scaleHigh = floatToHalf(scale)
                out[o] = material
                out[o + 1] = floatToHalf(bestShade)
                out[o + 2] = scaleHigh
                out[lo] = floatToHalf((bestMaterial - halfToFloat(material)) * LOW_SCALE)
                out[lo + 1] = floatToHalf((scale - halfToFloat(scaleHigh)) * LOW_SCALE)
            }
        }
    }

    /** IEEE-754 binary32 to binary16 bits, rounding to nearest even (JVM tests have no android.util.Half). */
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
        if (exponent >= 0x1F) return (sign or 0x7C00).toShort()
        if (exponent <= 0) {
            if (exponent < -10) return sign.toShort()
            mantissa = mantissa or 0x0080_0000
            val shift = 14 - exponent
            var halfMant = mantissa ushr shift
            val remainder = mantissa and ((1 shl shift) - 1)
            val halfway = 1 shl (shift - 1)
            if (remainder > halfway || (remainder == halfway && (halfMant and 1) != 0)) halfMant++
            return (sign or halfMant).toShort()
        }
        var rounded = (exponent shl 10) or (mantissa ushr 13)
        val roundBit = mantissa and 0x1FFF
        if (roundBit > 0x1000 || (roundBit == 0x1000 && (rounded and 1) != 0)) rounded++
        return (sign or rounded).toShort()
    }

    /** IEEE-754 binary16 bits to binary32. */
    fun halfToFloat(bits: Short): Float {
        val h = bits.toInt() and 0xFFFF
        val sign = (h and 0x8000) shl 16
        val exp = (h ushr 10) and 0x1F
        val mant = h and 0x03FF
        val fBits = when (exp) {
            0 -> if (mant == 0) sign else {
                var e = 0
                var m = mant
                while ((m and 0x0400) == 0) { m = m shl 1; e-- }
                sign or ((127 - 15 + 1 + e) shl 23) or ((m and 0x03FF) shl 13)
            }
            0x1F -> sign or 0x7F80_0000 or (mant shl 13)
            else -> sign or ((exp + (127 - 15)) shl 23) or (mant shl 13)
        }
        return Float.fromBits(fBits)
    }
}
