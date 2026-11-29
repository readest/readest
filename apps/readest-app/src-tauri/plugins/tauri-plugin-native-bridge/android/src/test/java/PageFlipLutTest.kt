package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.exp

class PageFlipLutTest {
    private data class ReferenceSample(
        val r: Float,
        val g: Float,
        val b: Float
    )

    private fun referenceColumn(frame: FloatArray, bookX: Float): ReferenceSample {
        val runsOffset = PageFlipModel.POINTS * 4
        val shadowOffset = runsOffset + PageFlipModel.RUNS * 4
        var bestMaterial = 0f
        var bestShade = 1f
        var bestDepth = -100000f
        var bestFront = false

        for (r in 0 until PageFlipModel.RUNS) {
            val ro = runsOffset + r * 4
            if (frame[ro + 3] < 0.5f) continue
            var low = frame[ro].toInt()
            var high = frame[ro + 1].toInt()
            val dir = frame[ro + 2]
            val lowX = frame[low * 4]
            val highX = frame[high * 4]
            if (bookX < minOf(lowX, highX) || bookX > maxOf(lowX, highX)) continue
            repeat(7) {
                if (high - low > 1) {
                    val mid = (low + high) / 2
                    val midX = frame[mid * 4]
                    if (if (dir > 0f) midX <= bookX else midX >= bookX) low = mid else high = mid
                }
            }
            val bx = frame[low * 4]
            val by = frame[low * 4 + 1]
            val bw = frame[low * 4 + 3]
            val ax = frame[high * 4]
            val ay = frame[high * 4 + 1]
            val aw = frame[high * 4 + 3]
            val dx = ax - bx
            if (abs(dx) < 1e-6f) continue
            val t = ((bookX - bx) / dx).coerceIn(0f, 1f)
            val pa = PageFlipLut.pscale(by)
            val pb = PageFlipLut.pscale(ay)
            val denom = (1f - t) * pa + t * pb
            val progress = if (denom <= 1e-6f) t else t * pb / denom
            val depth = by + (ay - by) * progress
            if (depth > bestDepth) {
                val nz = abs(bw + (aw - bw) * progress)
                val front = dx > 0f
                val deform = 1f - nz
                val shade = deform * 0.16f + (if (front) 0f else deform * 0.055f)
                bestMaterial = (low + progress) / 64f
                bestShade = 1f - minOf(0.2f, shade)
                bestDepth = depth
                bestFront = front
            }
        }

        if (bestDepth < -99999f) {
            val sx = frame[shadowOffset]
            val sw = frame[shadowOffset + 1]
            val ss = frame[shadowOffset + 2]
            val dist = (bookX - sx) / maxOf(0.035f, sw)
            val cast = exp(-dist * dist * 2.4f) * ss
            val spine = exp(-abs(bookX) * 44f) * minOf(0.07f, ss * 0.32f)
            val alpha = (cast + spine).coerceIn(0f, 0.42f)
            return ReferenceSample(0f, 1f - alpha, PageFlipLut.MODE_BASE)
        }
        if (!bestFront) {
            return ReferenceSample(0f, bestShade, PageFlipLut.MODE_BACK)
        }
        return ReferenceSample(
            bestMaterial.coerceIn(0f, 1f),
            bestShade,
            (1f / PageFlipLut.pscale(bestDepth)).coerceIn(0.66f, 1f)
        )
    }

    @Test
    fun floatToHalfRoundTripIsAccurateOverUnitInterval() {
        val keyValues = floatArrayOf(0f, 0.0001f, 0.25f, 0.5f, 1f / 1.34f, 0.8f, 1f)
        for (v in keyValues) {
            val decoded = PageFlipLut.halfToFloat(PageFlipLut.floatToHalf(v))
            assertEquals("Mismatch at $v", v, decoded, 1e-3f)
        }
        for (step in 0..1000) {
            val v = step / 1000f
            val decoded = PageFlipLut.halfToFloat(PageFlipLut.floatToHalf(v))
            assertEquals("Sweep mismatch at $v", v, decoded, 1e-3f)
        }
    }

