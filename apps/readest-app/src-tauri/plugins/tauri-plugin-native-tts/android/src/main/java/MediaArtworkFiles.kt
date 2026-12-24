package com.readest.native_tts

import java.io.File

// Separate from the Android service so URI uniqueness across service lifetimes
// can be tested on the JVM without constructing a MediaBrowserService.
internal class MediaArtworkFiles {
    fun create(cacheDir: File): File = File.createTempFile("tts_cover_", ".png", cacheDir)

    fun pruneAbandoned(cacheDir: File) {
        cacheDir.listFiles()?.forEach { file ->
            if (file.isFile && COVER_FILENAME.matches(file.name)) file.delete()
        }
    }

    /** The shelf thumbnail src-tauri/src/cover_thumbnail.rs wrote for a book. */
    fun libraryCover(cacheDir: File, name: String): File? =
        THUMBNAIL_DIRS.map { File(cacheDir, "$it/$name") }.firstOrNull { it.isFile }

    private companion object {
        // The car can list books after an update before the app has made new ones.
        val THUMBNAIL_DIRS = listOf("cover-thumbnails/v3", "cover-thumbnails/v2", "cover-thumbnails/v1")
        val COVER_FILENAME = Regex("tts_cover_[0-9]+\\.png")
    }
}
