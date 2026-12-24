package com.skycordon.game

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import com.skycordon.game.WebAppPolicy.NavigationAction
import java.io.ByteArrayInputStream

/**
 * The whole native side of Sky Cordon: one full-screen WebView that shows the
 * web build bundled in the APK (assets/www/), loaded from
 * https://appassets.androidplatform.net/assets/www/index.html.
 *
 * Contract with the page (all optional for the page):
 * - window receives a "skypause" event when the activity is paused and a
 *   "skyresume" event when it is resumed. A freshly loaded page is in the
 *   resumed state.
 * - Back button / back gesture: window.__skyOnBack() is called if it is a
 *   function. The activity finishes when the function does not exist, when it
 *   returns exactly false, or when it throws. Any other return value means
 *   "the page handled it". Pressing back again while the page has not answered
 *   the previous press also finishes, so a hung page cannot trap the user.
 *
 * There is deliberately no addJavascriptInterface bridge.
 */
class MainActivity : ComponentActivity() {

    private lateinit var container: FrameLayout
    private lateinit var assetLoader: WebViewAssetLoader

    /** Null while there is no usable WebView (before creation, after its renderer died). */
    private var webView: WebView? = null

    /** Read on WebView worker threads as well, hence volatile. */
    @Volatile
    private var debuggable = false
    private var resumed = false
    private var webViewUnavailable = false
    private var backRequestPending = false

    private var rendererDeathWindowStart = 0L
    private var rendererDeathsInWindow = 0

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            val view = webView
            if (view == null || backRequestPending) {
                finish()
                return
            }
            backRequestPending = true
            view.evaluateJavascript(BACK_SCRIPT) { result ->
                backRequestPending = false
                // The script evaluates to true ("exit") or false ("the page handled it").
                // Anything else means it could not run, and then leaving is the safe answer.
                if (result != "false" && !isFinishing) {
                    finish()
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(WebAppPolicy.APP_HOST)
            .addPathHandler(WebAppPolicy.ASSETS_PATH_PREFIX, WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        container = FrameLayout(this)
        container.setBackgroundColor(Color.BLACK)
        setContentView(
            container,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )

        configureWindow()
        createWebView()
        onBackPressedDispatcher.addCallback(this, backCallback)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        val view = webView
        if (view != null) {
            view.onResume()
            dispatchWindowEvent(view, EVENT_RESUME)
        } else if (!webViewUnavailable) {
            // The renderer was lost while the app was in the background.
            createWebView()
        }
    }

    override fun onPause() {
        resumed = false
        webView?.let { view ->
            dispatchWindowEvent(view, EVENT_PAUSE)
            view.onPause()
        }
        super.onPause()
    }

    override fun onDestroy() {
        webView?.let { view ->
            webView = null
            container.removeView(view)
            view.destroy()
        }
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            // System bars come back after dialogs, the keyboard or a swipe; hide them again.
            applyImmersiveMode()
        }
    }

    // ---- window -----------------------------------------------------------------

    private fun configureWindow() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        askForSixtyHertz()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Draw into the display cutout on the short edges (the left and right
            // edges of a phone held in landscape). The theme sets the same mode.
            val attributes = window.attributes
            attributes.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = attributes
        }

        // Edge to edge: the page gets the whole window and uses CSS
        // env(safe-area-inset-*) for cutouts. Only the on-screen keyboard resizes it.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(0, 0, 0, keyboard.bottom)
            insets
        }

