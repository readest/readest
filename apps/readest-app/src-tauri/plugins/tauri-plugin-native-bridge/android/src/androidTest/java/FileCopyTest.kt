package com.readest.native_bridge

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.pm.ProviderInfo
import android.content.res.AssetFileDescriptor
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.FileObserver
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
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

    /** A book that fits in one chunk has no work to share between workers (#10024). */
    @Test
    fun opensTheOutputOnceForABookThatFitsInOneChunk() {
        val src = File(shared, "pick.epub").apply { writeBytes(Random(3).nextBytes(700_000)) }
        val dst = File(dir, "stored.epub")
        val opens = AtomicInteger()
        val renamed = CountDownLatch(1)
        // Android merges equal events in a row, so opens only count apart with
        // the closes between them.
        val observer = object : FileObserver(dir.path, OPEN or CLOSE_WRITE or MOVED_TO) {
            override fun onEvent(event: Int, path: String?) {
                if (path == dst.name) renamed.countDown()
                else if (path != null && event and OPEN != 0) opens.incrementAndGet()
            }
        }

        observer.startWatching()
        copy(src, dst)
        assertTrue("the copy was renamed into place", renamed.await(5, TimeUnit.SECONDS))
        observer.stopWatching()

        assertEquals("times the output was opened", 1, opens.get())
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

    @Test
    fun copiesOnlyThePartOfAFileThatIsShared() {
        assumeTrue("ContentResolver.wrap needs API 29", Build.VERSION.SDK_INT >= 29)
        val src = File(shared, "pick.mdd").apply { writeText("shared, then not") }
        val dst = File(dir, "stored.mdd")
        val provider = object : ContentProvider() {
            override fun openAssetFile(uri: Uri, mode: String) = AssetFileDescriptor(
                ParcelFileDescriptor.open(src, ParcelFileDescriptor.MODE_READ_ONLY), 0, 6
            )

            override fun onCreate() = true
            override fun getType(uri: Uri) = null
            override fun query(u: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?) = null
            override fun insert(uri: Uri, values: ContentValues?) = null
            override fun update(u: Uri, v: ContentValues?, s: String?, a: Array<String>?) = 0
            override fun delete(uri: Uri, selection: String?, args: Array<String>?) = 0
        }
        provider.attachInfo(ctx, ProviderInfo().apply { authority = "part"; exported = true })

        runBlocking {
            copyUriToFile(ContentResolver.wrap(provider), Uri.parse("content://part/pick"), dst)
        }

        assertEquals("shared", dst.readText())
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
