package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Test

// Chromium's calls on the selection ActionMode during a handle drag, as a
// method trace of WebView 145 showed them (#8220).
class SelectionHandleDragCueTest {
    private val reported = mutableListOf<Boolean>()
    private val cue = SelectionHandleDragCue { reported.add(it) }

    @Test
    fun handleDrag_startsAtTheHideAndEndsWhenTheModeIsReplaced() {
        cue.onHide(2000)
        cue.onHide(2000)
        cue.onFinish()

        assertEquals(listOf(true, false), reported)
    }

    @Test
    fun shortHide_showsTheMenuAgain() {
        cue.onHide(2000)
        cue.onHide(300)

        assertEquals(listOf(true, false), reported)
    }

    @Test
    fun finishWithoutDrag_reportsNothing() {
        cue.onHide(300)
        cue.onFinish()

        assertEquals(emptyList<Boolean>(), reported)
    }
}
