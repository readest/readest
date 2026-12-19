package com.readest.native_tts

import android.view.KeyEvent

// Whether a media key that arrives with no Read Aloud session resumes the last
// book. Car stereos send Play when Bluetooth connects, which started reading a
// book stopped or paused long before, with the app closed. Separate from the
// service so it can be tested on the JVM.
internal object MediaKeyResume {
    const val MAX_PAUSE_MS = 30L * 60 * 1000

    // Never a stopped book. While the app is closed, a Play key resumes only a
    // book paused at most MAX_PAUSE_MS before `now`. A car's Play comes over
    // AVRCP, which has no toggle, so a toggle (the home-screen widget, a
    // headset button) still resumes it, and so does any key while the app is
    // open.
    fun allowed(keyCode: Int, appOpen: Boolean, stopped: Boolean, lastPlayedAt: Long, now: Long): Boolean =
        !stopped && (appOpen || keyCode != KeyEvent.KEYCODE_MEDIA_PLAY ||
            now - lastPlayedAt in 0..MAX_PAUSE_MS)
}
