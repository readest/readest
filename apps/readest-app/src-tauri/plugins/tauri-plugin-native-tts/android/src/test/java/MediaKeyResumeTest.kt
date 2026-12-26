package com.readest.native_tts

import android.view.KeyEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaKeyResumeTest {
    private val now = 1_800_000_000_000L
    private val minute = 60_000L
    private val play = KeyEvent.KEYCODE_MEDIA_PLAY
    private val toggle = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE

    private fun allowed(
        keyCode: Int = play,
        appOpen: Boolean = false,
        stopped: Boolean = false,
        pausedAgo: Long,
    ) = MediaKeyResume.allowed(keyCode, appOpen, stopped, now - pausedAgo, now)

    @Test
    fun resumesABookPausedMinutesAgo() {
        assertTrue(allowed(pausedAgo = 10 * minute))
        assertTrue(allowed(pausedAgo = 30 * minute))
    }

    // A car stereo sends Play when Bluetooth connects, often hours after the
    // book was paused and the app closed: that is not the same listening.
    @Test
    fun aPlayKeyWithTheAppClosedDoesNotResumeABookPausedLongerThanHalfAnHourAgo() {
        assertFalse(allowed(pausedAgo = 30 * minute + 1))
        assertFalse(allowed(pausedAgo = 12 * 60 * minute))
    }

    // A car's Play comes over AVRCP, which has no toggle: a toggle is the
    // home-screen widget or a headset button. And an open app shows the paused
    // book (the system voice's idle shutdown ends its session after 30 min).
    @Test
    fun aToggleOrAnOpenAppStillResumesALongPause() {
        assertTrue(allowed(keyCode = toggle, pausedAgo = 12 * 60 * minute))
        assertTrue(allowed(appOpen = true, pausedAgo = 12 * 60 * minute))
    }

    @Test
    fun neverResumesAStoppedBook() {
        assertFalse(allowed(stopped = true, pausedAgo = minute))
        assertFalse(allowed(keyCode = toggle, appOpen = true, stopped = true, pausedAgo = minute))
    }

    // No time saved yet (a book last read before this was recorded), or the
    // clock was set back past it: don't guess.
    @Test
    fun aPlayKeyWithTheAppClosedNeedsAUsableTime() {
        assertFalse(MediaKeyResume.allowed(play, false, false, 0L, now))
        assertFalse(allowed(pausedAgo = -minute))
    }
}
