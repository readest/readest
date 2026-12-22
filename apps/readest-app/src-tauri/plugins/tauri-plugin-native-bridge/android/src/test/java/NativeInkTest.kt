package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeInkTest {
    private val bar = PenRegion(left = 0f, top = 700f, width = 400f, height = 60f)
    private val pen = PenStyle(
        widthPx = 4f,
        color = 0,
        marker = false,
        erasing = false,
        excludes = listOf(bar),
    )

    @Test
    fun `a pen's width follows its pressure as the page draws it`() {
        assertEquals(2f, inkWidth(pen, 0f), 0f)
        assertEquals(4f, inkWidth(pen, 0.5f), 0f)
        assertEquals(6f, inkWidth(pen, 1f), 0f)
        // Some digitizers report more than full pressure.
        assertEquals(6f, inkWidth(pen, 1.4f), 0f)
    }

    @Test
    fun `a marker keeps one width`() {
        val marker = pen.copy(marker = true)
        assertEquals(4f, inkWidth(marker, 0f), 0f)
        assertEquals(4f, inkWidth(marker, 1f), 0f)
    }

    @Test
    fun `the drawing bars take taps, not ink`() {
        assertTrue(inkStartsAt(pen, 200f, 699f))
        assertFalse(inkStartsAt(pen, 200f, 700f))
        assertTrue(inkStartsAt(pen, 200f, 760f))
    }

    @Test
    fun `the eraser and the select box leave no ink`() {
        assertFalse(inkStartsAt(pen.copy(erasing = true), 200f, 100f))
    }
}
