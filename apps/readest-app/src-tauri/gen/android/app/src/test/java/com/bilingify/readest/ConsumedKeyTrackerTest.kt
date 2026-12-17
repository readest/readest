package com.bilingify.readest

import android.view.KeyEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConsumedKeyTrackerTest {
    @Test
    fun `the UP of a consumed DOWN is consumed once`() {
        val tracker = ConsumedKeyTracker()
        tracker.onDownConsumed(KeyEvent.KEYCODE_VOLUME_DOWN)
        assertTrue(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_DOWN))
        assertFalse(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_DOWN))
    }

    @Test
    fun `an UP whose DOWN went to the system is not consumed`() {
        val tracker = ConsumedKeyTracker()
        assertFalse(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_UP))
    }

    @Test
    fun `a passed-through DOWN clears a stale consumed entry`() {
        val tracker = ConsumedKeyTracker()
        tracker.onDownConsumed(KeyEvent.KEYCODE_VOLUME_UP)
        tracker.onDownPassedThrough(KeyEvent.KEYCODE_VOLUME_UP)
        assertFalse(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_UP))
    }

    @Test
    fun `keys are tracked independently`() {
        val tracker = ConsumedKeyTracker()
        tracker.onDownConsumed(KeyEvent.KEYCODE_VOLUME_UP)
        assertFalse(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_DOWN))
        assertTrue(tracker.shouldConsumeUp(KeyEvent.KEYCODE_VOLUME_UP))
    }
}
