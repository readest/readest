package com.readest.native_bridge

import org.junit.Assert.*
import org.junit.Test

class NativePaperMeshTest {
    @Test fun matchesTheVerifiedBrowserMesh() {
        val lines = javaClass.getResourceAsStream("/native-paper-mesh.txt")!!.bufferedReader().readLines()
        val expected = lines[1].split(',').map { it.toFloat() }
        val mesh = NativePaperMesh()
        mesh.build(360, 780, 0.42f, 0.83f, false)
        assertEquals(expected.size, mesh.count)
        for (i in expected.indices) {
            val value = if (i % 6 == 5) mesh.vertices[i] % 1f else mesh.vertices[i]
            assertEquals("vertex component $i", expected[i], value, 0.002f)
        }
    }

    @Test fun matchesTheVerifiedBrowserSpreadMesh() {
        val lines = javaClass.getResourceAsStream("/native-paper-mesh-spread.txt")!!.bufferedReader().readLines()
        val expected = lines[1].split(',').map { it.toFloat() }
        val mesh = NativePaperMesh()
        mesh.build(360, 780, 0.42f, 0.83f, false, 2)
        assertEquals(expected.size, mesh.count)
        for (i in expected.indices) {
            val value = if (i % 6 == 5) mesh.vertices[i] % 1f else mesh.vertices[i]
            assertEquals("vertex component $i", expected[i], value, 0.002f)
        }
    }

    @Test fun landsTheSpreadLeafAsTheMirrorOfItsColumn() {
        val mesh = NativePaperMesh()
        for (rtl in listOf(false, true)) {
            mesh.build(360, 780, 1f, 0.5f, rtl, 2)
            assertTrue(mesh.count > 0)
            for (i in 0 until mesh.count step 6) {
                val u = mesh.vertices[i]; val x = mesh.vertices[i + 2]
                val leaf = if (rtl) u < 0.5f else u > 0.5f
                if (leaf) {
                    // The landed leaf lies on the facing column, back side up.
                    assertEquals(360f - u * 360f, x, 0.01f)
                    assertTrue(mesh.vertices[i + 5] >= 1f)
                } else if (u != 0.5f) {
                    assertEquals(u * 360f, x, 0.01f)
                    assertTrue(mesh.vertices[i + 5] < 1f)
                }
                assertEquals(0f, mesh.vertices[i + 4], 0.0001f)
            }
        }
    }

    @Test fun preservesFlatPixelsAndClearsTheFinishedLeaf() {
        val mesh = NativePaperMesh()
        assertEquals(6, mesh.build(360, 780, 0f, 0.5f, false))
        for (i in 0 until mesh.count step 6) {
            assertEquals(mesh.vertices[i] * 360, mesh.vertices[i + 2], 0.001f)
            assertEquals(mesh.vertices[i + 1] * 780, mesh.vertices[i + 3], 0.001f)
            assertEquals(0f, mesh.vertices[i + 4], 0f)
            assertEquals(0f, mesh.vertices[i + 5], 0f)
        }
        assertEquals(0, mesh.build(360, 780, 1f, 0.5f, false))
    }

    @Test fun identifiesTheBackOfEveryProjectedTriangle() {
        val mesh = NativePaperMesh()
        mesh.build(360, 780, 0.6f, 0.5f, false)
        assertTrue((5 until mesh.count step 6).any { mesh.vertices[it] >= 1f })
        for (i in 0 until mesh.count step 18) {
            val back = mesh.vertices[i + 5] >= 1f
            assertEquals(back, mesh.vertices[i + 11] >= 1f)
            assertEquals(back, mesh.vertices[i + 17] >= 1f)
        }
    }

    @Test fun mirrorsTheSameSpineWithoutChangingVerticalGeometry() {
        val mesh = NativePaperMesh()
        mesh.build(360, 780, 0.4f, 0.8f, false)
        val left = mesh.vertices.copyOf(mesh.count)
        mesh.build(360, 780, 0.4f, 0.8f, true)
        assertEquals(left.size, mesh.count)
        for (i in left.indices step 6) {
            assertEquals(1f - left[i], mesh.vertices[i], 0.0001f)
            assertEquals(360f - left[i + 2], mesh.vertices[i + 2], 0.001f)
            assertEquals(left[i + 3], mesh.vertices[i + 3], 0f)
            assertEquals(left[i + 4], mesh.vertices[i + 4], 0f)
        }
    }

    @Test fun reusesBoundedStorageAcrossAllPoses() {
        val mesh = NativePaperMesh()
        val storage = mesh.vertices
        for (step in 0..100) {
            mesh.build(1080, 2340, step / 100f, 0.5f + step / 100f, false)
            assertSame(storage, mesh.vertices)
            assertTrue(mesh.count <= storage.size)
            for (i in 0 until mesh.count) assertTrue(mesh.vertices[i].isFinite())
        }
    }

