package com.readest.native_bridge

import android.content.res.Configuration

/**
 * Resolve the system appearance from an Android configuration's night mode.
 *
 * Readest deliberately uses this instead of WebView's `prefers-color-scheme`
 * on Android: an Activity that handles `uiMode` itself can resume with a fresh
 * native configuration while the WebView still retains its previous value.
 */
internal fun systemColorSchemeForUiMode(uiMode: Int): String =
    if ((uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES) {
        "dark"
    } else {
        "light"
    }
