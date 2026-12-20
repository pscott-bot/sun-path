package com.sunpath.tv

import android.service.dreams.DreamService
import android.webkit.WebView

/**
 * The Sun Path screensaver: the bundled page in ?screensaver mode, full screen.
 *
 * Not interactive, so any key press on the remote wakes the TV (the system ends the dream);
 * the page itself needs no input.
 */
class SunPathDream : DreamService() {

    private var webView: WebView? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isInteractive = false
        isFullscreen = true
        isScreenBright = true

        val view = SunPathWeb.createWebView(this)
        webView = view
        setContentView(view)
        view.loadUrl(SunPathWeb.SCREENSAVER_URL)
    }

    override fun onDreamingStarted() {
        super.onDreamingStarted()
        webView?.onResume()
    }

    override fun onDreamingStopped() {
        webView?.onPause()
        super.onDreamingStopped()
    }

    override fun onDetachedFromWindow() {
        webView?.destroy()
        webView = null
        super.onDetachedFromWindow()
    }
}