    /** Where paper shows across the page at [row] down the screen, in page sizes: its free edge, or its outline on the right. */
    private fun shownAt(mesh: NativePaperMesh, w: Int, h: Int, row: Double, outline: Boolean): Double {
        val v = mesh.vertices
        fun seen(i: Int): Pair<Double, Double> {
            val depth = 1 - 2.0 * v[i + 4] / (7.0 * w)
            return 0.5 + (v[i + 2].toDouble() / w - 0.5) / depth to 1 + (v[i + 3].toDouble() / h - 1) / depth
        }
        var shown = Double.NEGATIVE_INFINITY
        for (i in 0 until mesh.count step 18) for (k in 0 until 3) {
            val a = i + k * 6; val b = i + (k + 1) % 3 * 6
            if (!outline && minOf(v[a], v[b]) < 1 - 1e-5f) continue
            val (ax, ay) = seen(a); val (bx, by) = seen(b)
            if (ay == by || (ay - row) * (by - row) > 0) continue
            shown = maxOf(shown, ax + (bx - ax) * (row - ay) / (by - ay))
        }
        return shown
    }

    @Test fun aDraggedLeafMovesItsEdgeAsFarAsTheFinger() {
        val mesh = NativePaperMesh()
        for ((w, h, columns) in listOf(Triple(1080, 2340, 1), Triple(2340, 1080, 2), Triple(1600, 2560, 1), Triple(2560, 1600, 2)))
            for (forward in listOf(true, false)) for (row in listOf(0.2f, 0.4f, 0.6f)) for (drift in listOf(-0.1f, 0f, 0.1f))
                for (distance in listOf(0.02f, 0.05f, 0.1f, 0.2f, 0.35f, 0.5f, 0.7f, 0.9f)) {
                    // The finger drifts up or down the page as it goes.
                    val (progress, grabY) = mesh.following(w, h, distance, 0.5f + drift * distance, row, forward, columns)
                    mesh.build(w, h, if (forward) progress else 1 - progress, grabY, false, columns)
                    // A single page coming back is led by the outline of its roll.
                    val edge = shownAt(mesh, w, h, row.toDouble(), !forward && columns == 1)
                    assertEquals("${w}x$h, forward=$forward, row $row, drift $drift, finger $distance",
                        distance.toDouble(), if (forward) 1 - edge else edge, 0.006)
                }
    }

    @Test fun aFingerFarUpOrDownThePageKeepsTheFreeEdge() {
        val mesh = NativePaperMesh()
        for ((w, h, columns) in listOf(Triple(1080, 2340, 1), Triple(2340, 1080, 2), Triple(1600, 2560, 1), Triple(2560, 1600, 2)))
            for (forward in listOf(true, false)) for (row in listOf(0.5f, 0.6f, 0.7f)) for (drift in listOf(-0.45f, -0.3f, 0.3f))
                for (distance in listOf(0.02f, 0.05f, 0.1f, 0.2f, 0.35f, 0.5f, 0.7f, 0.9f)) {
                    if (!forward && columns == 1) continue
                    val (progress, grabY) = mesh.following(w, h, distance, 0.5f + drift, row, forward, columns)
                    mesh.build(w, h, if (forward) progress else 1 - progress, grabY, false, columns)
                    val edge = shownAt(mesh, w, h, row.toDouble(), false)
                    // The whole edge has been lifted off this height.
                    if (edge == Double.NEGATIVE_INFINITY) continue
                    assertEquals("${w}x$h, forward=$forward, row $row, drift $drift, finger $distance",
                        distance.toDouble(), if (forward) 1 - edge else edge, 0.01)
                }
    }

    @Test fun aFingerFarUpThePageBringsASinglePageBackByItsOutline() {
        val mesh = NativePaperMesh()
        val (progress, grabY) = mesh.following(1180, 820, 0.7f, 0.05f, 0.93f, false, 1)
        mesh.build(1180, 820, 1 - progress, grabY, false, 1)
        assertEquals(0.7, shownAt(mesh, 1180, 820, 0.93, true), 0.006)
    }

    @Test fun aLeafDoesNotJumpWhenItsEdgeLeavesTheHeightOfTheFinger() {
        val mesh = NativePaperMesh()
        for ((w, h) in listOf(2340 to 1080, 2560 to 1600)) for (forward in listOf(true, false)) for (drift in listOf(-0.9f, -0.6f, -0.4f)) {
            var previous = mesh.following(w, h, 0.05f, 0.5f + drift, 0.95f, forward, 2).first
            for (i in 1..235) {
                val distance = 0.05f + i * 0.004f
                val progress = mesh.following(w, h, distance, 0.5f + drift, 0.95f, forward, 2).first
                assertEquals("${w}x$h, forward=$forward, drift $drift, finger $distance", previous, progress, 0.03f)
                previous = progress
            }
        }
    }

    @Test fun aLeafLiesFlatWithTheFingerBackWhereItStarted() {
        val mesh = NativePaperMesh()
        assertEquals(0f, mesh.following(1080, 2340, 0f, 0.5f, 0.7f, true, 1).first)
        assertEquals(1f, mesh.following(1080, 2340, 1f, 0.5f, 0.7f, false, 1).first)
    }
}
