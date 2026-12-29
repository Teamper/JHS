package io.github.teamper.jhs.session

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.activity.result.contract.ActivityResultContract
import java.io.Serializable
import org.json.JSONTokener

data class LoginInput(val site: String, val url: String, val signingIn: Boolean, val privacy: Boolean) : Serializable
data class LoginResult(val completed: Boolean, val token: String?)
internal fun profileName(site: String) = "jhs-session-$site"

class LoginContract : ActivityResultContract<LoginInput, LoginResult>() {
  override fun createIntent(context: Context, input: LoginInput): Intent =
    Intent(context, SessionLoginActivity::class.java).putExtra("login", input)

  override fun parseResult(resultCode: Int, intent: Intent?): LoginResult =
    LoginResult(resultCode == Activity.RESULT_OK, intent?.getStringExtra("authorToken"))
}

class SessionLoginActivity : ComponentActivity() {
  private var page: WebView? = null

  @Suppress("DEPRECATION", "SetJavaScriptEnabled", "RequiresFeature")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val login = intent.getSerializableExtra("login") as? LoginInput
    val target = login?.let { SessionBoundary.url(it.site, it.url, it.signingIn) }
    if (login == null || target == null || !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) { finish(); return }
    if (login.privacy) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)

    fun color(attr: Int) = obtainStyledAttributes(intArrayOf(attr)).let {
      try { it.getColor(0, 0) } finally { it.recycle() }
    }
    val surface = color(android.R.attr.colorBackground)
    val toolbar = color(android.R.attr.colorPrimary)
    val ink = color(android.R.attr.textColorPrimary)
    val accent = color(android.R.attr.colorAccent)
    val panLogin = login.signingIn && login.site == "pan123"
    val layout = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(surface)
    }
    ViewCompat.setOnApplyWindowInsetsListener(layout) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    fun action(label: String) = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
      text = label
      setTextColor(accent)
    }
    val done = action(if (login.signingIn) "完成登录" else "返回 JHS")
    layout.addView(LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      setBackgroundColor(toolbar)
      addView(action("取消").apply { setOnClickListener { finish() } })
      addView(TextView(context).apply {
        text = when (login.site) { "pan123" -> "123 云盘"; "one115" -> "115 云盘"; else -> "JavDB" }
        textSize = 17f
        gravity = Gravity.CENTER
        setTextColor(ink)
      }, LinearLayout.LayoutParams(0, -2, 1f))
      addView(done)
    })
    val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
      isIndeterminate = true
      contentDescription = "正在加载网页"
    }
    layout.addView(progress, LinearLayout.LayoutParams(-1, -2))
    val web = WebView(this)
    WebViewCompat.setProfile(web, profileName(login.site))
    page = web
    web.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      allowFileAccessFromFileURLs = false
      allowUniversalAccessFromFileURLs = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      setSupportMultipleWindows(false)
      javaScriptCanOpenWindowsAutomatically = false
    }
    ProfileStore.getInstance().getOrCreateProfile(profileName(login.site)).cookieManager
      .setAcceptThirdPartyCookies(web, panLogin)
    web.setBackgroundColor(surface)
    val failure = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      visibility = View.GONE
      addView(TextView(context).apply {
        text = "网页加载失败，请检查网络后重试。"
        setTextColor(ink)
      })
      addView(action("重试").apply { setOnClickListener { web.loadUrl(target.toString()) } })
    }
    layout.addView(failure, LinearLayout.LayoutParams(-1, 0, 1f))
    layout.addView(web, LinearLayout.LayoutParams(-1, 0, 1f))
    setContentView(layout)

    var committed = false
    var navigation = 0
    var started: String? = null
    var finishingLogin = false
    fun reset() {
      committed = false
      navigation++
      finishingLogin = false
      done.text = if (login.signingIn) "完成登录" else "返回 JHS"
    }
    fun failed() {
      reset()
      progress.visibility = View.INVISIBLE
      web.visibility = View.GONE
      failure.visibility = View.VISIBLE
    }
    // A redirect or a new document invalidates every outstanding JS result. Read again
    // on exit so a same-document logout or account switch cannot reuse a cached token.
    fun readToken(exit: Boolean = false, back: Boolean = false, retries: Int = 0) {
      if (isDestroyed || isFinishing || finishingLogin) return
      val current = web.url
      if (!SessionBoundary.mayReadPanToken(current, started, committed)) {
        if (back) finish() else if (exit) accountRequired()
        return
      }
      val version = navigation
      finishingLogin = exit
      web.evaluateJavascript(PAN_TOKEN) { result ->
        if (isFinishing || isDestroyed || version != navigation) return@evaluateJavascript
        if (exit) finishingLogin = false
        if (!SessionBoundary.mayReadPanToken(web.url, started, committed)) return@evaluateJavascript
        val token = SessionBoundary.panToken(runCatching { JSONTokener(result).nextValue() as? String }.getOrNull())
        when {
          token != null && exit -> complete(login.site, token)
          back -> finish()
          exit -> accountRequired()
          token != null -> done.text = "已登录 · 完成"
          retries > 0 -> web.postDelayed({
            if (version == navigation) readToken(retries = retries - 1)
          }, 500)
        }
      }
    }
    web.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView, newProgress: Int) {
        progress.isIndeterminate = false
        progress.progress = newProgress
        if (newProgress == 100) progress.visibility = View.INVISIBLE
      }
    }
    web.webViewClient = object : WebViewClient() {
      private fun blocks(request: WebResourceRequest) = request.isForMainFrame &&
        SessionBoundary.url(login.site, request.url.toString(), login.signingIn) == null

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!blocks(request)) return false
        Toast.makeText(this@SessionLoginActivity, "403 · 已阻止离开登录来源", Toast.LENGTH_SHORT).show()
        return true
      }

      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (blocks(request)) WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
          mapOf("Cache-Control" to "no-store"), "403 Forbidden".byteInputStream()) else null

      override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        reset()
        started = url
        if (SessionBoundary.url(login.site, url, login.signingIn) == null) {
          view.stopLoading()
          failed()
          return
        }
        progress.visibility = View.VISIBLE
        failure.visibility = View.GONE
        web.visibility = View.VISIBLE
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) failed()
      }

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame) failed()
      }

      override fun onPageCommitVisible(view: WebView, url: String?) {
        if (failure.visibility == View.VISIBLE || SessionBoundary.url(login.site, url, login.signingIn) == null) return
        // Server redirects can commit at yun without a second onPageStarted.
        if (SessionBoundary.url(login.site, view.url, login.signingIn)?.host != SessionBoundary.https(url)?.host) return
        started = url
        committed = true
        if (panLogin) readToken(retries = 12)
      }
    }
    done.setOnClickListener { if (panLogin) readToken(exit = true) else complete(login.site, null) }
    onBackPressedDispatcher.addCallback(this) {
      if (panLogin) readToken(exit = true, back = true) else finish()
    }
    web.loadUrl(target.toString())
  }

  private fun accountRequired() =
    Toast.makeText(this, "请先在网页中完成 123 云盘登录", Toast.LENGTH_SHORT).show()

  private fun complete(site: String, token: String?) {
    ProfileStore.getInstance().getOrCreateProfile(profileName(site)).cookieManager.flush()
    setResult(RESULT_OK, Intent().putExtra("authorToken", token))
    finish()
  }

  override fun onDestroy() {
    page?.let { web ->
      (web.parent as? LinearLayout)?.removeView(web)
      web.destroy()
    }
    page = null
    super.onDestroy()
  }

  companion object {
    internal const val PAN_TOKEN = """
      (() => {
        if (location.origin !== 'https://yun.123pan.com') return '';
        const valid = v => typeof v === 'string' && /^[!-~]{1,8192}$/.test(v.trim()) &&
          !/[";,]/.test(v) && !['null', 'undefined'].includes(v.trim()) ? v.trim() : '';
        try {
          const direct = valid(localStorage.getItem('authorToken'));
          if (direct) return direct;
        } catch {}
        try {
          const info = JSON.parse(localStorage.getItem('userInfo'));
          const nested = valid(info.authorToken) || valid(info.token);
          if (nested) return nested;
        } catch {}
        for (const part of document.cookie.split(';')) {
          const i = part.indexOf('=');
          if (i <= 0 || !/token/i.test(part.slice(0, i))) continue;
          try {
            const token = valid(decodeURIComponent(part.slice(i + 1)));
            if (token) return token;
          } catch {}
        }
        return '';
      })()
    """
  }
}
