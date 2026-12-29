package com.readest.native_bridge

/**
 * Slide's look and settle: the leaving page moves off the page beneath it, casting
 * a shadow at its trailing edge. The Kotlin twin of the browser's `pageSlide.ts`
 * and of `RELEASE_SETTLE_CONFIG.slide` in `capturedTurn.ts`, and of the iOS `PageSlide.swift`.
 */
internal object PageSlide {
    const val SHADOW_DP = 28f
    private const val SHADOW_ALPHA = 0.35f

    /**
     * How dark the shadow is at the page's edge, with [remaining] pixels of the page
     * still to leave. It fades with the last of them: the landed frame stays up until
     * the live page is ready, and must look like it.
     */
    fun shadowAlpha(remaining: Int, shadowWidth: Int) =
        SHADOW_ALPHA * (remaining.toFloat() / shadowWidth).coerceIn(0f, 1f)

    /** 0 for a page let go of at rest, up to 1 for a flick. [speed] is in dp/ms toward where the page settles. */
    fun boost(speed: Float) = ((speed - 0.2f) / 0.8f).coerceIn(0f, 1f)

    /** Milliseconds to settle over [span] page widths. */
    fun duration(span: Float, boost: Float): Float {
        val rest = 450f * span
        return if (boost > 0f) maxOf(minOf(90f, rest), rest / (1 + boost)) else rest
    }

    /** How far [ms] take a settle of [duration]. [hurried] by a new touch, one lasts 100 ms at most. */
    fun step(ms: Float, duration: Float, hurried: Boolean) =
        if (hurried) ms * maxOf(1f, duration / 100) else ms

    /** Ease in and out, leaning toward ease-out for a flick. */
    fun ease(t: Float, boost: Float): Float {
        val left = 1 - t
        val inOut = if (t < 0.5f) 2 * t * t else 1 - 2 * left * left
        return inOut + (1 - left * left * left - inOut) * boost / 3
    }
}