        applyImmersiveMode()
    }

    /**
     * The game draws at most 60 pictures a second. A 90 or 120 Hz screen would run
     * faster than that for nothing, and warm the phone. Only a wish: the system
     * decides, and a screen without a 60 Hz mode in this resolution stays as it is.
     */
    private fun askForSixtyHertz() {
        val display = ContextCompat.getDisplayOrDefault(this)
        val now = display.mode
        val calm = display.supportedModes.firstOrNull { mode ->
            mode.physicalWidth == now.physicalWidth &&
                mode.physicalHeight == now.physicalHeight &&
                mode.refreshRate in 59f..61f
        } ?: return
        val attributes = window.attributes
        attributes.preferredDisplayModeId = calm.modeId
        window.attributes = attributes
    }

    private fun applyImmersiveMode() {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    // ---- WebView ----------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() {
        val view = try {
            WebView(this)
        } catch (e: RuntimeException) {
            // Thrown when the WebView system component is missing, disabled or being updated.
            Log.e(TAG, "Cannot create a WebView", e)
            showWebViewUnavailable()
            return
        }

        // Only after the constructor above has worked: any WebView call, this static
        // one included, throws on a device without a usable WebView component.
        if (debuggable) {
            // chrome://inspect on a connected computer; never in release builds.
            WebView.setWebContentsDebuggingEnabled(true)
        }

        view.setBackgroundColor(Color.BLACK)
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false

        val settings = view.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.textZoom = 100
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false

        view.webViewClient = AppWebViewClient()
        view.webChromeClient = AppWebChromeClient()

        container.addView(
            view,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        webView = view
        view.requestFocus()
        view.loadUrl(WebAppPolicy.START_URL)
    }

    private fun showWebViewUnavailable() {
        webViewUnavailable = true
        val message = TextView(this)
        message.setText(R.string.webview_unavailable)
        message.setTextColor(Color.WHITE)
        message.gravity = Gravity.CENTER
        val padding = (24 * resources.displayMetrics.density).toInt()
        message.setPadding(padding, padding, padding, padding)
        container.addView(
            message,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
    }

    private fun dispatchWindowEvent(view: WebView, eventName: String) {
        view.evaluateJavascript("window.dispatchEvent(new Event('$eventName'));", null)
    }

    /**
     * Answers a request of the page. Runs on a WebView worker thread, not on the
     * UI thread. Returns null for anything that is not the app's own origin, which
     * lets the WebView fetch it from the network as usual (terrain tiles, ...).
     */
    private fun interceptRequest(uri: Uri): WebResourceResponse? {
        if (!WebAppPolicy.isAppOrigin(uri)) return null

        val response = assetLoader.shouldInterceptRequest(uri)
        if (response == null || response.data == null) {
            // Not in the APK. Answer 404 here: nothing on the app origin may ever
            // fall through to the network (the host does not exist there).
            if (debuggable) Log.w(TAG, "Not found in assets: $uri")
            return notFoundResponse()
        }

        val contentType = WebAppPolicy.contentTypeFor(uri.path)
        if (contentType != null) {
            response.mimeType = contentType.mimeType
            if (contentType.charset != null) {
                response.encoding = contentType.charset
            }
        }
        return response
    }

    private fun notFoundResponse(): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "utf-8",
            404,
            "Not Found",
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )

    private fun openInBrowser(uri: Uri) {
        val intent = Intent(Intent.ACTION_VIEW, uri)
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "No app can open $uri")
        }
    }

    /**
     * The renderer process of [deadView] is gone (it crashed, or the system
     * killed it to reclaim memory). That WebView is unusable: drop it and start
     * a fresh one instead of letting the whole app die with it.
     */
    private fun onRendererGone(deadView: WebView, crashed: Boolean) {
        Log.e(TAG, "WebView renderer is gone (crashed=$crashed); replacing the WebView")

        if (deadView === webView) {
            webView = null
            backRequestPending = false
        }
        container.removeView(deadView)
        deadView.destroy()

        val now = SystemClock.elapsedRealtime()
        if (now - rendererDeathWindowStart > RENDERER_DEATH_WINDOW_MS) {
            rendererDeathWindowStart = now
            rendererDeathsInWindow = 0
        }
        rendererDeathsInWindow++
        if (rendererDeathsInWindow > MAX_RENDERER_DEATHS_IN_WINDOW) {
            Log.e(TAG, "The renderer keeps dying; closing instead of reloading in a loop")
            finish()
            return
        }

        if (resumed) {
            container.post {
                if (webView == null && resumed && !isFinishing && !isDestroyed) {
                    createWebView()
                }
            }
        }
        // Otherwise onResume() creates the new WebView when the user comes back.
    }

    private inner class AppWebViewClient : WebViewClient() {

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            interceptRequest(request.url)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            return when (WebAppPolicy.navigationActionFor(uri, request.isForMainFrame)) {
                NavigationAction.LOAD_IN_WEBVIEW -> false
                NavigationAction.OPEN_IN_BROWSER -> {
                    openInBrowser(uri)
                    true
                }
                NavigationAction.BLOCK -> {
                    if (debuggable) Log.w(TAG, "Blocked navigation to $uri")
                    true
                }
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            onRendererGone(view, detail.didCrash())
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (debuggable) {
                Log.w(TAG, "Load failed (${error.errorCode} ${error.description}): ${request.url}")
            }
        }
    }

    private inner class AppWebChromeClient : WebChromeClient() {

        /** Debuggable builds: page console -> Logcat (tag SkyCordonJS). Release builds: silent. */
        override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
            if (debuggable) {
                val text = "${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})"
                when (consoleMessage.messageLevel()) {
                    ConsoleMessage.MessageLevel.ERROR -> Log.e(CONSOLE_TAG, text)
                    ConsoleMessage.MessageLevel.WARNING -> Log.w(CONSOLE_TAG, text)
                    ConsoleMessage.MessageLevel.DEBUG -> Log.d(CONSOLE_TAG, text)
                    else -> Log.i(CONSOLE_TAG, text)
                }
            }
            return true
        }
    }

    private companion object {
        const val TAG = "SkyCordon"
        const val CONSOLE_TAG = "SkyCordonJS"

        const val EVENT_PAUSE = "skypause"
        const val EVENT_RESUME = "skyresume"

        /** Evaluates to true when the activity should finish, false when the page handled "back". */
        const val BACK_SCRIPT =
            "(function(){try{" +
                "if(typeof window.__skyOnBack!=='function'){return true;}" +
                "return window.__skyOnBack()===false;" +
                "}catch(e){return true;}})();"

        const val RENDERER_DEATH_WINDOW_MS = 60_000L
        const val MAX_RENDERER_DEATHS_IN_WINDOW = 3
    }
}
