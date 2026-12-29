package com.readest.native_bridge

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * The two-sided Page Curl in one-page mode (readest#10040): the view shows one page of a
 * spread and turns leaves with a page on each side. The Kotlin twin of the browser's
 * `pageSpread.ts`, which describes it, and of the iOS `PageSpread.swift`.
 */
internal enum class PageSpread {
    /** Moves the view across a spread. */
    PAN,
    /** Turns to the page on the back of the leaf, which lands beside the view, and pans to it. */
    LEAF,
    /** Turns a leaf onto the page in view, or off it. */
    STOP;

    /** How far the [leaf] has turned across the spread, its tilt, and the page the [camera] is over. */
    data class Pose(val leaf: Float, val grabY: Float, val camera: Float)

    fun pose(forward: Boolean, progress: Float, grabY: Float, width: Int, height: Int): Pose {
        val turned = if (forward) progress else 1 - progress
        return when (this) {
            PAN -> Pose(0f, grabY, turned)
            LEAF -> {
                val panned = max(0f, (progress - PAN_START) / (1 - PAN_START)).pow(2)
                Pose(turned, grabY, if (forward) 1 - panned else panned)
            }
            STOP -> {
                val start = stopStart(width, height)
                Pose(start + (1 - start) * turned, grabY.coerceIn(STOP_GRAB), 0f)
            }
        }
    }

    /** Progress and grabY of a dragged leaf whose edge has moved [distance] view widths, like the finger. */
    fun following(mesh: NativePaperMesh, width: Int, height: Int, distance: Float, grabY: Float, row: Float,
                  forward: Boolean): Pair<Float, Float> {
        fun follow(moved: Float, y: Float) = mesh.following(width * 2, height, moved, y, row, forward, 2)
        // Tilted more, a leaf coming back would trail so far that the view pans under the finger.
        if (this != STOP) return follow(distance / 2, if (forward) grabY else grabY.coerceIn(STOP_GRAB))
        // The leaf comes in straight and tilts over the first half page.
        val y = 0.6f + (grabY.coerceIn(STOP_GRAB) - 0.6f) * (if (forward) min(1f, distance * 2) else 1f)
        val (followed, tilted) = follow(if (forward) (1 + distance) / 2 else distance / 2, y)
        val start = stopStart(width, height)
        return ((if (forward) followed - start else followed) / (1 - start)).coerceIn(0f, 1f) to tilted
    }

    companion object {
        private const val PAN_START = 0.6f
        private val STOP_GRAB = 0.5f..0.7f
        private fun stopStart(width: Int, height: Int) = 0.5f - 0.04f * height / width

        fun of(name: String) = entries.firstOrNull { it.name.equals(name, ignoreCase = true) }

        /**
         * How far a released leaf has gone at [t] of its settle, 0 to 1. It leaves at [start]
         * times the average speed and slows down as the view comes to rest.
         */
        fun ease(t: Float, start: Float) = start * t * (1 - t) * (1 - t) + t * t * (3 - 2 * t)
    }
}
