package com.readest.native_bridge

import org.junit.Assert.*
import org.junit.Test

/** The Kotlin twin of the browser's `page-spread.test.ts`. */
class PageSpreadTest {
    private val mesh = NativePaperMesh()
    private val sizes = listOf(1080 to 2340, 2560 to 1600)

    /** Where the leaf's free edge shows on the spread, in view sizes. */
    private fun edge(w: Int, h: Int, pose: PageSpread.Pose): List<Pair<Double, Double>> {
        mesh.build(w * 2, h, pose.leaf, pose.grabY, false, 2, leafOnly = true)
        val v = mesh.vertices
        return (0 until mesh.count step 6).filter { v[it] > 1 - 1e-5f }.map {
            val depth = 1 - 2.0 * v[it + 4] / (14.0 * w)
            1 + (v[it + 2].toDouble() / w - 1) / depth to 1 + (v[it + 3].toDouble() / h - 1) / depth
        }
    }

    @Test fun startsAndEndsOnTheTwoPages() {
        for (forward in listOf(true, false)) {
            fun pose(kind: PageSpread, progress: Float) = kind.pose(forward, progress, 0.5f, 1080, 2340)
            val (from, to) = if (forward) 1f to 0f else 0f to 1f
            assertEquals(PageSpread.Pose(1 - from, 0.5f, from), pose(PageSpread.LEAF, 0f))
            assertEquals(PageSpread.Pose(1 - to, 0.5f, to), pose(PageSpread.LEAF, 1f))
            assertEquals(to, pose(PageSpread.PAN, 0f).camera, 0f)
            assertEquals(from, pose(PageSpread.PAN, 1f).camera, 0f)
            assertEquals(1f, pose(PageSpread.STOP, if (forward) 1f else 0f).leaf, 0f)
            for (progress in listOf(0f, 0.3f, 1f)) assertEquals(0f, pose(PageSpread.STOP, progress).camera, 0f)
        }
    }

    @Test fun showsThePageUnderneathBeforeItPansAndNeverPansPastTheLeaf() {
        for ((w, h) in sizes) for (forward in listOf(true, false)) {
            assertEquals(if (forward) 1f else 0f, PageSpread.LEAF.pose(forward, 0.6f, 0.5f, w, h).camera, 0f)
            for (percent in 61..99) {
                val pose = PageSpread.LEAF.pose(forward, percent / 100f, 0.5f, w, h)
                for ((x, _) in edge(w, h, pose)) {
                    val ahead = if (forward) pose.camera - x else x - (pose.camera + 1)
                    assertTrue("${w}x$h, forward=$forward, $percent%: $ahead", ahead > -1e-4)
                }
            }
        }
    }

    @Test fun keepsALeafThatStopsOnThePageJustOutOfTheViewBeforeItTurns() {
        for ((w, h) in sizes + (720 to 1800)) for (grabY in listOf(0.05f, 0.5f, 0.95f)) {
            val lead = edge(w, h, PageSpread.STOP.pose(true, 0f, grabY, w, h)).minOf { it.first }
            assertTrue("${w}x$h, grabbed at $grabY: $lead", lead > 1 && lead < 1.1)
        }
    }

    @Test fun holdsTheViewStillWhileALeafIsDraggedHoweverSlantedTheDrag() {
        for ((w, h) in sizes + (720 to 1800)) for (forward in listOf(true, false))
            for (row in listOf(0.05f, 0.35f, 0.65f, 0.95f)) for (to in listOf(0.05f, 0.35f, 0.65f, 0.95f)) {
                val dragged = (0.5f + to - row).coerceIn(0.05f, 0.95f)
                val (progress, grabY) = PageSpread.LEAF.following(mesh, w, h, 0.95f, dragged, row, forward)
                assertEquals("${w}x$h, forward=$forward, from $row to $to", if (forward) 1f else 0f,
                    PageSpread.LEAF.pose(forward, progress, grabY, w, h).camera, 0f)
            }
    }

    @Test fun movesTheLeafsEdgeAcrossTheViewAsFarAsTheFinger() {
        val row = 0.5
        for ((w, h) in sizes) for (kind in listOf(PageSpread.LEAF, PageSpread.STOP)) for (forward in listOf(true, false))
            for (distance in listOf(0.05f, 0.2f, 0.5f, 0.8f, 0.95f)) {
                val (progress, grabY) = kind.following(mesh, w, h, distance, 0.5f, row.toFloat(), forward)
                val pose = kind.pose(forward, progress, grabY, w, h)
                val edge = edge(w, h, pose).distinct().sortedBy { it.second }
                val after = edge.indexOfFirst { it.second >= row }
                val (ax, ay) = edge[after - 1]; val (bx, by) = edge[after]
                val x = ax + (bx - ax) * (row - ay) / (by - ay) - pose.camera
                assertEquals("${w}x$h, $kind, forward=$forward, finger $distance",
                    distance.toDouble(), if (forward) 1 - x else x, 0.01)
            }
    }

    @Test fun drawsTheLeafAloneFromTheWholeOfItsPages() {
        for (rtl in listOf(false, true)) {
            assertEquals(6, mesh.build(720, 780, 0f, 0.5f, rtl, 2, leafOnly = true))
            for (i in 0 until mesh.count step 6)
                assertEquals(mesh.vertices[i] * 360 + if (rtl) 0 else 360, mesh.vertices[i + 2], 0.001f)
        }
    }

    @Test fun leavesAtTheFingersSpeedAndComesToRest() {
        for (start in listOf(0f, 0.5f, 1f)) {
            assertEquals(0f, PageSpread.ease(0f, start), 0f)
            assertEquals(1f, PageSpread.ease(1f, start), 0f)
            assertEquals(start, PageSpread.ease(0.001f, start) / 0.001f, 0.01f)
            assertEquals(1f, PageSpread.ease(0.999f, start), 1e-4f)
            for (i in 1..100) assertTrue(PageSpread.ease(i / 100f, start) > PageSpread.ease((i - 1) / 100f, start))
        }
    }
}
