package com.readest.native_bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchThemeTest {
    @Test
    fun followsTheSystem_untilAThemeIsPicked() {
        for (theme in listOf(null, "auto")) {
            assertTrue(LaunchTheme.isDark(theme, systemDark = true))
            assertFalse(LaunchTheme.isDark(theme, systemDark = false))
        }
    }

    @Test
    fun keepsThePickedTheme_whateverTheSystemSays() {
        for (systemDark in listOf(true, false)) {
            assertTrue(LaunchTheme.isDark("dark", systemDark))
            assertFalse(LaunchTheme.isDark("light", systemDark))
        }
    }
}
