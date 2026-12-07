package com.g3console.mobile.browser

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import androidx.appcompat.app.AppCompatActivity
import java.net.URLEncoder

/**
 * Built-in minimalist Via-style WebView browser optimized for DJI Goggles 3 viewing.
 * Used as fallback when Via APK is not installed, or directly from MainActivity.
 */
class ViaBrowserActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var urlInput: EditText
    private var desktopUa = false

    private val homeHtml = """
        <!doctype html>
        <html lang="zh-CN">
        <head>
          <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>
            body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#101419;color:#e8edf2;font-family:sans-serif;padding:20px}
            h1{font-size:42px;margin:0 0 22px;letter-spacing:4px}
            h1 span{color:#4ea1ff}
            .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;width:100%;max-width:420px}
            a{padding:14px 8px;text-align:center;border-radius:10px;background:#182029;border:1px solid #2b3847;color:#dce6f0;text-decoration:none;font-size:14px}
          </style>
        </head>
        <body>
          <h1>V<span>i</span>a</h1>
          <div class="grid">
            <a href="https://m.bilibili.com">哔哩哔哩</a>
            <a href="https://m.youtube.com">YouTube</a>
            <a href="https://github.com">GitHub</a>
            <a href="https://www.baidu.com">百度</a>
            <a href="https://www.bing.com">必应</a>
            <a href="https://www.zhihu.com">知乎</a>
          </div>
        </body>
        </html>
    """.trimIndent()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#101419"))
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#101419"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    if (url != null && !url.startsWith("data:") && !url.startsWith("about:")) {
                        urlInput.setText(url)
                    }
                }
            }
        }

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(12, 10, 12, 10)
            setBackgroundColor(Color.parseColor("#182029"))
        }

        val btnBack = Button(this).apply {
            text = "◀"
            setOnClickListener { if (webView.canGoBack()) webView.goBack() else finish() }
        }
        val btnHome = Button(this).apply {
            text = "⌂"
            setOnClickListener { loadHome() }
        }
        urlInput = EditText(this).apply {
            hint = "搜索或输入网址…"
            setTextColor(Color.WHITE)
            setHintTextColor(Color.parseColor("#8899aa"))
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, actionId, event ->
                if (actionId == EditorInfo.IME_ACTION_GO || event?.keyCode == KeyEvent.KEYCODE_ENTER) {
                    navigate(text.toString())
                    true
                } else false
            }
        }
        val btnUa = Button(this).apply {
            text = "PC"
            setOnClickListener {
                desktopUa = !desktopUa
                webView.settings.userAgentString = if (desktopUa) {
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                } else null
                text = if (desktopUa) "移动" else "PC"
                webView.reload()
            }
        }

        bar.addView(btnBack, LinearLayout.LayoutParams(120, ViewGroup.LayoutParams.WRAP_CONTENT))
        bar.addView(btnHome, LinearLayout.LayoutParams(120, ViewGroup.LayoutParams.WRAP_CONTENT))
        bar.addView(urlInput, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(btnUa, LinearLayout.LayoutParams(140, ViewGroup.LayoutParams.WRAP_CONTENT))

        root.addView(webView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        setContentView(root)

        val initUrl = intent.getStringExtra("url")
        if (!initUrl.isNullOrBlank()) navigate(initUrl) else loadHome()
    }

    private fun loadHome() {
        urlInput.setText("")
        webView.loadDataWithBaseURL("https://via.local/", homeHtml, "text/html", "UTF-8", null)
    }

    private fun navigate(raw: String) {
        val q = raw.trim()
        if (q.isEmpty()) { loadHome(); return }
        val target = when {
            q.startsWith("http://") || q.startsWith("https://") -> q
            Regex("^[\\w-]+\\.[a-z]{2,}", RegexOption.IGNORE_CASE).containsMatchIn(q) -> "https://$q"
            else -> "https://www.bing.com/search?q=${URLEncoder.encode(q, "UTF-8")}"
        }
        webView.loadUrl(target)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
