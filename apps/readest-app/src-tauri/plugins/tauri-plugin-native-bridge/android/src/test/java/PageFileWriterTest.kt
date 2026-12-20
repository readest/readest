package com.readest.native_bridge

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PageFileWriterTest {
    @get:Rule
    val cache = TemporaryFolder()

    private val id = "0b1e2f3a-4c5d-4e6f-8a9b-0c1d2e3f4a5b"

    @Test
    fun appendsEachPieceAfterTheId() {
        appendPiece(cache.root, id, id.toByteArray() + byteArrayOf(0, -1, 10))
        appendPiece(cache.root, id, id.toByteArray() + byteArrayOf(13, -128))
        appendPiece(cache.root, id, id.toByteArray())

        assertArrayEquals(byteArrayOf(0, -1, 10, 13, -128), File(cache.root, "$id.part").readBytes())
    }

    @Test
    fun refusesAnythingButAUuid() {
        for (bad in listOf("", "book", "../../files/Readest/settings.json-aaa", "1-1-1-1-1", id.uppercase())) {
            assertThrows(bad, IllegalArgumentException::class.java) {
                appendPiece(cache.root, bad, bad.toByteArray())
            }
        }
        assertEquals(0, cache.root.list()!!.size)
    }
}
