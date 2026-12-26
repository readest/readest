package com.readest.native_bridge

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.drawable.ColorDrawable
import android.os.Build

/**
 * The colour behind Readest until its page paints. It follows the theme picked
 * in Readest, as the page last reported it, or the system's while that is
 * "auto". The first frame is out of reach before Android 12: the system draws
 * it from the manifest theme, which only knows the system's night mode.
 */
object LaunchTheme {
    private const val PREFS_NAME = "launch_theme"
    private const val KEY_THEME = "theme"
    private var saved: String? = null

    internal fun isDark(theme: String?, systemDark: Boolean) = when (theme) {
        "dark" -> true
        "light" -> false
        else -> systemDark
    }

    fun color(dark: Boolean) = if (dark) 0xFF323130.toInt() else 0xFFFFFFFF.toInt()

    fun color(context: Context) = color(isDark(prefs(context).getString(KEY_THEME, null), systemDark(context)))

    /** Before the window draws: replaces the system-themed background if Readest's theme differs. */
    fun applyTo(activity: Activity) {
        val color = color(activity)
        if (color != color(systemDark(activity))) {
            activity.window.setBackgroundDrawable(ColorDrawable(color))
        }
    }

    fun save(activity: Activity, theme: String) {
        if (theme == saved) return
        saved = theme
        prefs(activity).edit().putString(KEY_THEME, theme).apply()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            activity.splashScreen.setSplashScreenTheme(
                when (theme) {
                    "dark" -> R.style.Theme_Launch_Dark
                    "light" -> R.style.Theme_Launch_Light
                    else -> Resources.ID_NULL
                }
            )
        }
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun systemDark(context: Context) =
        context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES
}
