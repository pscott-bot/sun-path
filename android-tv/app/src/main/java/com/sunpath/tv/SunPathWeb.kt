package com.sunpath.tv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat

/**
 * The bundled Sun Path page, shared by the app (MainActivity) and the screensaver (SunPathDream).
 *
 * The web files are bundled in the APK under assets/web/ and served from
 * https://appassets.androidplatform.net/assets/..., a real https origin, so the
 * ES module script, fetch() of the earth JSON files and localStorage work as they do in a browser.
 * Both share that origin, so the place chosen in the app is the place the screensaver shows.
 */
object SunPathWeb {

    private const val PAGE = "https://appassets.androidplatform.net/assets/web/index.html"

    /** The page in TV mode: the live sky, no controls. */
    const val TV_URL = "$PAGE?tv"

    /** The page in screensaver mode: no UI, the globe zooms in and out and drifts. */
    const val SCREENSAVER_URL = "$PAGE?screensaver"

    @SuppressLint("SetJavaScriptEnabled")
    fun createWebView(context: Context): WebView {
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

        return WebView(context).apply {
            setBackgroundColor(Color.parseColor("#1B2340"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            isFocusable = false
            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)
            }
        }
    }
}
