package com.readest.native_bridge

import android.webkit.WebView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val ID_BYTES = 36

/**
 * Gives the page a binary channel for writing files. Tauri's own carries bytes
 * as a JSON list of numbers on Android, at about 1 MB/s.
 *
 * A message is a UUID in ASCII, then bytes to append to `<uuid>.part` in the
 * app cache. Nowhere else: the page moves the file on through the fs plugin,
 * which checks the path. The reply is the UUID, then the error if there is one.
 */
internal fun addPageFileWriter(webView: WebView, scope: CoroutineScope) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
    ) return
    val cacheDir = webView.context.cacheDir
    WebViewCompat.addWebMessageListener(
        webView, "readestFileWriter", setOf("http://tauri.localhost"),
    ) { _, message, _, isMainFrame, reply ->
        // A book's frames share the page's origin.
        if (!isMainFrame || message.type != WebMessageCompat.TYPE_ARRAY_BUFFER) return@addWebMessageListener
        val bytes = message.arrayBuffer
        scope.launch {
            val id = String(bytes, 0, minOf(ID_BYTES, bytes.size), Charsets.US_ASCII)
            val error = withContext(Dispatchers.IO) { runCatching { appendPiece(cacheDir, id, bytes) } }
                .exceptionOrNull()
            reply.postMessage(id + (error?.let { it.message ?: "Failed to write file" } ?: ""))
        }
    }
}

internal fun appendPiece(cacheDir: File, id: String, bytes: ByteArray) {
    // Only a UUID survives this round trip, so the name can't leave the cache.
    require(UUID.fromString(id).toString() == id) { "Invalid file id" }
    FileOutputStream(File(cacheDir, "$id.part"), true).use {
        it.write(bytes, ID_BYTES, bytes.size - ID_BYTES)
    }
}
