package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PageSlideTest {
    // Span, release speed, duration, then the easing at 0.1, 0.3, 0.5 and 0.8, as
    // `#playTo` in capturedTurn.ts computes them, so a slide settles alike in both.
    @Test fun settlesLikeTheBrowserSlide() {
        val reference = """
            1, 0, 450.000, 0.02000, 0.18000, 0.50000, 0.92000
            0.6, 0.2, 270.000, 0.02000, 0.18000, 0.50000, 0.92000
            1, 0.6, 300.000, 0.06183, 0.25950, 0.56250, 0.93200
            0.7, 1, 157.500, 0.10367, 0.33900, 0.62500, 0.94400
            0.3, 5, 90.000, 0.10367, 0.33900, 0.62500, 0.94400
            0.1, 1, 45.000, 0.10367, 0.33900, 0.62500, 0.94400
            0.4, -1, 180.000, 0.02000, 0.18000, 0.50000, 0.92000
        """.trim().lines().map { row -> row.split(",").map { it.trim().toFloat() } }
        for ((span, speed, duration, at1, at3, at5, at8) in reference.map(::Row)) {
            val boost = PageSlide.boost(speed)
            assertEquals("duration of $span at $speed", duration, PageSlide.duration(span, boost), 0.01f)
            for ((t, eased) in listOf(0f to 0f, 0.1f to at1, 0.3f to at3, 0.5f to at5, 0.8f to at8, 1f to 1f))
                assertEquals("ease at $t from $speed", eased, PageSlide.ease(t, boost), 1e-4f)
        }
    }

    private data class Row(val span: Float, val speed: Float, val duration: Float,
                           val at1: Float, val at3: Float, val at5: Float, val at8: Float) {
        constructor(v: List<Float>) : this(v[0], v[1], v[2], v[3], v[4], v[5], v[6])
    }

    @Test fun aNewTouchHurriesTheRestOfThePageWithoutAJump() {
        // 150 ms into a tapped slide, a finger comes down.
        val duration = PageSlide.duration(1f, 0f)
        var elapsed = 150f
        var before = PageSlide.ease(elapsed / duration, 0f)
        var frames = 0
        while (elapsed < duration) {
            elapsed += PageSlide.step(1000f / 60, duration, true); frames++
            val now = PageSlide.ease((elapsed / duration).coerceAtMost(1f), 0f)
            assertTrue("Moved ${now - before} of the page in a frame", now - before < 0.4f)
            before = now
        }
        assertTrue("Landed within 100 ms, in $frames frames", frames <= 6)
        assertEquals("Untouched", 16f, PageSlide.step(16f, duration, false), 0f)
        assertEquals("Never slower", 16f, PageSlide.step(16f, 45f, true), 0f)
    }

    @Test fun theShadowGoesWithTheLastOfThePage() {
        assertEquals(0.35f, PageSlide.shadowAlpha(1080, 80), 1e-6f)
        assertEquals(0.35f, PageSlide.shadowAlpha(80, 80), 1e-6f)
        assertEquals(0.175f, PageSlide.shadowAlpha(40, 80), 1e-6f)
        assertEquals(0f, PageSlide.shadowAlpha(0, 80), 0f)
    }
}
