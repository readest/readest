package com.readest.native_tts

// Whether a media key that arrives with no Read Aloud session resumes the last
// book. Car stereos send Play when Bluetooth connects, which started reading a
// book stopped or paused long before, with the app closed. Separate from the
// service so it can be tested on the JVM.
internal object MediaKeyResume {
    // The same half hour after which a paused session is shut down.
    const val MAX_PAUSE_MS = 30L * 60 * 1000

    // Only a book paused, not stopped, at most MAX_PAUSE_MS before `now`.
    fun allowed(stopped: Boolean, lastPlayedAt: Long, now: Long): Boolean =
        !stopped && now - lastPlayedAt in 0..MAX_PAUSE_MS
}
