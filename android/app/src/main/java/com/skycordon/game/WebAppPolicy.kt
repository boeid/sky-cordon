package com.skycordon.game

import android.net.Uri
import java.util.Locale

/**
 * Where the bundled web app lives and what the WebView may do with a URL.
 *
 * The web build (the parent project's dist/ directory) is packaged under
 * assets/www/ and served by androidx.webkit.WebViewAssetLoader from a secure
 * https origin, so fetch(), ES modules, Web Workers and relative URLs behave
 * exactly as they do on a web server.
 *
 * Nothing in this file touches a View or a Context; it only decides.
 */
internal object WebAppPolicy {

    /** Reserved host that never resolves on the public internet (WebViewAssetLoader.DEFAULT_DOMAIN). */
    const val APP_HOST = "appassets.androidplatform.net"

    /** URL path prefix that is mapped onto the APK's assets/ directory. */
    const val ASSETS_PATH_PREFIX = "/assets/"

    /** The page the WebView starts on: assets/www/index.html inside the APK. */
    const val START_URL = "https://$APP_HOST${ASSETS_PATH_PREFIX}www/index.html"

    enum class NavigationAction {
        /** Let the WebView load it. */
        LOAD_IN_WEBVIEW,

        /** Hand it to the user's browser and keep the game where it is. */
        OPEN_IN_BROWSER,

        /** Drop it. */
        BLOCK,
    }

    /** True for https://appassets.androidplatform.net/... (the app's own origin). */
    fun isAppOrigin(uri: Uri): Boolean =
        "https".equals(uri.scheme, ignoreCase = true) &&
            APP_HOST.equals(uri.host, ignoreCase = true) &&
            (uri.port == -1 || uri.port == 443)

    /**
     * Decides what happens to a navigation the page (or the user, by tapping a
     * link) started.
     *
     * - The app origin always loads in the WebView.
     * - Frames inside the page are left alone, so about:blank, srcdoc, blob: and
     *   data: frames keep working.
     * - Any other http(s) URL in the main frame opens in the external browser.
     * - Everything else in the main frame (intent:, file:, javascript:, ...) is
     *   dropped; the main frame never leaves the app origin.
     */
    fun navigationActionFor(uri: Uri, isForMainFrame: Boolean): NavigationAction {
        if (isAppOrigin(uri)) return NavigationAction.LOAD_IN_WEBVIEW
        if (!isForMainFrame) return NavigationAction.LOAD_IN_WEBVIEW
        return when (uri.scheme?.lowercase(Locale.ROOT)) {
            "http", "https" -> NavigationAction.OPEN_IN_BROWSER
            else -> NavigationAction.BLOCK
        }
    }

    /** A content type and, for text formats, the charset to announce with it. */
    class ContentType(val mimeType: String, val charset: String?)

    /**
     * Content type for a bundled file, chosen by file extension, or null when
     * the extension is not listed (the caller then keeps whatever
     * WebViewAssetLoader guessed).
     *
     * WebViewAssetLoader asks the platform first (URLConnection
     * .guessContentTypeFromName) and then a short built-in list, and falls back
     * to text/plain. That fallback is what .glb, .gltf, .ktx2, .geojson and (on
     * Android 8-10) .woff2 would get, and the platform answer for .js differs
     * between Android versions. Browsers refuse scripts, module workers, style
     * sheets and streaming WebAssembly compilation with the wrong type, so the
     * types the web build depends on are pinned here.
     */
    fun contentTypeFor(path: String?): ContentType? {
        if (path == null) return null
        val fileName = path.substringAfterLast('/')
        val dot = fileName.lastIndexOf('.')
        if (dot < 0 || dot == fileName.length - 1) return null
        val extension = fileName.substring(dot + 1).lowercase(Locale.ROOT)
        TEXT_TYPES[extension]?.let { return ContentType(it, UTF_8) }
        BINARY_TYPES[extension]?.let { return ContentType(it, null) }
        return null
    }

    private const val UTF_8 = "utf-8"

    private val TEXT_TYPES: Map<String, String> = mapOf(
        "html" to "text/html",
        "htm" to "text/html",
        "js" to "text/javascript",
        "mjs" to "text/javascript",
        "cjs" to "text/javascript",
        "css" to "text/css",
        "json" to "application/json",
        "map" to "application/json",
        "czml" to "application/json",
        "topojson" to "application/json",
        "geojson" to "application/geo+json",
        "gltf" to "model/gltf+json",
        "webmanifest" to "application/manifest+json",
        "svg" to "image/svg+xml",
        "xml" to "text/xml",
        "kml" to "application/vnd.google-earth.kml+xml",
        "txt" to "text/plain",
        "csv" to "text/csv",
        "glsl" to "text/plain",
    )

    private val BINARY_TYPES: Map<String, String> = mapOf(
        "wasm" to "application/wasm",
        "glb" to "model/gltf-binary",
        "bin" to "application/octet-stream",
        "b3dm" to "application/octet-stream",
        "i3dm" to "application/octet-stream",
        "pnts" to "application/octet-stream",
        "cmpt" to "application/octet-stream",
        "subtree" to "application/octet-stream",
        "terrain" to "application/octet-stream",
        "pbf" to "application/x-protobuf",
        "ktx2" to "image/ktx2",
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "gif" to "image/gif",
        "webp" to "image/webp",
        "avif" to "image/avif",
        "ico" to "image/x-icon",
        "woff2" to "font/woff2",
        "woff" to "font/woff",
        "ttf" to "font/ttf",
        "otf" to "font/otf",
        "mp3" to "audio/mpeg",
        "ogg" to "audio/ogg",
        "oga" to "audio/ogg",
        "opus" to "audio/ogg",
        "wav" to "audio/wav",
        "m4a" to "audio/mp4",
        "mp4" to "video/mp4",
        "webm" to "video/webm",
    )
}
