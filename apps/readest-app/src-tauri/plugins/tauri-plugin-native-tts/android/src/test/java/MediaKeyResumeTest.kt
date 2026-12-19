package com.readest.native_tts

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaKeyResumeTest {
    private val now = 1_800_000_000_000L
    private val minute = 60_000L

    @Test
    fun resumesABookPausedMinutesAgo() {
        assertTrue(MediaKeyResume.allowed(stopped = false, lastPlayedAt = now - 10 * minute, now = now))
        assertTrue(MediaKeyResume.allowed(stopped = false, lastPlayedAt = now - 30 * minute, now = now))
    }

    // A car stereo sends Play when Bluetooth connects, often hours after the
    // book was paused and the app closed: that is not the same listening.
    @Test
    fun doesNotResumeABookPausedLongerThanHalfAnHourAgo() {
        assertFalse(MediaKeyResume.allowed(stopped = false, lastPlayedAt = now - 30 * minute - 1, now = now))
        assertFalse(MediaKeyResume.allowed(stopped = false, lastPlayedAt = now - 12 * 60 * minute, now = now))
    }

    @Test
    fun neverResumesAStoppedBook() {
        assertFalse(MediaKeyResume.allowed(stopped = true, lastPlayedAt = now - minute, now = now))
    }

    // No time saved yet (a book last read before this was recorded), or the
    // clock was set back past it: don't guess.
    @Test
    fun doesNotResumeWithoutAUsableTime() {
        assertFalse(MediaKeyResume.allowed(stopped = false, lastPlayedAt = 0L, now = now))
        assertFalse(MediaKeyResume.allowed(stopped = false, lastPlayedAt = now + minute, now = now))
    }
}
