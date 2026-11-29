package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/**
 * [PageFlipLut] must hold what NativePaperView's FLIP_FRAGMENT and SHADOW_FRAGMENT
 * compute per pixel. The oracle finds each column's nearest paper by trying every
 * profile segment, instead of the shader's binary search over its runs.
 */
class PageFlipLutTest {
    private class Column(val mode: Float, val shade: Float, val material: Float, val scale: Float)

    private fun fragment(frame: FloatArray, bookX: Float): Column {
        var best: Column? = null
        var bestDepth = -100000f
        for (segment in 0 until PageFlipModel.POINTS - 1) {
            val bx = frame[segment * 4]; val ax = frame[(segment + 1) * 4]
            if (bookX < min(bx, ax) || bookX > max(bx, ax) || abs(ax - bx) < 1e-6f) continue
            val t = ((bookX - bx) / (ax - bx)).coerceIn(0f, 1f)
            val pa = PageFlipLut.pscale(frame[segment * 4 + 1]); val pb = PageFlipLut.pscale(frame[(segment + 1) * 4 + 1])
            val d = (1 - t) * pa + t * pb
            val progress = if (d <= 1e-6f) t else t * pb / d
            val depth = frame[segment * 4 + 1] + (frame[(segment + 1) * 4 + 1] - frame[segment * 4 + 1]) * progress
            if (depth <= bestDepth) continue
            val normalZ = abs(frame[segment * 4 + 3] + (frame[(segment + 1) * 4 + 3] - frame[segment * 4 + 3]) * progress)
            val front = ax > bx
            val shade = 1 - min(0.2f, (1 - normalZ) * 0.16f + if (front) 0f else (1 - normalZ) * 0.055f)
            best = if (front) Column(1f, shade, (segment + progress) / 64f, 1 / PageFlipLut.pscale(depth))
                else Column(PageFlipLut.MODE_BACK, shade, 0f, 0f)
            bestDepth = depth
        }
        if (best != null) return best
        val shadow = PageFlipModel.POINTS * 4 + PageFlipModel.RUNS * 4
        val distance = (bookX - frame[shadow]) / max(0.035f, frame[shadow + 1])
        val alpha = (exp(-distance * distance * 2.4f) * frame[shadow + 2] +
            exp(-abs(bookX) * 44f) * min(0.07f, frame[shadow + 2] * 0.32f)).coerceIn(0f, 0.42f)
        return Column(PageFlipLut.MODE_BASE, 1 - alpha, 0f, 0f)
    }

    /** Decode one column as FLIP_SHADER reads it. */
    private fun table(halves: ShortArray, width: Int, i: Int): Column {
        fun at(index: Int) = PageFlipLut.halfToFloat(halves[index])
        val o = i * 4; val lo = (width + i) * 4
        val b = at(o + 2)
        return when {
            b < 0.25f -> Column(PageFlipLut.MODE_BASE, at(o + 1), 0f, 0f)
            b < 0.65f -> Column(PageFlipLut.MODE_BACK, at(o + 1), 0f, 0f)
            else -> Column(1f, at(o + 1), at(o) + at(lo) / PageFlipLut.LOW_SCALE, b + at(lo + 1) / PageFlipLut.LOW_SCALE)
        }
    }

    /** Runs the shader's binary search can resolve: each run screen-monotonic. */
    private fun monotonicRuns(frame: FloatArray): Boolean {
        val runs = PageFlipModel.POINTS * 4
        for (r in 0 until PageFlipModel.RUNS) {
            val o = runs + r * 4
            if (frame[o + 3] < 0.5f) continue
            for (s in frame[o].toInt() until frame[o + 1].toInt()) {
                val delta = frame[(s + 1) * 4] - frame[s * 4]
                if (abs(delta) >= 1e-6f && delta * frame[o + 2] < 0) return false
            }
        }
        return true
    }

    private fun assertColumns(frame: FloatArray, width: Int, label: String) {
        val halves = ShortArray(width * 2 * 4)
        PageFlipLut.fill(frame, halves, width)
        for (i in 0 until width) {
            val expected = fragment(frame, (i + 0.5f) / width)
            val actual = table(halves, width, i)
            val where = "$label column $i of $width"
            assertEquals("layer $where", expected.mode, actual.mode, 0f)
            assertEquals("shade $where", expected.shade, actual.shade, 0.001f)
            // Within a hundredth of a pixel: F16 alone is off by up to half a pixel here.
            assertEquals("sheet x $where", expected.material * width, actual.material * width, 0.01f)
            assertEquals("sheet scale $where", expected.scale, actual.scale, 1e-5f)
        }
    }

    @Test
    fun aRestingSheetMapsEveryPixelColumnOntoItself() {
        val frame = FloatArray(PageFlipModel.FRAME_SIZE)
        assertTrue(PageFlipModel().frame(frame, backward = false))
        for (width in intArrayOf(1080, 1264, 1600, 2560)) assertColumns(frame, width, "resting")
    }

    @Test
    fun aTurningSheetMatchesTheFlipFragmentInEveryColumn() {
        var checked = 0
        var front = 0; var back = 0; var shadowed = 0
        val frame = FloatArray(PageFlipModel.FRAME_SIZE)
        fun check(label: String) {
            assertColumns(frame, 1264, label)
            checked++
            for (i in 0 until 1264) {
                val c = fragment(frame, (i + 0.5f) / 1264)
                when (c.mode) { 1f -> front++; PageFlipLut.MODE_BACK -> back++; else -> if (c.shade < 0.99f) shadowed++ }
            }
        }
        // As NativePaperTurn drives it: a finger dragging the sheet across, then its settle.
        for (backward in listOf(false, true)) for (grabY in doubleArrayOf(0.2, 0.5, 0.8)) {
            val model = PageFlipModel()
            var time = 0.0
            model.beginDrag(0.9, grabY, time)
            for (step in 1..18) {
                time += 1.0 / 60
                model.moveDrag(0.9 - step * 0.1, grabY, time)
                model.advance(1.0 / 60)
                if (model.frame(frame, backward) && monotonicRuns(frame)) check("drag backward=$backward grabY=$grabY step=$step")
            }
            model.release(commit = true, time = time)
            var tick = 0
            while (model.advance(1.0 / 120.0) && tick++ < 600) {
                if (model.frame(frame, backward) && monotonicRuns(frame)) check("settle backward=$backward grabY=$grabY tick=$tick")
            }
        }
        assertTrue("frames checked ($checked)", checked > 60)
        assertTrue("front columns seen", front > 0)
        assertTrue("back columns seen", back > 0)
        assertTrue("shadowed base columns seen", shadowed > 0)
    }

    @Test
    fun floatToHalfRoundTripIsAccurateOverUnitInterval() {
        for (step in 0..1000) {
            val v = step / 1000f
            assertEquals("at $v", v, PageFlipLut.halfToFloat(PageFlipLut.floatToHalf(v)), 1e-3f)
        }
    }
}
