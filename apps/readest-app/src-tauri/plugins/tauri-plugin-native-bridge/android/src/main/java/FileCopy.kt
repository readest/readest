package com.readest.native_bridge

import android.content.ContentResolver
import android.content.res.AssetFileDescriptor
import android.net.Uri
import android.system.Os
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val COPIES_AT_ONCE = 4
private const val CHUNK_BYTES = 8L * 1024 * 1024
private const val STREAM_BUFFER_BYTES = 256 * 1024

/**
 * Copies [uri] to [dst], which appears only once it is complete. Chunks land
 * out of order, so a copy cut short can already have its full size, and an
 * import takes a stored book of the right size for a whole one (#8307).
 */
internal suspend fun copyUriToFile(resolver: ContentResolver, uri: Uri, dst: File) {
    // A fixed name lets the next try replace what a killed one left; a short
    // one fits beside a book whose own name is near the 255-byte limit.
    val part = File(dst.parentFile, "${dst.name.hashCode()}.part")
    try {
        val source = resolver.openAssetFileDescriptor(uri, "r")
            ?: throw IOException("Failed to open input stream from URI")
        source.use {
            if (isOnDeviceStorage(it)) {
                copyInChunks(it, part)
            } else {
                it.createInputStream().use { input ->
                    part.outputStream().use { output -> input.copyTo(output, STREAM_BUFFER_BYTES) }
                }
            }
        }
        Os.rename(part.path, dst.path)
    } finally {
        part.delete()
    }
}

/**
 * Whether reading out of order is cheap. A cloud app's pick is a pipe or a
 * file it serves itself (/mnt/appfuse), where each jump can be a new request.
 */
private fun isOnDeviceStorage(source: AssetFileDescriptor) =
    source.startOffset == 0L &&
        Os.readlink("/proc/self/fd/${source.parcelFileDescriptor.fd}").startsWith("/storage/")

private suspend fun copyInChunks(source: AssetFileDescriptor, dst: File) = coroutineScope {
    val input = FileInputStream(source.fileDescriptor).channel
    val size = source.length
    fun transfer(output: FileChannel, start: Long, end: Long) {
        var at = start
        while (at < end) {
            val copied = input.transferTo(at, end - at, output)
            if (copied <= 0) throw IOException("The file ended early")
            at += copied
        }
    }

    FileOutputStream(dst).use { output ->
        if (size <= CHUNK_BYTES) {
            ensureActive()
            transfer(output.channel, 0, size)
            return@coroutineScope
        }
    }
    val next = AtomicLong()
    repeat(COPIES_AT_ONCE) {
        launch(Dispatchers.IO) {
            RandomAccessFile(dst, "rw").channel.use { output ->
                while (isActive) {
                    val at = next.getAndAdd(CHUNK_BYTES)
                    if (at >= size) break
                    output.position(at)
                    transfer(output, at, minOf(at + CHUNK_BYTES, size))
                }
            }
        }
    }
}
