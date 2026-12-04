package com.vanta.privacywallet

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import androidx.webkit.WebViewAssetLoader

open class WebShellViewClient(
    private val context: Context,
    private val scopeHostProvider: () -> String,
) : WebViewClient() {

    /**
     * Serves the web app that was copied into `src/main/assets/www` by
     * `scripts/bundle-android.mjs`, at the synthetic HTTPS origin
     * `https://appassets.androidplatform.net/assets/www/…`.
     *
     * This is what makes the shipped APK self-contained: the default
     * `WEB_SHELL_URL` points here, so the app boots with no network access and no
     * companion server. Requests for any other domain return null from the
     * loader and fall through to the normal network stack, so pointing
     * `WEB_SHELL_URL` at a dev server still works.
     */
    private val assetLoader: WebViewAssetLoader =
        WebViewAssetLoader.Builder()
            .setDomain(ASSET_DOMAIN)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

    override fun shouldOverrideUrlLoading(
        view: WebView,
        request: WebResourceRequest,
    ): Boolean {
        val url = request.url
        val scheme = url.scheme ?: return false

        // A subframe belongs to the page: the shell frames nothing itself, and
        // only a main-frame link is one the app can act on.
        if (!request.isForMainFrame) return false

        return when (scheme) {
            "solana-wallet" -> {
                // The wallet protocol library reads `window.blur` as proof that
                // the wallet app opened, and falls back to its own timeout when
                // the event never arrives. A WebView never fires it, so a launch
                // that worked dispatches a synthetic one. A launch that failed
                // must not: the wallet did not open.
                if (openInAnotherApp(url)) {
                    view.evaluateJavascript("window.dispatchEvent(new Event('blur'))", null)
                }
                true
            }

            "intent" -> {
                handleIntentScheme(url.toString())
                true
            }

            "blob", "javascript" -> {
                false
            }

            "http", "https" -> {
                if (url.host == scopeHostProvider.invoke()) {
                    false
                } else {
                    openInAnotherApp(url)
                    true
                }
            }

            // Any other scheme is a link this app does not follow. Passing it to
            // ACTION_VIEW let a page choose which handler on the device got the
            // navigation, and with no handler installed it threw instead.
            else -> true
        }
    }

    /**
     * Hand [url] to whichever app on the device claims it.
     *
     * @return false when nothing installed can open it. A device with no wallet
     *         app is the normal case, not an error: the in-app wallet is the
     *         fallback for exactly that device.
     */
    private fun openInAnotherApp(url: Uri): Boolean =
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, url))
            true
        } catch (_: ActivityNotFoundException) {
            false
        }

    companion object {
        /** Must match the domain used in build.gradle.kts and gradle.properties. */
        const val ASSET_DOMAIN = "appassets.androidplatform.net"
    }

    private fun handleIntentScheme(url: String) {
        try {
            val intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
            // A page can name any action, component or package in an intent:
            // URI. Only a plain view intent is a link this app follows, and a
            // page must not be able to name the activity it lands on.
            if (intent.action != Intent.ACTION_VIEW || intent.component != null) return
            if (intent.resolveActivity(context.packageManager) != null) {
                context.startActivity(intent)
            } else {
                val fallback = intent.getStringExtra("browser_fallback_url") ?: return
                val fallbackUri = fallback.toUri()
                // The fallback used to launch any scheme, including file: and
                // intent:. A link may only fall back to the web.
                if (fallbackUri.scheme == "https" || fallbackUri.scheme == "http") {
                    context.startActivity(Intent(Intent.ACTION_VIEW, fallbackUri))
                }
            }
        } catch (_: Exception) {
            // No handler available: silently ignore
        }
    }
}