    @Test
    fun flatRestingSheetEncodesFrontFacingIdentityAcrossAllColumns() {
        val model = PageFlipModel()
        val frame = FloatArray(PageFlipModel.FRAME_SIZE)
        assertTrue(model.frame(frame, backward = false))

        val shorts = ShortArray(PageFlipLut.LUT_WIDTH * 4)
        PageFlipLut.fill(frame, shorts)

        for (i in 0 until PageFlipLut.LUT_WIDTH) {
            val o = i * 4
            val r = PageFlipLut.halfToFloat(shorts[o])
            val g = PageFlipLut.halfToFloat(shorts[o + 1])
            val b = PageFlipLut.halfToFloat(shorts[o + 2])
            val a = PageFlipLut.halfToFloat(shorts[o + 3])
            val expectedX = (i + 0.5f) / PageFlipLut.LUT_WIDTH
            assertTrue("Expected front column at $i, got b=$b", b >= 0.65f)
            assertEquals(expectedX, r, 0.002f)
            assertEquals(1f, g, 0.002f)
            assertEquals(1f, b, 0.002f)
            assertEquals(1f, a, 1e-4f)
        }
    }

    @Test
    fun offPageBackwardPoseEncodesExposedBaseWithoutShadow() {
        val model = PageFlipModel()
        val frame = FloatArray(PageFlipModel.FRAME_SIZE)
        model.frame(frame, backward = true)

        val shorts = ShortArray(PageFlipLut.LUT_WIDTH * 4)
        PageFlipLut.fill(frame, shorts)

        for (i in 0 until PageFlipLut.LUT_WIDTH) {
            val o = i * 4
            val r = PageFlipLut.halfToFloat(shorts[o])
            val g = PageFlipLut.halfToFloat(shorts[o + 1])
            val b = PageFlipLut.halfToFloat(shorts[o + 2])
            val a = PageFlipLut.halfToFloat(shorts[o + 3])
            assertTrue("Expected base column at $i, got b=$b", b < 0.25f)
            assertEquals(0f, r, 1e-4f)
            assertEquals(1f, g, 0.002f)
            assertEquals(1f, a, 1e-4f)
        }
    }

    @Test
    fun midTurnPoseMatchesReferenceAndIncludesFrontBackAndShadowedBase() {
        val frame = FloatArray(PageFlipModel.FRAME_SIZE)
        val shorts = ShortArray(PageFlipLut.LUT_WIDTH * 4)

        var sawFront = false
        var sawBack = false
        var sawShadowedBase = false

        for (backward in listOf(false, true)) {
            val model = PageFlipModel()
            model.beginDrag(0.9, 0.5, 0.0)
            model.moveDrag(-0.2, 0.5, 0.1)
            model.release(commit = true, time = 0.1)

            var tick = 0
            while (model.advance(1.0 / 120.0) && tick < 600) {
                tick++
                if (!model.frame(frame, backward = backward)) continue
                if (tick % 3 != 0) continue

                PageFlipLut.fill(frame, shorts)
                for (i in 0 until PageFlipLut.LUT_WIDTH) {
                    val o = i * 4
                    val r = PageFlipLut.halfToFloat(shorts[o])
                    val g = PageFlipLut.halfToFloat(shorts[o + 1])
                    val b = PageFlipLut.halfToFloat(shorts[o + 2])
                    val a = PageFlipLut.halfToFloat(shorts[o + 3])
                    val bookX = (i + 0.5f) / PageFlipLut.LUT_WIDTH
                    val ref = referenceColumn(frame, bookX)

                    assertEquals("R mismatch backward=$backward tick=$tick col=$i", ref.r, r, 0.002f)
                    assertEquals("G mismatch backward=$backward tick=$tick col=$i", ref.g, g, 0.002f)
                    assertEquals("B mismatch backward=$backward tick=$tick col=$i", ref.b, b, 0.002f)
                    assertEquals(1f, a, 1e-4f)

                    when {
                        b < 0.25f -> if (g < 0.99f) sawShadowedBase = true
                        b < 0.65f -> sawBack = true
                        else -> sawFront = true
                    }
                }
            }
        }

        assertTrue("Expected front columns during turn", sawFront)
        assertTrue("Expected back-face columns during turn", sawBack)
        assertTrue("Expected shadowed base columns during turn", sawShadowedBase)
    }
}
