/* ── MainActivity · 星海FM 安卓壳 ────────────────────────
 * 只做三件事：连哪台电脑、把网页装进 WebView、把播放状态告诉前台服务。
 * 界面、数据、播放全部由 tools/serve.js + 现有 web 层负责。
 */
package com.xinghai.fm

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.provider.Settings
import android.text.InputType
import android.view.ActionMode
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.FileInputStream
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {

    companion object {
        const val PREFS = "fm"
        const val KEY_BASE = "base"
        private const val BG = 0xFF05070E.toInt()
        private const val NOTI_PERM = 11
        private const val MAX_MS = 24L * 60 * 60 * 1000

        /* 服务器地址：前台服务在界面不在场时也要用（补站内相对路径的封面地址），
           所以从 prefs 里读，别只认还活着的 Activity */
        fun baseOf(ctx: Context): String =
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_BASE, "") ?: ""

        @Volatile
        var current: MainActivity? = null

        /* 界面不在场（Activity 被回收 / 重建中）时原生音频事件（ended / error）先存这里，
           等新界面加载完（Bridge.ready）再补发给网页；避免回调绑在旧 Activity 上直接丢掉 */
        private val pendingAudioJs = AudioJsQueue()

        /** 线程安全：AudioPlayer 回调在主线程、Service 命令在任意线程、Bridge.ready 在 JavaBridge 线程都可能调用 */
        fun dispatchAudioJs(code: String) {
            val host = current
            if (host == null || host.isFinishing || host.isDestroyed || !host.webReady || host.web == null) {
                pendingAudioJs.add(code)
                return
            }
            host.runOnUiThread {
                if (host.isFinishing || host.isDestroyed || host.web == null || !host.webReady) {
                    pendingAudioJs.add(code)
                    return@runOnUiThread
                }
                runCatching { host.web?.evaluateJavascript(code, null) }
            }
        }

        /** 页面就绪：把加载期间攒下的原生音频事件按顺序补发（调用方需已置 webReady=true） */
        fun flushPendingAudioJs(host: MainActivity) {
            if (host.isFinishing || host.isDestroyed || host.web == null || !host.webReady) return
            while (true) {
                val items = pendingAudioJs.drain()
                if (items.isEmpty()) return
                for (code in items) {
                    runCatching { host.web?.evaluateJavascript(code, null) }
                }
            }
        }
    }

    private lateinit var root: FrameLayout
    private var web: WebView? = null
    /* 当前页面的 JS 是否已把 FM.android 挂好（android.js 结束时调 Bridge.ready）。
       页面还在加载 / 刚换页时原生事件不能直接 evaluateJavascript，否则发给空页面就没了 */
    @Volatile private var webReady = false
    private var offline: View? = null
    private var customView: View? = null
    private var customCallback: WebChromeClient.CustomViewCallback? = null
    private val ui = Handler(Looper.getMainLooper())
    /* 会话 cookie 的本地副本：CookieManager 只能在主线程碰，
       而封面拦截发生在 WebView 的 IO 线程，所以在这里缓存一份给拦截层用。
       页面加载完成、种完 cookie 时各刷新一次（服务端滑动续期后也不会太旧） */
    @Volatile private var coverCookie = ""
    /* 换服务器后静默重登用；网页本体走 WebView，不经这里 */
    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()
    }
    /* 下载状态变化 / 进度 → 让网页刷新「下载管理」和曲目上的已下载标记（500ms 合帧，
       同一批变化只排一次，别让一次批量完成排出一串 evaluateJavascript） */
    private var pushQueued = false
    private val pushDlState = Runnable {
        pushQueued = false
        web?.evaluateJavascript("window.FM && FM.android && FM.android.onChange()", null)
    }
    private val onDlChanged: () -> Unit = {
        if (!pushQueued) {
            pushQueued = true
            ui.postDelayed(pushDlState, 500)
        }
    }

    private var loadFailed = false
    /* JS 桥线程（resetBackConfirm）也会写，用 @Volatile 保证返回键在 UI 线程读到最新值 */
    @Volatile
    private var lastBack = 0L
    private var authRetried = false
    /* 用户主动退出登录：之后任何一次 /__auth 导航都不许再把 prefs 里的 token 种回 cookie，
       否则退出去又被「补种」拉回主页（表现为退出登录后自动登录） */
    private var loggingOut = false
    /* 网页上报的「这次长按允许选字」：只对输入框和 .selectable 纯文字为 true。
       由 JS 线程写、触摸线程读，用 @Volatile 保证看见最新值。
       默认 true：登录页（/__auth 是独立 HTML，不加载 android.js）等没有上报的页面
       必须保持原生行为，否则用户名/密码框连长按粘贴都点不出来 */
    @Volatile
    private var selectAllowed = true

    /* 系统栏是否跟随「深色页面」：电台播放页和全屏播放页是深色的（云听的全屏播放器也是深色），
       浅色主题下若状态栏 / 导航栏还是浅色，就会出现浅色系统栏夹着深色播放器。
       网页进入这两类页面时调 setDarkChrome(true)，离开时调 false。 */
    private var darkChrome = false

    /* 深色页面最近一次传过来的底色（切外观时用来复位系统栏） */
    private var chromeColor: Int? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        root = FrameLayout(this)
        ThemePrefs.apply(this, root)

        setContentView(root)
        /* 进程里已有原生播放器（Activity 被系统回收后重建 / 切回）：接过来继续用，
           回调指向新 Activity，并恢复每秒状态回推 */
        AudioPlayer.current?.let { ap ->
            bindAudio(ap)
            audio = ap
            ap.refreshStateCache()
            if (ap.isPlaying) startAudioTick()
        }
        askNotificationPermission()
        Dl.watch(onDlChanged)          /* 条目/状态变化 */
        Dl.watchProgress(onDlChanged)  /* 每秒的字节进度 */
        /* 在线更新：下载状态只在原生这边，进度统一回推给网页弹窗 */
        Updater.init(this)
        Updater.onProgress = { json ->
            js("window.FM && FM.android && FM.android.onUpdateProgress(" + JSONObject.quote(json) + ")")
        }
        if (serverBase().isEmpty()) showSetup() else mountWeb()
    }

    /* ── 服务器地址 ── */
    fun serverBase(): String = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_BASE, "") ?: ""

    /* 系统栏配色：跟随当前页面底色。
       深色页面（电台播放页 / 全屏播放页）用深色系统栏 + 浅色图标；
       其余页面回到外观设置决定的那套（浅色主题下是浅色系统栏 + 深色图标）。
       状态栏图标明暗和颜色一起改，只改颜色会出现「白字压白底」。 */
    private fun applyChrome(darkColor: Int?) {
        if (darkChrome && darkColor != null) {
            window.statusBarColor = darkColor
            window.navigationBarColor = darkColor
            if (Build.VERSION.SDK_INT >= 23) {
                var flags = window.decorView.systemUiVisibility
                flags = flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
                if (Build.VERSION.SDK_INT >= 26) {
                    flags = flags and View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR.inv()
                }
                window.decorView.systemUiVisibility = flags
            }
        } else {
            ThemePrefs.apply(this, root)
        }
    }

    /* 网页调：进入 / 离开深色页面时同步系统栏。
       color 是页面底色（十六进制），传 null 就用外观主题那套。
       最近一次的深色底色记在 chromeColor 里：切外观时要用它把系统栏刷回深色，
       不能写死一个色值——电台页是 #020b1f，全屏播放页是 #05070e。 */
    fun setDarkChrome(on: Boolean, color: String?) {
        runOnUiThread {
            if (darkChrome == on && (color == null || !darkChrome)) return@runOnUiThread
            darkChrome = on
            val c = if (on && !color.isNullOrBlank()) {
                runCatching { Color.parseColor(color) }.getOrNull()
            } else null
            if (c != null) chromeColor = c
            applyChrome(c)
        }
    }

    /* 封面接口的路径前缀。base 允许带子路径（http://host/fm），
       这种情况下 <img> 的 path 是 /fm/api/cover/…，不能只认 /api/cover/ */
    private fun coverPrefix(): String {
        val p = runCatching { Uri.parse(serverBase()).path }.getOrNull().orEmpty()
        return p.trimEnd('/') + "/api/cover/"
    }

    private fun saveBase(v: String) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_BASE, v).apply()
    }

    /* 用户可能只打 192.168.1.8:8080，补全协议、去掉末尾斜杠 */
    private fun normalize(raw: String): String {
        var s = raw.trim()
        if (s.isEmpty()) return ""
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s
        return s.trimEnd('/')
    }

    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), NOTI_PERM)
        }
    }

    /* ── 首次配置 ── */
    private fun showSetup() {
        web?.let { runCatching { root.removeView(it); it.destroy() } }
        web = null
        webReady = false
        root.removeAllViews()

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        box.addView(TextView(this).apply {
            text = "星海 FM"
            textSize = 26f
            setTextColor(ThemePrefs.primary(this@MainActivity))
            gravity = Gravity.CENTER_HORIZONTAL
        }, lp())
        box.addView(TextView(this).apply {
            text = "连接电脑上的星海 FM 服务"
            textSize = 13f
            setTextColor(ThemePrefs.secondary(this@MainActivity))
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, dp(8), 0, dp(24))
        }, lp())

        val input = EditText(this).apply {
            hint = "http://192.168.1.8:8080"
            setSingleLine(true)
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setTextColor(ThemePrefs.primary(this@MainActivity))
            setHintTextColor(ThemePrefs.hint(this@MainActivity))
        }
        box.addView(input, lp())

        box.addView(TextView(this).apply {
            text = "先在电脑上运行：node tools/serve.js 8080\n手机与电脑需在同一局域网（或已配好隧道）"
            textSize = 11.5f
            setTextColor(ThemePrefs.hint(this@MainActivity))
            setPadding(0, dp(14), 0, dp(22))
            setLineSpacing(dp(4).toFloat(), 1f)
        }, lp())

        box.addView(Button(this).apply {
            text = "连接"
            setOnClickListener {
                val b = normalize(input.text.toString())
                if (b.isEmpty()) {
                    toast("请填写电脑上的服务地址")
                    return@setOnClickListener
                }
                saveBase(b)
                mountWeb()
            }
        }, lp())

        root.addView(box, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    /* ── WebView ── */
    /* 不建文本选择 ActionMode：页面里的选字手柄和「复制/全选/分享」工具栏都由它派生，
       关掉就从原生这层断掉。只有网页上报 selectAllowed（输入框内、或 .selectable 纯文字上）时放行，
       否则搜索框、资源库地址输入框会连长按粘贴都用不了。
       两个重载都要覆写：View 的单参内部虽然会转到双参，但 WebView 自己覆写了单参，
       内部路径不一定再回到这里（补上零成本，别指望它去猜） */
    private inner class NoSelectWeb(ctx: Context) : WebView(ctx) {
        override fun startActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
            if (!selectAllowed) return null
            return super.startActionMode(callback, type)
        }

        @Suppress("DEPRECATION")
        override fun startActionMode(callback: ActionMode.Callback?): ActionMode? {
            if (!selectAllowed) return null
            return super.startActionMode(callback)
        }
    }

    @Suppress("SetJavaScriptEnabled")
    private fun mountWeb() {
        web?.let { runCatching { root.removeView(it); it.destroy() } }
        web = null
        webReady = false
        root.removeAllViews()
        offline = null

        val w = NoSelectWeb(this)
        web = w
        w.setBackgroundColor(BG)
        w.overScrollMode = View.OVER_SCROLL_NEVER
        w.isVerticalScrollBarEnabled = false
        /* 压掉原生的长按 contextmenu（图片/链接的「保存图片」「打开链接」）。
           选区本身在渲染进程里起、不走 View.performLongClick，所以这里拦不住选字——
           那道防线是上面的 NoSelectWeb.startActionMode 加网页层的 user-select:none。
           返回 true = 消费长按，因此「允许选字」的位置返回 false：
           网页报过 selectAllowed，或者命中输入框（EDIT_TEXT，交给网页自己弹粘贴/选择菜单） */
        w.setOnLongClickListener {
            val editable = w.hitTestResult.type == WebView.HitTestResult.EDIT_TEXT_TYPE
            !(selectAllowed || editable)
        }
        with(w.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false     // 连播下一集不能等用户再点一次
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100                              // 别跟着系统字号把布局撑坏
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            allowFileAccess = false
            allowContentAccess = false
            /* 页面可能是 https（公网隧道），已下载曲目走 http://127.0.0.1 本机文件，需放行混合内容 */
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        /* 切后台时页面不可见，WebView 默认会被当成「可随手回收」的渲染进程（waivedWhenNotVisible）。
           播放时渲染进程得一直活着，否则回来要重建画面和媒体管线，表现就是「黑一下 + 声音断一下」。
           这里不让「不可见」成为降级理由：常驻一个渲染进程，内存代价很小。 */
        if (Build.VERSION.SDK_INT >= 26) {
            w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, false)
        w.addJavascriptInterface(Bridge(), "fmAndroid")

        w.webViewClient = object : WebViewClient() {
            /* 封面走本地磁盘缓存：同一张图只在第一次真联网，之后永远读本地文件。
               拦本地资源库的 /api/cover/ 和网易云在线封面图片节点（p*.music.126.net），
               页面、脚本、媒体流一概不碰。
               这个方法在 WebView 的 IO 线程，允许同步读写（Covers.get 内部也是同步下载） */
            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                if (!req.method.equals("GET", true)) return null
                val u = req.url
                val url = u.toString()
                val f = when {
                    u.path.orEmpty().startsWith(coverPrefix()) ->
                        /* 只用主线程维护的那份副本：这里在 WebView 的 IO 线程，别去碰 CookieManager */
                        Covers.get(this@MainActivity, url, coverCookie)
                    /* 在线音乐封面是公开 CDN 图片，不用 fm cookie；失败返回 null 让 WebView 直连 */
                    Covers.isOnlineCover(url) ->
                        Covers.get(this@MainActivity, url, "")
                    else -> null
                } ?: return null
                return coverResponse(f, url)
            }

            /* 命中封面缓存后的响应（本地封面 / 在线封面共用）：
               顺手给 WebView 自己也留一份，双重保险 */
            private fun coverResponse(f: java.io.File, url: String): WebResourceResponse? {
                return runCatching {
                    WebResourceResponse(Covers.mimeOf(url), null, FileInputStream(f)).apply {
                        setResponseHeaders(
                            mapOf(
                                "cache-control" to "max-age=604800",
                                "content-length" to f.length().toString()
                            )
                        )
                    }
                }.getOrNull()
            }

            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url.toString()
                val base = serverBase()
                if (base.isNotEmpty() && url.startsWith(base)) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                return true
            }

            /* 换页时先恢复成「允许选字」：主页跳登录页（/__auth 不加载 android.js）后
               收不到新上报，残留的 false 会把登录框的长按粘贴一起禁掉 */
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                selectAllowed = true
                webReady = false
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (req.isForMainFrame) {
                    loadFailed = true
                    showOffline()
                }
            }

            override fun onPageFinished(view: WebView, url: String) {
                applyWebTheme()
                /* 页面每次加载完刷新一次 cookie 副本（服务端滑动续期会换新 cookie）；
                   这里在主线程，可以安全调 CookieManager */
                coverCookie = runCatching {
                    CookieManager.getInstance().getCookie(serverBase()).orEmpty()
                }.getOrNull().orEmpty()
                if (!loadFailed) hideOffline()
                if (!url.contains("/__auth")) {
                    /* 主页已经加载成功过：之后再被赶到登录页就是会话真没了（或用户点了退出），
                       不能再补种 cookie，那等于把刚清掉的登录态又恢复回来 */
                    authRetried = true
                    return
                }
                /* 兜底：启动后第一次就被跳到登录页（cookie 竞态），补种 cookie 再刷一次。
                   用户主动退出登录（loggingOut）时这条必须让路：token 已从 prefs 删掉，
                   但删除和页面跳转之间仍可能有一帧旧页面，别赌这个竞态 */
                if (!authRetried && !loggingOut &&
                    getSharedPreferences(PREFS, MODE_PRIVATE).getString("token", "").orEmpty().isNotEmpty()
                ) {
                    authRetried = true
                    applyAuthCookies { runOnUiThread { view.loadUrl(serverBase() + "/") } }
                }
            }
        }

        w.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View, callback: CustomViewCallback) = showVideo(view, callback)
            override fun onHideCustomView() = hideVideo()
        }

        root.addView(w, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        load()
    }

    private fun openDownloads() {
        runCatching { startActivity(Intent(this, DownloadsActivity::class.java)) }
    }

    private fun applyWebTheme() {
        val dark = ThemePrefs.isDark(this)
        val css = if (dark) "" else """
            :root {
              --bg:#f5f7fb; --bg-2:#eef2f7; --panel:rgba(255,255,255,.86);
              --panel-2:rgba(15,23,42,.055); --panel-3:rgba(15,23,42,.09);
              --line:rgba(15,23,42,.12); --line-2:rgba(15,23,42,.2);
              --txt:#172033; --txt-2:#526078; --dim:#71809a; --dim-2:#93a0b4;
              --shadow-1:0 10px 30px -12px rgba(31,41,55,.2);
              --shadow-2:0 26px 60px -28px rgba(31,41,55,.28);
              color-scheme:light;
            }
            html,body { background:#f5f7fb; color:#172033; }
            .bg { background:radial-gradient(1200px 700px at 12% -10%,#dff7fb 0%,transparent 60%),radial-gradient(900px 600px at 96% 0%,#eee5fb 0%,transparent 55%),linear-gradient(180deg,#f5f7fb,#eef2f7 70%,#f5f7fb); }
            .bg-grid { opacity:.22; }
            .bg-vignette { background:radial-gradient(120% 90% at 50% 0%,transparent 40%,rgba(255,255,255,.5) 100%); }
            .sidebar { background:linear-gradient(180deg,rgba(255,255,255,.94),rgba(244,247,251,.96)); }
            .topbar.scrolled,.m-tabs,.stats-head { background:rgba(245,247,251,.96) !important; }
            .hw .topbar.scrolled { background:rgba(245,247,251,.78) !important; }
            .menu-pop,.modal,.vol-pop { background:rgba(255,255,255,.96); box-shadow:0 30px 60px -20px rgba(31,41,55,.25); }
            .modal { background:linear-gradient(180deg,#ffffff,#f5f7fb); }
            .lib-loading,.scan-mask { background:radial-gradient(120% 95% at 50% 38%,rgba(245,247,251,.94),rgba(238,242,247,.98)) !important; }
            .scrub-tip { background:rgba(255,255,255,.96); color:#172033; }
            select.input { color-scheme:light; }
            select.input option { background:#fff; color:#172033; }
            .chip { color:#526078; background:rgba(255,255,255,.72); border-color:rgba(15,23,42,.14); }
            .chip.on { color:#08202a; background:linear-gradient(100deg,#a5f3fc,#c4b5fd); border-color:transparent; }
            .chip b { color:inherit; }
            .icon-btn:hover,.chip:hover,.btn:hover { color:#172033; background:rgba(15,23,42,.08); }
            .btn.danger,.dl-bar-btn.danger,.menu-item.danger { color:#b4233c; border-color:rgba(180,35,60,.24); background:rgba(180,35,60,.07); }
            .menu-item.tall:hover .menu-label { color:#172033; }
            .toast { color:#172033; background:rgba(255,255,255,.97); border-color:rgba(15,23,42,.16); box-shadow:0 18px 40px -18px rgba(31,41,55,.3); backdrop-filter:none; -webkit-backdrop-filter:none; }
            .toast .i { color:#087f9b; }
            .toast.warn .i { color:#b45309; }
            .toast .toast-act { color:#08202a; background:linear-gradient(100deg,#a5f3fc,#c4b5fd); }
            .nav-item.active,.cat-item.active,.search-tab.on,.track.active .tk-name,.q-item.on,.menu-item:hover { color:#172033; }
            .card-badge,.card-fav { background:rgba(255,255,255,.84) !important; color:#526078; }
            .card-badge.done { background:rgba(220,252,231,.92) !important; color:#16734a; }
            .m-quick-item { border-color:rgba(15,23,42,.12); background:rgba(255,255,255,.72); }
            .m-quick-item:active,.m-tabs-btn:active { background:rgba(15,23,42,.08); }
            .track-toolbar { background:linear-gradient(180deg,rgba(255,255,255,.96),rgba(245,247,251,.9) 70%,transparent) !important; }
            .playerbar { background:rgba(255,255,255,.92); border-color:rgba(15,23,42,.12); }
            .pb-progress,#shScrub .scrub-track { background:rgba(15,23,42,.16) !important; }
            .pb-progress-fill,#shScrub .scrub-fill { background:linear-gradient(90deg,#526078,#172033) !important; }
            #shScrub .scrub-buf { background:rgba(15,23,42,.24) !important; }
            .sheet,.queue-panel { background:#f5f7fb !important; }
            .sheet { background:radial-gradient(120% 80% at 50% 0%,#ffffff,#eef2f7 70%) !important; }
            .queue-panel { background:linear-gradient(180deg,#ffffff,#eef2f7) !important; }
            .queue-panel::before { background:rgba(15,23,42,.28) !important; }
            .drawer-mask,.modal-mask { background:rgba(15,23,42,.25); }
            .sheet .v-btn,.sheet .icon-btn { color:#526078; }
            .sheet-meta p,.sheet-scrub-row .tnum { color:#71809a; }
            .fav-tag { color:#9a5b00; background:rgba(245,158,11,.12); }
            .scan-mask,.lib-loading { background-color:#f5f7fb !important; background-image:none !important; backdrop-filter:none !important; -webkit-backdrop-filter:none !important; }
            .scan-mask.show,.lib-loading.show { opacity:1 !important; visibility:visible !important; }
            .scan-mask .lib-loading-name,.lib-loading .lib-loading-name { color:#172033 !important; text-shadow:none; }
            .scan-mask .lib-loading-hint,.lib-loading .lib-loading-hint { color:#526078 !important; text-shadow:none; letter-spacing:.04em; }
            .scan-mask .lib-loading-orbit i,.lib-loading .lib-loading-orbit i { border-color:rgba(8,127,155,.28) !important; }
            .scan-mask .lib-loading-orbit i:nth-child(2),.lib-loading .lib-loading-orbit i:nth-child(2) { border-color:rgba(104,81,163,.28) !important; }
            .scan-mask .lib-loading-orbit i:nth-child(3),.lib-loading .lib-loading-orbit i:nth-child(3) { border-color:rgba(15,23,42,.12) !important; }
            .link-state,.side-lib-btn,.lib-row,.lib-mode,.share-opt,.share-search,.about-row { background:rgba(255,255,255,.72); color:#526078; border-color:rgba(15,23,42,.12); }
            .lib-drawer { background:linear-gradient(180deg,#ffffff,#eef2f7); border-color:rgba(15,23,42,.12); box-shadow:-24px 0 60px -32px rgba(31,41,55,.32); }
            .lib-drawer-mask { background:rgba(15,23,42,.28); }
            .lib-drawer-head,.lib-drawer-foot { border-color:rgba(15,23,42,.12); }
            .lib-drawer-title h3,.lib-info b,.lib-cur { color:#172033; }
            .lib-drawer-tip { background:rgba(15,23,42,.04); color:#526078; }
            .lib-ico { background:rgba(15,23,42,.06); color:#087f9b; }
            .lib-cur { background:rgba(34,211,238,.12); border-color:rgba(8,127,155,.28); }
            .lib-share { color:#6841a5; background:rgba(139,92,246,.1); border-color:rgba(104,65,165,.28); }
            .lib-info em { color:#b45309; }
            .link-state.auth { background:rgba(255,138,101,.12); color:#b45309; border-color:rgba(180,83,9,.25); }
            .side-lib-btn.remote .lib-txt small { color:#16876e; }
            .side-lib-btn.remote .lib-badge::after { box-shadow:0 0 0 2px #f5f7fb; }
            .lib-row:hover,.lib-pick .lib-row:not(.current):active,.share-user:hover { background:rgba(15,23,42,.06); }
            .lib-row.current,.lib-mode.on,.share-opt:has(input:checked) { background:rgba(34,211,238,.12); color:#087f9b; }
            .about-ver { color:#087f9b; background:rgba(34,211,238,.12); border-color:rgba(8,127,155,.28); }
            .btn,.dl-bar-btn,.am-pager-btn,.seg-btn { color:#526078; background:rgba(255,255,255,.72); border-color:rgba(15,23,42,.14); }
            .btn-primary,.seg-btn.active,.dl-bar-btn.primary { color:#08202a; background:linear-gradient(100deg,#a5f3fc,#c4b5fd); border-color:transparent; }
            .btn:hover,.dl-bar-btn:hover,.am-pager-btn:hover,.seg-btn:hover { color:#172033; background:rgba(15,23,42,.08); }
            .stats-hero,.stats-detail,.stats-top { background:linear-gradient(180deg,#ffffff,#eef2f7) !important; border-color:rgba(15,23,42,.12); box-shadow:0 26px 60px -34px rgba(31,41,55,.22); }
            .stats-hero::after,.stats-top::after { background:linear-gradient(90deg,transparent,rgba(15,23,42,.18),transparent); }
            .stats-hero::before { background:radial-gradient(120% 88% at 50% -18%,rgba(34,211,238,.16),rgba(139,92,246,.1) 44%,transparent 74%); }
            .stats-title,.top-title { background:linear-gradient(120deg,#087f9b 0%,#6851a3 55%,#b04478 100%); -webkit-background-clip:text; background-clip:text; }
            .stats-detail .detail-head:hover .detail-title { color:#172033; }
            .hbar.on .hbar-lab { color:#087f9b; }
            .hero-foot { border-top-color:rgba(15,23,42,.1); }
            .drow { border-bottom-color:rgba(15,23,42,.08); }
            .drow .d-bar { background:rgba(15,23,42,.08); }
            .drow .d-bar i { background:linear-gradient(90deg,#0891b2,#7656b4); }
            .top-empty { border-color:rgba(15,23,42,.16); background:rgba(15,23,42,.025); }
            .top-rank { color:#526078; border-color:rgba(15,23,42,.12); }
            .top-rank.r2,.top-rank.r3 { color:#087f9b; border-color:rgba(8,127,155,.3); background:rgba(34,211,238,.1); }
            .chart-line { background:rgba(15,23,42,.08); }
            .chart-line.base { background:rgba(15,23,42,.16); }
            .hbar-track,.am-track { background:rgba(15,23,42,.08); }
            .hbar.on .hbar-track { background:rgba(34,211,238,.12); }
            .top-row { border-bottom-color:rgba(15,23,42,.08); }
            .top-row[data-open="1"]:hover { background:rgba(15,23,42,.05); }
            .top-row.lead { background:linear-gradient(90deg,rgba(34,211,238,.1),rgba(139,92,246,.06) 52%,transparent); }
            .detail-head:hover .detail-title,.top-row[data-open="1"] .top-title { color:#172033; }
            .share-search { background:rgba(255,255,255,.86); }
            .am-row { background:rgba(255,255,255,.72); }
            .am-row:hover { background:rgba(15,23,42,.05); }
            .am-pager-btn { color:#526078; }
            .modal-mask { background:rgba(15,23,42,.25) !important; }
        """.trimIndent().replace("\n", " ").replace("'", "\\'")
        val script = "(function(){var id='fmAndroidTheme';var e=document.getElementById(id);if(e)e.remove();var s=document.createElement('style');s.id=id;s.textContent='" + css + "';document.head.appendChild(s);})();"
        web?.evaluateJavascript(script, null)
    }

    private fun load() {
        loadFailed = false
        /* 先把会话 cookie 写好（带回调），再加载，避免导航早于 cookie 生效 */
        applyAuthCookies { runOnUiThread { web?.loadUrl(serverBase() + "/") } }
    }

    /* 从 prefs 读取 token/uid，种成 fm_sess / fm_uid，完成后回调 */
    private fun applyAuthCookies(onDone: () -> Unit) {
        val p = getSharedPreferences(PREFS, MODE_PRIVATE)
        val token = p.getString("token", "").orEmpty()
        val base = serverBase()
        if (token.isEmpty() || base.isEmpty()) { onDone(); return }
        val uid = p.getString("uid", "").orEmpty()
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        /* 种完 cookie 同步一份给封面拦截层用（见 coverCookie），它不在主线程读 CookieManager */
        fun syncCookie() {
            coverCookie = runCatching { cm.getCookie(base).orEmpty() }.getOrNull().orEmpty()
        }
        cm.setCookie(base, "fm_sess=" + token + "; Path=/", null)
        if (uid.isNotEmpty()) {
            cm.setCookie(base, "fm_uid=" + uid + "; Path=/") { _ -> cm.flush(); syncCookie(); onDone() }
        } else {
            cm.flush(); syncCookie(); onDone()
        }
    }

    /* ── 连不上电脑：给一张能自己救回来的页面 ── */
    private fun showOffline() {
        if (offline != null) return
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(ThemePrefs.background(this@MainActivity))
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        box.addView(TextView(this).apply {
            text = Msg.NET_FAIL
            textSize = 17f
            setTextColor(ThemePrefs.primary(this@MainActivity))
            gravity = Gravity.CENTER_HORIZONTAL
        })
        box.addView(TextView(this).apply {
            text = serverBase()
            textSize = 12f
            setTextColor(0xFF7A869E.toInt())
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, dp(10), 0, dp(6))
        })
        box.addView(TextView(this).apply {
            text = "确认电脑上已运行 tools/serve.js，且手机和电脑在同一网络"
            textSize = 11.5f
            setTextColor(0xFF59637A.toInt())
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, 0, 0, dp(22))
        })
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        row.addView(Button(this).apply {
            text = "重试"
            setOnClickListener { load() }
        })
        row.addView(Button(this).apply {
            text = "更换地址"
            setOnClickListener { showServerDialog() }
        })
        row.addView(Button(this).apply {
            text = "离线播放已下载"
            setOnClickListener { openDownloads() }
        })
        box.addView(row)
        offline = box
        root.addView(box, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun hideOffline() {
        offline?.let { root.removeView(it) }
        offline = null
    }

    /* ── 视频全屏 ── */
    @Suppress("DEPRECATION")
    private fun showVideo(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (customView != null) {
            callback.onCustomViewHidden()
            return
        }
        customView = view
        customCallback = callback
        root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        web?.visibility = View.GONE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        immersive(true)
    }

    /* 沉浸式：藏状态栏和导航栏，下拉临时唤出 */
    @Suppress("DEPRECATION")
    private fun immersive(on: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(!on)
            window.insetsController?.apply {
                if (on) {
                    hide(WindowInsets.Type.systemBars())
                    systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                } else {
                    show(WindowInsets.Type.systemBars())
                }
            }
        } else if (on) {
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE)
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
        }
    }

    private fun hideVideo() {
        val v = customView ?: return
        customView = null
        root.removeView(v)
        web?.visibility = View.VISIBLE
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        immersive(false)
        customCallback?.onCustomViewHidden()
        customCallback = null
    }

    /* ── 全屏：网页那边只负责把画面铺满，系统栏和横屏由这里管 ── */
    private var appFullscreen = false

    fun setFullscreen(on: Boolean) {
        runOnUiThread {
            if (appFullscreen == on) return@runOnUiThread
            appFullscreen = on
            if (on) {
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                immersive(true)
            } else {
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                immersive(false)
            }
        }
    }

    /* 返回键：先让网页处理（关播放页 / 抽屉 / 搜索 / 回频道首页）。
       网页返回 true = 这一下被界面消化；返回 false = 已在频道首页，走 leave() 的双击确认
       （第一次提示，2 秒内再按一次才退后台 / 退出），不再走 WebView 历史（否则会退回刚才的专辑/搜索等子页）。
       页面还没加载到带 FM.android 的网页（登录页等）时结果为 none，保持原来的历史/退出兜底。 */
    override fun onBackPressed() {
        if (customView != null) {
            hideVideo()
            return
        }
        val w = web
        if (w == null) {
            if (offline != null) {
                leave()
                return
            }
            super.onBackPressed()
            return
        }
        w.evaluateJavascript("(window.FM && FM.android && typeof FM.android.back === 'function') ? String(FM.android.back()) : 'none'") { value ->
            val v = value?.trim('"') ?: ""
            when (v) {
                "true" -> { lastBack = 0L; return@evaluateJavascript }
                "false" -> leave()
                /* none（登录页等还没带 FM.android）/ null（页面跳转、JS 异常）都走历史兜底 */
                else -> if (w.canGoBack()) w.goBack() else leave()
            }
        }
    }

    /* 最后一次返回：在频道首页再按返回要离开 App（退后台 / 退出）时，一律要求按两次——
     * 第一次只给提示，2 秒内再按一次才真的离开（和常见 App 的「再按一次返回键退出」一致）。
     *   通知栏上还有这一集（播放中，或被打断后停在暂停）→ 第二次退回后台，界面留着
     *   什么都没有（刚启动、没播过） → 第二次退出
     * 以前只有「正在播放」才留：暂停态 finish 之后服务与通知栏还在，但网页和 JS 桥
     * 都拆了，通知栏的播放键只能走「先把指令存起来、再从 Service 起 Activity」——
     * 后半句会被 10+ 的后台启动限制静默拒绝（见 OpenActivity 注释），
     * 表现就是「点了播放没反应、也不出声，进 App 才恢复」。
     * 所以只要通知栏还有可接着播的内容，就保留界面这条执行通道。
     * 真要退出：从最近任务里划掉（PlaybackService.onTaskRemoved 会把服务和通知一起收掉）。 */
    private fun leave() {
        val svc = PlaybackService.current
        val hasTrack = svc != null && svc.hasTrack
        val blocked = hasTrack && notificationsBlocked()
        val keepBg = hasTrack && !blocked
        val now = System.currentTimeMillis()
        if (now - lastBack >= 2000) {
            lastBack = now
            toast(if (keepBg) Msg.BACK_CONFIRM_BG else Msg.BACK_CONFIRM_EXIT)
            return
        }
        lastBack = 0L
        if (keepBg) {
            moveTaskToBack(true)
            return
        }
        if (blocked) {
            /* 通知被系统关掉时「后台继续播」照样是有声音没入口：这种就直接停播退出 */
            web?.evaluateJavascript("window.FM && FM.player && FM.player.pause && FM.player.pause()", null)
            toast(Msg.NO_NOTI_STOPPED)
            finish()
            return
        }
        finish()
    }

    /* 通知被用户/系统关掉了吗（13+ 未授权，或用户手动关了通知） */
    private fun notificationsBlocked(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED
        ) return true
        return runCatching {
            getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() == false
        }.getOrDefault(false)
    }

    /* ── 服务器设置 ──
       和登录页一致：下拉只列名字（生产 / 测试 / 自定义），地址藏在 tooltip 上。
       换服务器后旧 token 不作数，拿登录页记住的账号密码静默重登一次，
       省得用户又要在网页登录页里重输 */
    fun showServerDialog() {
        runOnUiThread {
            val p = getSharedPreferences(PREFS, MODE_PRIVATE)
            val dialogContext = ContextThemeWrapper(this, if (ThemePrefs.isDark(this)) android.R.style.Theme_Material_Dialog_Alert else android.R.style.Theme_Material_Light_Dialog_Alert)
            val saved = serverBase()
            var base = if (saved.isEmpty()) Servers.list[0].second else saved
            var custom = Servers.list.none { it.second == base }

            val pick = TextView(this).apply {
                textSize = 14f
                setTextColor(ThemePrefs.primary(this@MainActivity))
                setPadding(dp(12), dp(11), dp(12), dp(11))
                background = GradientDrawable().apply {
                    cornerRadius = dp(10).toFloat()
                    setColor(if (ThemePrefs.isDark(this@MainActivity)) 0x1AFFFFFF else 0x0D0F172A)
                    setStroke(dp(1), if (ThemePrefs.isDark(this@MainActivity)) 0x33FFFFFF else 0x220F172A)
                }
            }
            val input = EditText(this).apply {
                hint = "http://192.168.1.8:8080"
                setText(base)
                setTextColor(ThemePrefs.primary(this@MainActivity))
                setHintTextColor(ThemePrefs.hint(this@MainActivity))
                setSingleLine(true)
                inputType = InputType.TYPE_TEXT_VARIATION_URI
                setSelection(text.length)
            }
            val box = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(22), dp(8), dp(22), 0)
            }
            box.addView(pick, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            box.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })

            fun current() = normalize(if (custom) input.text.toString() else base)
            fun refresh() {
                pick.text = "服务器：" + (if (custom) "自定义" else Servers.nameOf(base)) + "  ▾"
                /* tooltip 要 API 26+；低版本靠长按 toast 兜底 */
                if (Build.VERSION.SDK_INT >= 26) pick.tooltipText = current().ifEmpty { null }
                input.visibility = if (custom) View.VISIBLE else View.GONE
            }
            pick.setOnLongClickListener {
                val u = current()
                if (u.isEmpty()) false else { toast(u); true }
            }
            pick.setOnClickListener {
                val pop = PopupMenu(dialogContext, pick)
                Servers.list.forEachIndexed { i, s -> pop.menu.add(0, i, i, s.first) }
                pop.menu.add(0, Servers.list.size, Servers.list.size, "自定义…")
                pop.setOnMenuItemClickListener { item ->
                    if (item.itemId < Servers.list.size) {
                        base = Servers.list[item.itemId].second
                        custom = false
                    } else if (!custom) {
                        /* 从预设切自定义时先带出当前地址，方便改端口 */
                        custom = true
                        input.setText(base)
                    }
                    refresh()
                    true
                }
                pop.show()
            }
            refresh()

            AlertDialog.Builder(dialogContext)
                .setTitle("服务器设置")
                .setView(box)
                .setPositiveButton("保存") { _, _ ->
                    val old = serverBase()
                    val b = current()
                    if (b.isEmpty()) { toast("请填写服务器地址"); return@setPositiveButton }
                    saveBase(b)
                    if (b == old) { mountWeb(); return@setPositiveButton }
                    /* 换服务器：旧 token / uid 都作废，先静默重登，换不到就让网页自己弹登录页。
                       封面缓存也要清：两台服务器很可能有同名专辑（文件名只由目录名派生），
                       不清就会把上一个服务器的图显示到新的上面 */
                    p.edit().remove("token").remove("uid").apply()
                    coverCookie = ""
                    Thread { Covers.clear(this@MainActivity) }.apply { isDaemon = true }.start()
                    reloginSilently(b) { mountWeb() }
                }
                .setNegativeButton("取消", null)
                .show()
        }
    }

    private fun showAppearanceMenu() {
        val values = listOf(ThemePrefs.SYSTEM, ThemePrefs.LIGHT, ThemePrefs.DARK)
        val labels = values.map { ThemePrefs.label(it) }.toTypedArray()
        val checked = values.indexOf(ThemePrefs.mode(this)).coerceAtLeast(0)
        val dialogContext = ContextThemeWrapper(this, if (ThemePrefs.isDark(this)) android.R.style.Theme_Material_Dialog_Alert else android.R.style.Theme_Material_Light_Dialog_Alert)
        AlertDialog.Builder(dialogContext)
            .setTitle("外观")
            .setSingleChoiceItems(labels, checked) { dialog, which ->
                ThemePrefs.save(this, values[which])
                ThemePrefs.apply(this, root)
                applyWebTheme()
                /* 切完外观，深色页面（电台页 / 播放页）的系统栏还得跟着页面底色走 */
                if (darkChrome) applyChrome(chromeColor ?: Color.rgb(5, 7, 14)) else ThemePrefs.apply(this, root)
                dialog.dismiss()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    /* 退出登录：原先是「服务器设置」弹窗里的中立按钮，现由网页设置菜单通过 JS 桥触发。
       清掉会话后回原生登录页；账号密码按「记住密码」的原有口径保留 */
    private fun logout() {
        runOnUiThread {
            loggingOut = true
            /* 先删本地会话：登录页只看 prefs 里的 token，删晚了会被它当成「已登录」自动进主页。
               cookie 的清理是异步的，等它落地再切页，别让登录页和旧 cookie 撞在一起 */
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("token").remove("uid").apply()
            coverCookie = ""
            val cm = CookieManager.getInstance()
            cm.removeAllCookies {
                cm.flush()
                /* 封面缓存也一起清：换个账号登录时，本地不该还留着上一个人能看到的库封面 */
                Thread { Covers.clear(this@MainActivity) }.apply { isDaemon = true }.start()
                runOnUiThread { toLogin() }
            }
        }
    }

    /* 回原生登录页。带上「强制出表单」：万一还有别的地方（比如换服务器的静默重登）
       在退出过程中写回了 token，也不许跳过登录页直接进主页 */
    private fun toLogin() {
        if (isFinishing) return
        startActivity(Intent(this@MainActivity, LoginActivity::class.java)
            .putExtra(LoginActivity.EXTRA_FORCE_FORM, true))
        finish()
    }

    /* 换了服务器，用登录页记住的账号密码静默换一张新 token（token 跟服务器绑定，不能复用）。
       没记住凭据、或者对面不认，就静默放弃：照旧加载，网页会自己弹登录页 */
    private fun reloginSilently(base: String, onDone: () -> Unit) {
        val p = getSharedPreferences(PREFS, MODE_PRIVATE)
        val user = p.getString("username", "").orEmpty()
        val pass = if (p.getBoolean("remember", true)) p.getString("password", "").orEmpty() else ""
        if (user.isEmpty() || pass.isEmpty()) { onDone(); return }
        Thread {
            val ok = runCatching {
                val body = JSONObject().put("username", user).put("password", pass).toString()
                    .toRequestBody("application/json; charset=utf-8".toMediaType())
                val req = Request.Builder().url(base + "/api/login").post(body).build()
                client.newCall(req).execute().use { r ->
                    if (r.code != 200) return@use false
                    val jo = JSONObject(r.body?.string().orEmpty())
                    /* cookie 由 mountWeb → applyAuthCookies 统一种，这里只落 token/uid */
                    p.edit().putString("token", jo.optString("token"))
                        .putString("uid", jo.optString("uid")).apply()
                    true
                }
            }.getOrDefault(false)
            ui.post {
                if (!ok) runCatching { p.edit().remove("token").apply() }
                onDone()
            }
        }.start()
    }

    /* ── 原生音频播放器（惰性创建，全 App 一份）──
     * 音频由 ExoPlayer 出声，网页只做队列与界面。这样锁屏 / 后台 / 休眠
     * 都不会像 WebView 的 <audio> 那样被系统节流掉。 */
    private var audio: AudioPlayer? = null

    /* 回调统一绑到当前 Activity：AudioPlayer 是进程级单例，Activity 重建后要换新的
       回调目标，否则状态会继续推给已经销毁的旧 WebView */
    private fun bindAudio(ap: AudioPlayer) {
        ap.onState = { runOnUiThread { if (current === this@MainActivity) pushAudioState(ap) } }
        ap.onEnded = {
            /* 把 trackId 一起带过去：快切集时旧集的 ended 可能晚到，网页要据此判断归属，
               不能让上一集的 ended 触发新集的「下一集」逻辑 */
            val id = ap.trackId
            runOnUiThread {
                dispatchAudioJs("window.FM && FM.android && FM.android.onAudioEnded && FM.android.onAudioEnded(" +
                    JSONObject.quote(id) + ")")
            }
        }
        ap.onSwitched = { cause, target ->
            /* 原生直接切歌后通知网页：同步队列下标 / 当前曲目，并补推新的相邻曲目提示 */
            val o = JSONObject()
                .put("id", target.id)
                .put("rel", target.rel)
                .put("title", target.title)
                .put("sub", target.sub)
                .put("cover", target.cover)
                .put("libId", target.libId)
                .toString()
            dispatchAudioJs("window.FM && FM.android && FM.android.onAudioAdvanced && FM.android.onAudioAdvanced(" +
                JSONObject.quote(cause) + "," + JSONObject.quote(o) + ")")
        }
        ap.onError = { msg ->
            runOnUiThread {
                /* 错误同时走两条路：toast 让用户看见；onAudioError 让 shim 派发 error 事件，
                   player.js 的 once() 才能立即 reject，走标准错误处理（否则会卡到 15 秒超时）。
                   电台断流由网页自动换新线路重连，这里不抢先弹错误，重试耗尽后由网页提示 */
                if (!ap.isRadio) toast(msg)
                val o = JSONObject().put("id", ap.trackId).put("msg", msg).toString()
                dispatchAudioJs("window.FM && FM.android && FM.android.onAudioError && FM.android.onAudioError(" +
                    JSONObject.quote(o) + ")")
            }
        }
    }

    fun audioPlayer(): AudioPlayer {
        audio?.let { return it }
        /* 进程内单例：Activity 被系统回收重建时继续用同一个 ExoPlayer，不能新建第二个
           （旧实例不会被释放：会双声，而且新播放器会从旧进度重新开始） */
        val ap = AudioPlayer.current ?: AudioPlayer(applicationContext).also {
            AudioPlayer.current = it
        }
        bindAudio(ap)
        audio = ap
        ap.refreshStateCache()
        if (ap.isPlaying) startAudioTick()
        return ap
    }

    /* 播放中每 1000ms 把位置推回去：网页的底栏进度、锁屏位置都靠它。
       原生播放器不会自己「喊」位置，JS 那边也没有别的渠道拿到 —— 少了这个
       定时器，界面上的时间就永远停在 0:00。只在真正播放时跑，暂停即停。
       1000ms 与 android.js 的 pushProgress 节流一致，没必要 500ms 双倍密度 */
    private val audioTick = object : Runnable {
        override fun run() {
            val ap = audio
            if (ap == null || !ap.isPlaying) return
            pushAudioState(ap)
            ui.postDelayed(this, 1000)
        }
    }

    private fun startAudioTick() {
        ui.removeCallbacks(audioTick)
        ui.postDelayed(audioTick, 1000)
    }

    private fun stopAudioTick() {
        ui.removeCallbacks(audioTick)
    }

    /* 把原生播放状态同步到通知栏 / 锁屏，并回报给网页（网页据此更新底栏） */
    private fun pushAudioState(ap: AudioPlayer) {
        ap.refreshStateCache()
        val svc = PlaybackService.current
        if (svc != null && VideoPlayerActivity.current == null) {
            /* 播放态只在变化时推：updatePlaying 同态分支会 refresh(notify=true)，而本函数
               每秒被 audioTick 叫一次，照旧每秒重建并提交一次通知栏。位置仍按秒更新，
               这条只改 PlaybackState，不会动通知。 */
            if (svc.isPlaying != ap.isPlaying) svc.updatePlaying(ap.isPlaying)
            val d = ap.duration
            if (d > 0) svc.updateProgress(ap.position, d)
        }
        if (ap.isPlaying) startAudioTick() else stopAudioTick()
        val o = JSONObject()
            .put("playing", ap.isPlaying)
            .put("pos", ap.position)
            .put("dur", ap.duration)
            .put("ready", ap.isReady)
            .put("id", ap.trackId)
        /* 统一走 JSONObject.quote：手写 replace 容易漏掉控制字符 / 双反斜杠组合 */
        dispatchAudioJs("window.FM && FM.android && FM.android.onAudioState && FM.android.onAudioState(" +
            JSONObject.quote(o.toString()) + ")")
    }

    /* ── 给前台服务调用 ── */
    fun js(code: String) {
        /* 始终发给「当前」Activity 的 WebView：AudioPlayer 是单例，Activity 重建后
           旧对象上的回调仍可能带着旧 this，不能往已销毁的 WebView 里写。
           页面还没就绪时先入队，等 Bridge.ready 后按顺序补发，避免命令/事件丢在空页面里 */
        dispatchAudioJs(code)
    }

    fun appVersion(): String = runCatching {
        packageManager.getPackageInfo(packageName, 0).versionName ?: ""
    }.getOrDefault("")

    /* ── 在线更新：调系统安装器 ──────────────────────────────
     * 装之前先自己校验一遍（包名/版本/minSdk/签名）：
     * 签名对不上时系统只会弹一句「应用未安装」，这里能给出人话提示。
     * 8.0+ 还要用户允许「安装未知应用」，没开就跳过去，回来再点一次安装。 */
    private fun installUpdate() {
        Updater.init(this)
        val f = Updater.currentApk()
        if (f == null) {
            Updater.failWith("bad_apk")
            toast("安装包不存在，请重新下载")
            return
        }
        val bad = Updater.verify(this, Updater.expectedCode())
        if (bad != null) {
            Updater.failWith(bad)
            toast(if (bad == "signature") "安装包签名与当前 App 不一致，请卸载后重装" else "安装包校验失败，请重新下载")
            return
        }
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
            Updater.needPermission()
            toast("请先允许安装未知应用")
            runCatching {
                startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + packageName)))
            }
            return
        }
        val uri = runCatching {
            FileProvider.getUriForFile(this, "com.xinghai.fm.fileprovider", f)
        }.getOrNull()
        if (uri == null) {
            Updater.failWith("io")
            toast("无法读取安装包")
            return
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        Updater.markInstalling()
        runCatching { startActivity(intent) }.onFailure {
            Updater.failWith("io")
            toast("没有找到系统安装程序")
        }
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        ThemePrefs.apply(this, root)
        applyWebTheme()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun lp() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)

    override fun onPause() {
        CookieManager.getInstance().flush()      // 会话 Cookie 落盘，下次打开不用重新登录
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        /* 回到前台重新算「再按一次」：别拿离开前的最后一次返回计时 */
        lastBack = 0L
        web?.onResume()
        /* 从系统安装器回来（多半是点了取消）：把「正在安装」退回「待安装」，别卡在那 */
        Updater.backFromInstall()
    }

    override fun onDestroy() {
        if (current === this) current = null
        /* 网页没了就别再往里推更新进度；下载本身在 Updater 里继续跑 */
        Updater.onProgress = null
        /* 真正退出（返回两下 / 划掉任务）就停服务；只是按 Home 不会走到这里 */
        Dl.unwatch(onDlChanged)
        Dl.unwatchProgress(onDlChanged)
        ui.removeCallbacks(pushDlState)
        /* 退出前先把原生当前进度落盘：网页那边的保存是异步的，不能指望它 */
        runCatching { AudioPlayer.current?.persistNow() }
        /* 旧 Activity 的定时回推停掉；重建后的新 Activity 会重新挂上 */
        stopAudioTick()
        if (isFinishing) {
            /* 彻底退出时把没发出去的事件清掉：下次重新打开是新的播放会话，别补发上一次的 ended/error */
            pendingAudioJs.clear()
            /* 先同步停掉原生音频：网页侧 FM.player.pause() 经过 shim → JS 桥 → runOnUiThread
               是异步的，直接 updatePlaying(false) 可能在原生真正 pause 之前跑完，
               结果通知栏显示「已暂停」但 ExoPlayer 还在出声。这里直接在主线程停原生，
               它会把最终位置落盘；网页那边再走一遍（幂等，主要是为了写盘 / 状态机一致）。 */
            runCatching { audio?.pause() }
            web?.let { w ->
                runCatching { w.evaluateJavascript("window.FM && FM.player && FM.player.pause && FM.player.pause()", null) }
                runCatching { w.loadUrl("about:blank") }
                ui.postDelayed({ runCatching { w.destroy() } }, 150)
            }
            web = null
            /* 前台服务留着不 stop：退出后通知栏/锁屏还要显示上一集，点一下能接着播。
               网页这时已经拆了，通知栏的指令由 PlaybackService 存下来、下次界面就绪后补发。
               这里只把播放态改成暂停，别让通知栏还挂着「暂停」按钮。
               真要收干净的是「从最近任务划掉」，那条路走 PlaybackService.onTaskRemoved。 */
            runCatching { PlaybackService.current?.updatePlaying(false) }
        }
        super.onDestroy()
    }

    /* ── JS 桥：只暴露必要方法，网页全部来自自己连的那台服务器 ── */
    private inner class Bridge {
        /* 视频播放页在场时，通知栏的标题/状态/进度由它自己用 ExoPlayer 喂
           （VideoPlayerActivity.publish），网页这边的推送让路：
           两边都往同一条通知上写，会互相覆盖成「暂停」。current 是 @Volatile，JS 线程读没问题 */
        private fun videoOwnsNotice(): Boolean = VideoPlayerActivity.current != null

        /* 网页换页后调一次：清零「再按一次返回」计时，避免在首页按过一次后站内跳回首页再按直接退出 */
        @JavascriptInterface
        fun resetBackConfirm() { lastBack = 0L }

        /* 网页换完封面后调一次：新图和旧图可能同名（服务端同名覆盖），
           壳里缓存的是旧字节，得把那条删掉，否则重启后永远显示旧图。
           从 JS 线程进来，删文件丢后台线程做 */
        @JavascriptInterface
        fun dropCover(url: String?) {
            val u = url ?: return
            Thread { Covers.drop(this@MainActivity, u) }.apply { isDaemon = true }.start()
        }

        /* 本机封面缓存占用（字节）：存储管理页展示 */
        @JavascriptInterface
        fun coverCacheSize(): Long = runCatching { Covers.size(this@MainActivity) }.getOrDefault(0L)

        /* 整库封面缓存清空。异步做：上限 2GB 时这里可能有上万个文件，
           同步删除会把调用它的 JS 线程卡住（界面跟着定住）；释放多少由界面自己按上一次统计显示 */
        @JavascriptInterface
        fun clearCoverCache() {
            Thread { Covers.clear(this@MainActivity) }.apply { isDaemon = true }.start()
        }

        @JavascriptInterface
        fun setPlaying(on: Boolean) {
            val owned = videoOwnsNotice()
            runOnUiThread {
                /* 后台里被通知栏按下暂停时不要再 startForegroundService（12+ 会抛异常） */
                if (on || PlaybackService.current != null) {
                    runCatching { PlaybackService.start(this@MainActivity) }
                    /* 视频接管期间别覆盖它的播放态，但服务本身该拉活还得拉：
                       服务被系统收掉后通知栏会消失，回到前台要有能力重建 */
                    if (!owned) {
                        val svc = PlaybackService.current
                        if (svc != null) svc.updatePlaying(on)
                        else PlaybackService.rememberPlaying(on)   /* 服务还在建，onCreate 时补上 */
                    }
                }
            }
        }

        @JavascriptInterface
        fun setTrack(title: String?, sub: String?, cover: String?) {
            val t = title ?: ""
            /* 网页开始放别的了：上次视频的会话快照作废，
               免得过后点通知又冒出一个已经换成音频的视频会话。
               视频页活着时网页推送本来就被挡（见 videoOwnsNotice），不会误清 */
            if (!videoOwnsNotice() && t.isNotEmpty() && t != VideoPlayerActivity.sessionTrackTitle()) {
                VideoPlayerActivity.clearSession()
            }
            if (videoOwnsNotice()) return
            val s = sub ?: ""
            val c = cover ?: ""
            runOnUiThread {
                /* 有曲目就把前台服务拉起来，哪怕没在播：冷启动后通知栏也要显示上一集，
                   否则界面底部有节目、通知栏却是空的（以前只有 setPlaying(true) 才建服务）。
                   后台起 FGS 会被系统拦，拦了就等下次真正播放时再说。 */
                val svc = PlaybackService.current
                if (svc != null) {
                    svc.updateTrack(t, s, c)
                } else {
                    /* 服务异步建：先把这条曲目存到服务侧，onCreate 发前台通知时就用上，
                       别让 startForeground 那条先空着标题 / 封面等网页再推一次 */
                    PlaybackService.rememberTrack(t, s, c)
                    if (t.isNotEmpty()) runCatching { PlaybackService.start(this@MainActivity) }
                }
            }
        }

        /* 网页上报「这次长按允许选字」：手指落在输入框或 .selectable 纯文字上才为 true。
           只改一个标记，别在这里碰 UI（该方法由 WebView 的 JS 线程调用）。
           名字跟语义对齐（不是「是否在编辑」，是「是否允许选字」），网页侧同名调用 */
        @JavascriptInterface
        fun setSelectAllowed(on: Boolean) {
            selectAllowed = on
        }

        /* 网页脚本就绪（android.js 结束时调一次）：
           先把页面加载期间攒下的原生音频事件补发，再补执行界面不在时按下的媒体控制指令 */
        @JavascriptInterface
        fun ready() {
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                webReady = true
                flushPendingAudioJs(this@MainActivity)
                val cmd = PlaybackService.takePending() ?: return@runOnUiThread
                runCatching {
                    web?.evaluateJavascript(
                        "window.FM && FM.android && FM.android.mediaAction && FM.android.mediaAction('" + cmd + "')",
                        null
                    )
                }
            }
        }

        /* 原生视频播放页还在吗：网页用它判断「视频交给原生」这个状态是不是已经过期
           （页面被系统回收后网页还停在原生态，底栏播放键、封面点击就全都没反应） */
        @JavascriptInterface
        fun videoAlive(): Boolean = VideoPlayerActivity.current != null

        /* 原生落盘的某条视频进度（毫秒）：{p,d,t}；没有就返回空串。
           网页打开视频前并进来，异常退出（WebView 来不及写本地）后也能续播/显示已看 */
        @JavascriptInterface
        fun videoProgress(id: String?): String {
            val rec = VideoPlayerActivity.savedProgress(this@MainActivity, id ?: "") ?: return ""
            return runCatching { rec.toString() }.getOrDefault("")
        }

        /* 网页预推的相邻曲目（已解析好的可播源 + 通知栏元数据）：原生在蓝牙切歌 /
           播完自动续下一首时直接用它，不再等 WebView 回环。旧 APK 没这个方法，网页
           按 typeof 判空后照旧走 mediaAction。 */
        @JavascriptInterface
        fun setNavHints(
            speed: Double,
            prevId: String?, prevRel: String?, prevTitle: String?, prevSub: String?, prevCover: String?, prevLibId: String?,
            nextId: String?, nextRel: String?, nextTitle: String?, nextSub: String?, nextCover: String?, nextLibId: String?,
            autoId: String?, autoRel: String?, autoTitle: String?, autoSub: String?, autoCover: String?, autoLibId: String?
        ) {
            val ap = AudioPlayer.current ?: audio ?: return
            fun target(id: String?, rel: String?, title: String?, sub: String?, cover: String?, libId: String?): AudioNav.Target? {
                val i = id.orEmpty()
                val r = rel.orEmpty()
                if (i.isEmpty() || r.isEmpty()) return null
                return AudioNav.Target(i, r, title.orEmpty(), sub.orEmpty(), cover.orEmpty(), libId.orEmpty())
            }
            val sp = if (speed.isFinite() && speed > 0) speed.toFloat() else 1f
            ap.setNav(
                AudioNav(
                    speed = sp,
                    prev = target(prevId, prevRel, prevTitle, prevSub, prevCover, prevLibId),
                    next = target(nextId, nextRel, nextTitle, nextSub, nextCover, nextLibId),
                    autoNext = target(autoId, autoRel, autoTitle, autoSub, autoCover, autoLibId)
                )
            )
        }

        @JavascriptInterface
        fun setNav(hasPrev: Boolean, hasNext: Boolean) {
            if (videoOwnsNotice()) return
            runOnUiThread {
                val svc = PlaybackService.current
                if (svc != null) svc.updateNav(hasPrev, hasNext)
                else PlaybackService.rememberNav(hasPrev, hasNext)   /* 服务还在建，onCreate 时补上 */
            }
        }

        @JavascriptInterface
        fun setProgress(posMs: Double, durMs: Double) {
            if (videoOwnsNotice()) return
            /* NaN / Infinity → 0；上限 24 小时，防止脏值把锁屏时长撑爆 */
            val p = if (posMs.isFinite()) posMs.toLong().coerceIn(0L, MAX_MS) else 0L
            val d = if (durMs.isFinite()) durMs.toLong().coerceIn(0L, MAX_MS) else 0L
            runOnUiThread { PlaybackService.current?.updateProgress(p, d) }
        }

        /* ── 原生音频播放 ──────────────────────────────────────
         * 音频不再交给网页里的 <audio>：熄屏 / 后台时 WebView 渲染进程被系统节流，
         * 连数据源都建不起来，play() 永远不 resolve（点播放没声音、进度 0:00）。
         * 这里把「出声」交给 ExoPlayer，网页只保留队列与控制逻辑。 */

        /* 载入并（可选）起播：{ id, rel, start(ms), autoplay, speed, libId } */
        @JavascriptInterface
        fun audioLoad(json: String) {
            val o = runCatching { JSONObject(json) }.getOrNull() ?: return
            val rel = o.optString("rel")
            if (rel.isEmpty()) return
            runOnUiThread {
                val ap = audioPlayer()
                ap.setLibId(o.optString("libId"))
                ap.load(
                    o.optString("id"),
                    rel,
                    o.optLong("start", 0L),
                    o.optBoolean("autoplay", true),
                    o.optDouble("speed", 1.0).toFloat(),
                    o.optBoolean("radio", false)
                )
            }
        }

        @JavascriptInterface
        fun audioPlay() = runOnUiThread { audioPlayer().play() }

        @JavascriptInterface
        fun audioPause() = runOnUiThread { audioPlayer().pause() }

        @JavascriptInterface
        fun audioSeek(ms: Double) = runOnUiThread {
            audioPlayer().seekTo(if (ms.isFinite()) ms.toLong() else 0L)
        }

        @JavascriptInterface
        fun audioRate(rate: Double) = runOnUiThread {
            audioPlayer().setRate(if (rate.isFinite()) rate.toFloat() else 1f)
        }

        @JavascriptInterface
        fun audioStop() = runOnUiThread { audioPlayer().stop() }

        /* 原生音频是否支持 HLS 直播（新壳带 media3-exoplayer-hls）。
           网页热更新时靠它识别旧 APK，避免把 m3u8 交给不支持的壳一直等超时 */
        @JavascriptInterface
        fun audioHls(): Boolean = true

        /* 当前播放态：网页恢复时先问一句，别拿自己的旧状态去猜。
           JS 桥回调跑在 JavaBridge 线程，ExoPlayer 只能在主线程读 —— 这里只读主线程
           维护好的状态快照；没有播放器时直接读落盘记录（SharedPreferences 线程安全） */
        @JavascriptInterface
        fun audioState(): String = runCatching {
            val ap = audio ?: AudioPlayer.current
            if (ap != null) {
                val snap = ap.snapshotJson()
                if (snap.isNotEmpty()) return@runCatching snap
            }
            AudioPlayer.persistedState(this@MainActivity)
        }.getOrElse { e ->
            android.util.Log.w("AudioPlayer", "audioState failed: " + e.message)
            "{\"exists\":false}"
        }

        /* 网页把整条视频队列交给原生播放器：{ list:[{rel,id,title,sub}], index, start(ms), autoplay } */
        @JavascriptInterface
        fun playVideo(json: String) {
            runOnUiThread {
                val obj = runCatching { JSONObject(json) }.getOrNull() ?: return@runOnUiThread
                val list = obj.optJSONArray("list")?.toString() ?: "[]"
                val i = Intent(this@MainActivity, VideoPlayerActivity::class.java)
                i.putExtra("list", list)
                i.putExtra("index", obj.optInt("index", 0))
                i.putExtra("start", obj.optLong("start", 0L))
                i.putExtra("autoplay", obj.optBoolean("autoplay", true))
                startActivity(i)
            }
        }

        @JavascriptInterface
        fun setFullscreen(on: Boolean) = this@MainActivity.setFullscreen(on)

        /* 系统栏跟随页面底色：电台播放页 / 全屏播放页是深色的，浅色主题下把状态栏、导航栏
           也切成深色，否则会出现浅色系统栏夹着深色播放器（云听的全屏播放器也是深色系统栏）。
           网页在进入这两类页面时调 true，离开时调 false。 */
        @JavascriptInterface
        fun setDarkChrome(on: Boolean, color: String?) = this@MainActivity.setDarkChrome(on, color)

        /* 播放详情页（音频）锁竖屏：只有网页里那一页要禁横屏，
           视频走原生播放器（VideoPlayerActivity 自己管横竖），列表页也照旧跟随系统。
           这里只是临时改 requestedOrientation，不改 Activity 的固定横竖屏属性 */
        @JavascriptInterface
        fun lockPortrait(on: Boolean) {
            runOnUiThread {
                if (appFullscreen) return@runOnUiThread     /* 网页全屏看视频时别抢方向 */
                requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }

        /* 网页点「下载」：传 [{libId,libName,album,rel,title,ext,size}]，交给下载队列 */
        @JavascriptInterface
        fun downloadTracks(json: String) {
            val arr = runCatching { JSONArray(json) }.getOrNull() ?: return
            val batch = ArrayList<Dl.Item>()
            for (k in 0 until arr.length()) {
                val o = arr.optJSONObject(k) ?: continue
                val rel = o.optString("rel")
                if (rel.isEmpty()) continue
                batch.add(
                    Dl.Item(
                        libId = o.optString("libId"),
                        libName = o.optString("libName"),
                        album = o.optString("album"),
                        rel = rel,
                        title = o.optString("title"),
                        ext = o.optString("ext"),
                        size = o.optLong("size")
                    )
                )
            }
            if (batch.isEmpty()) return
            /* 空间检查、流量确认、入队、提示都在 DownloadQueue，和原生下载页同一套流程 */
            runOnUiThread { DownloadQueue.enqueue(this@MainActivity, batch) }
        }

        /* 网页点有声书章节「下载」：传 [{trackId,albumId,quality,title,ext,size}]（或单个对象），
           落到 Dl 的 xmly 任务：键 xmly|uid|trackId，文件 downloads/xmly/<albumId>/<trackId>.<ext>，
           经同源 /api/xmly/stream?trackId=&quality= 带会话凭据下载（自动享受 Range 续传/断 WIFI 暂停） */
        @JavascriptInterface
        fun downloadXmly(json: String?) {
            if (json.isNullOrBlank()) return
            val arr = runCatching { JSONArray(json) }.getOrNull()
                ?: runCatching { JSONObject(json) }.getOrNull()?.let { JSONArray().put(it) }
                ?: return
            val batch = ArrayList<Dl.Item>()
            for (k in 0 until arr.length()) {
                val o = arr.optJSONObject(k) ?: continue
                val tid = o.optString("trackId").ifEmpty { o.optString("id") }.trim()
                if (!DlPaths.isTrackId(tid)) continue
                val ext = o.optString("ext").ifEmpty {
                    val nm = o.optString("name")
                    val dot = nm.lastIndexOf('.')
                    if (dot > 0) nm.substring(dot + 1).lowercase() else ""
                }.ifEmpty { "m4a" }
                val title = o.optString("title").ifEmpty {
                    val nm = o.optString("name")
                    val dot = nm.lastIndexOf('.')
                    if (dot > 0) nm.substring(0, dot) else nm
                }.ifEmpty { "声音 " + tid }
                val album = o.optString("albumId").ifEmpty { o.optString("album") }.ifEmpty { "0" }
                batch.add(
                    Dl.Item(
                        libId = DlPaths.XMLY,
                        libName = DlPaths.XMLY_LIB_NAME,
                        album = album,
                        rel = DlPaths.xmlyRel(tid),
                        title = title,
                        ext = ext,
                        size = o.optLong("size"),
                        src = DlPaths.XMLY,
                        quality = o.optString("quality")
                    )
                )
            }
            if (batch.isEmpty()) return
            runOnUiThread { DownloadQueue.enqueue(this@MainActivity, batch) }
        }

        /* 网页点在线歌曲「下载」：WebView 没有下载监听器，a[download] 不会落盘；
           改由系统 DownloadManager 存到「下载/星海FM」（Android 10 以下退到应用专属下载目录） */
        @JavascriptInterface
        fun downloadOnline(url: String?, filename: String?, mime: String?): Boolean {
            val u = url ?: return false
            val name = (filename ?: "").map { c -> if (c == '/' || c == '\\' || c.code < 0x20) '_' else c }
                .joinToString("").ifBlank { "在线歌曲" }
            return runCatching {
                val ctx = this@MainActivity
                val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                val req = DownloadManager.Request(Uri.parse(u))
                    .setTitle(name)
                    .setDescription("星海FM 在线音乐")
                    .setMimeType(mime ?: "audio/mpeg")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                if (Build.VERSION.SDK_INT >= 29) {
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "星海FM/$name")
                } else {
                    req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, "星海FM/$name")
                }
                val ck = CookieManager.getInstance().getCookie(u)
                if (!ck.isNullOrEmpty()) req.addRequestHeader("Cookie", ck)
                dm.enqueue(req)
                runOnUiThread { Toast.makeText(ctx, "已开始下载：" + name, Toast.LENGTH_SHORT).show() }
                true
            }.getOrElse { e ->
                runOnUiThread { Toast.makeText(this@MainActivity, "无法发起下载：" + (e.message ?: "未知错误"), Toast.LENGTH_LONG).show() }
                false
            }
        }

        @JavascriptInterface
        fun openSettings() = showServerDialog()

        @JavascriptInterface
        fun openAppearance() = runOnUiThread { showAppearanceMenu() }

        /* 网页设置菜单里的「退出登录」；服务器设置弹窗里已不再放这个按钮 */
        @JavascriptInterface
        fun logout() = this@MainActivity.logout()

        /* 侧栏「下载管理」里的「管理」按钮：打开原生下载页（删除/重试在那儿） */
        @JavascriptInterface
        fun openDownloads() = runOnUiThread { this@MainActivity.openDownloads() }

        /* 网页删掉已下载曲目（单个 / 批量）：文件、索引、在途请求都由 Dl 收拾 */
        @JavascriptInterface
        fun removeDownload(rel: String) {
            if (rel.isEmpty()) return
            runOnUiThread {
                Dl.init(this@MainActivity)
                Dl.remove(rel)
            }
        }

        @JavascriptInterface
        fun removeDownloads(relsJson: String) {
            val arr = runCatching { JSONArray(relsJson) }.getOrNull() ?: return
            val rels = ArrayList<String>(arr.length())
            for (k in 0 until arr.length()) {
                val r = arr.optString(k)
                if (r.isNotEmpty()) rels.add(r)
            }
            if (rels.isEmpty()) return
            runOnUiThread {
                Dl.init(this@MainActivity)
                Dl.removeMany(rels)
            }
        }

        /* 手机可用空间（字节），下载管理页显示「已占用 / 可用」 */
        @JavascriptInterface
        fun freeSpace(): Long =
            runCatching { StatFs(filesDir.absolutePath).availableBytes }.getOrDefault(0L)

        /* 已下载清单：[{rel,libId,album,title,ext,size,src,quality,state,loaded,total}]，网页据此画下载管理页和已下载标记 */
        @JavascriptInterface
        fun downloads(): String = runCatching {
            Dl.init(this@MainActivity)
            Dl.snapshot().toString()
        }.getOrDefault("[]")

        /* 已下载曲目的本机播放地址（127.0.0.1 小服务，带 Range）；没下载或没起服务返回空 */
        @JavascriptInterface
        fun localUrl(rel: String): String = runCatching {
            if (rel.isEmpty()) "" else { Dl.init(this@MainActivity); Dl.localUrl(rel) }
        }.getOrDefault("")

        @JavascriptInterface
        fun baseUrl(): String = serverBase()

        @JavascriptInterface
        fun version(): String = appVersion()

        /* ── 在线更新 ──
           url 是 /api/app/version 给的站内相对路径，这里拼上 serverBase 再去下载：
           只有同源地址才取得到 WebView 的会话 Cookie（见 Updater.run）。 */
        @JavascriptInterface
        fun downloadApk(url: String, version: String, etag: String) {
            Updater.init(this@MainActivity)
            Updater.download(serverBase(), url, version, etag)
        }

        @JavascriptInterface
        fun cancelDownload() = Updater.cancel()

        @JavascriptInterface
        fun updateState(): String = Updater.stateJson()

        /* 当前是不是不计费网络（Wi-Fi/以太网）：网页据此决定要不要静默预下载 */
        @JavascriptInterface
        fun isWifi(): Boolean = Updater.isWifi(this@MainActivity)

        @JavascriptInterface
        fun installApk() {
            runOnUiThread { this@MainActivity.installUpdate() }
        }
    }
}
