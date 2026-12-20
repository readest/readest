package com.readest.native_bridge

import android.content.Context
import android.net.Uri
import android.os.Environment
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import kotlin.random.Random

/** Instrumented tests for copying a picked file (run via connectedAndroidTest). */
@RunWith(AndroidJUnit4::class)
class FileCopyTest {
    private val ctx: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val shared: File
        get() = ctx.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS)!!
    private val dir: File
        get() = File(ctx.cacheDir, "file-copy").apply { mkdirs() }

    @After
    fun cleanUp() {
        dir.deleteRecursively()
        shared.deleteRecursively()
    }

    private fun copy(src: File, dst: File) =
        runBlocking { copyUriToFile(ctx.contentResolver, Uri.fromFile(src), dst) }

    @Test
    fun copiesSharedStorageFilesOfEverySize() {
        val chunk = 8 * 1024 * 1024
        for (size in listOf(0, 1, chunk, chunk * 5 + 12_345)) {
            val bytes = Random(size).nextBytes(size)
            val src = File(shared, "pick.mdd").apply { writeBytes(bytes) }
            val dst = File(dir, "stored.mdd")

            copy(src, dst)

            assertArrayEquals("$size bytes", bytes, dst.readBytes())
            assertEquals(listOf("stored.mdd"), dir.list()!!.toList())
        }
    }

    @Test
    fun copiesFilesOutsideSharedStorage() {
        val bytes = Random(7).nextBytes(700_000)
        val src = File(ctx.cacheDir, "private-pick.epub").apply { writeBytes(bytes) }
        val dst = File(dir, "stored.epub")

        copy(src, dst)

        assertArrayEquals(bytes, dst.readBytes())
        src.delete()
    }

    /** An import trusts a stored book of the right size, so it must not see a partial one. */
    @Test
    fun leavesTheStoredFileAloneWhenTheCopyFails() {
        val dst = File(dir, "stored.epub").apply { writeText("the book from before") }

        assertThrows(IOException::class.java) { copy(File(shared, "gone.epub"), dst) }

        assertEquals("the book from before", dst.readText())
        assertEquals(listOf("stored.epub"), dir.list()!!.toList())
    }
}
