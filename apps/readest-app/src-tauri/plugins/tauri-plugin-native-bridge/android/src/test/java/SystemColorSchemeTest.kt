package com.readest.native_bridge

import android.content.res.Configuration
import org.junit.Assert.assertEquals
import org.junit.Test

class SystemColorSchemeTest {
    @Test
    fun resolvesNightYesAsDark() {
        val uiMode = Configuration.UI_MODE_TYPE_NORMAL or Configuration.UI_MODE_NIGHT_YES

        assertEquals("dark", systemColorSchemeForUiMode(uiMode))
    }

    @Test
    fun resolvesNightNoAsLight() {
        val uiMode = Configuration.UI_MODE_TYPE_NORMAL or Configuration.UI_MODE_NIGHT_NO

        assertEquals("light", systemColorSchemeForUiMode(uiMode))
    }

    @Test
    fun resolvesUndefinedNightModeAsLight() {
        val uiMode = Configuration.UI_MODE_TYPE_NORMAL or Configuration.UI_MODE_NIGHT_UNDEFINED

        assertEquals("light", systemColorSchemeForUiMode(uiMode))
    }
}
