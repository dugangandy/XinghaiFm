/* ── VideoPlayerActivity · 原生视频播放（对齐优酷布局）────
 * 顶部：渐变 + 返回 + 标题。底部一行：竖屏只留 播放/暂停 + 进度条（两侧时间）+ 列表 + 最大化；
 * 横屏补回 下一集 + 「倍速 / 选集」文字按钮（点击弹出选择）。右侧锁定。
 * 手势：点=显隐，长按=快进，左右滑=按住拖动进度（松手跳转），左/右半屏上下滑=亮度/音量。无 PiP，离开即暂停。
 */
package com.xinghai.fm

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.roundToInt

class VideoPlayerActivity : Activity() {
    companion object {
        private const val KEY_FS = "videoFullscreen"
        private const val KEY_POS = "videoPos"
        private const val KEY_PLAYING = "videoPlaying"
        private const val KEY_INDEX = "videoIndex"
        /* 视频进度原生落盘：video_progress 是一张 {id -> {p,d,t}(毫秒)} 的表。
           网页的进度上报走 JS，后台/熄屏/异常退出时 WebView 可能被节流甚至回收，
           原生这边必须自己留一份，否则退出后进度就丢了（与 AudioPlayer 同一思路） */
        private const val VPROG_PREFS = "fm_video"
        private const val VPROG_KEY = "video_progress"
        private const val VPROG_MAX = 500
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        /* 当前活着（含退到后台只听声音）的播放页：通知栏「点回来」靠它决定回哪儿。
           被系统回收后是 null，通知退回网页主页，不会拉起一个空播放器 */
        @Volatile
        var current: VideoPlayerActivity? = null
            private set

        /* 最后一个视频会话（队列 + 第几集 + 位置 + 是否在播 + 标题）：播放页被系统回收后
           进程还活着，点通知还能照原样把播放器拉回来，而不是落在专辑列表。
           用户自己关掉（返回 / 划掉通知）或网页改放别的，就清掉 */
        @Volatile private var sessionList = ""
        @Volatile private var sessionIndex = 0
        @Volatile private var sessionStart = 0L
        @Volatile private var sessionPlaying = false
        @Volatile private var sessionTitle = ""

        /* 会话里那条视频的标题：网页推来别的标题 = 已经在听别的，会话作废 */
        fun sessionTrackTitle(): String = sessionTitle

        fun clearSession() {
            sessionList = ""
            sessionTitle = ""
        }

        /* 某条视频上次落盘的进度（毫秒）：{p,d,t}。原生重新打开、以及网页启动前
           都会读它续播 —— 即使异常退出时 WebView 来不及落盘也能补回来 */
        fun savedProgress(ctx: Context, id: String): JSONObject? {
            if (id.isEmpty()) return null
            return runCatching {
                val raw = ctx.getSharedPreferences(VPROG_PREFS, Context.MODE_PRIVATE)
                    .getString(VPROG_KEY, null)
                if (raw.isNullOrEmpty()) null else JSONObject(raw).optJSONObject(id)
            }.getOrNull()
        }

        /* 按上次的会话重新拉起播放器；没有会话（用户已经关掉了）返回 null */
        fun restoreIntent(ctx: Context): Intent? {
            val list = sessionList
            if (list.isEmpty()) return null
            return Intent(ctx, VideoPlayerActivity::class.java)
                .putExtra("list", list)
                .putExtra("index", sessionIndex)
                .putExtra("start", sessionStart)
                .putExtra("autoplay", sessionPlaying)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        }
    }


    private data class Track(val rel: String, val id: String, val title: String, val sub: String,
                             val libId: String = "", val srcRel: String = "")

    private lateinit var rootLayout: FrameLayout
    private lateinit var videoFrame: AspectLayout
    private lateinit var tex: TextureView
    private lateinit var subtitleOverlay: SubtitleOverlay
    private lateinit var controls: View
    private lateinit var hud: TextView
    private lateinit var centerBtn: CenterPlayButton
    private lateinit var lockBtn: ImageButton
    private lateinit var loading: ProgressBar
    private lateinit var titleView: TextView
    private lateinit var subView: TextView
    private lateinit var playPauseBtn: ImageButton
    private lateinit var nextBtn: ImageButton
    private lateinit var speedBtn: TextView
    private lateinit var subBtn: TextView
    private lateinit var episodeBtn: TextView
    private lateinit var episodeIcon: ImageButton    // 窄屏（竖屏）代替文字版「选集」
    private lateinit var fullscreenBtn: ImageButton
    private lateinit var curView: TextView
    private lateinit var durView: TextView
    private lateinit var seek: VideoSeekBar
    private lateinit var seekHud: SeekHudView      // 横滑进度中央浮层：大号目标时间 + 细进度线

    private var player: ExoPlayer? = null
    private var tracks: List<Track> = emptyList()
    private var index = 0
    private var autoplay = true
    private var base = ""
    private var client: OkHttpClient? = null
    private var am: AudioManager? = null

    private var rate = 1f
    private var audioOnly = false
    private var isFullscreen = false      // 竖屏看片；点「全屏」才切横屏
    private val RATES = floatArrayOf(0.75f, 1f, 1.25f, 1.5f, 2f, 3f)
    private val FAST = 2f

    private val ui = Handler(Looper.getMainLooper())
    private var hideRunnable: Runnable? = null
    private val hudRunnable = Runnable { fadeHud(false) }
    private val seekHudHide = Runnable { fadeSeekHud(false) }
    private val longRunnable = Runnable { enterFast() }
    private val singleTapRunnable = Runnable { toggleControls() }
    private var lastTapAt = 0L

    private var controlsShown = true
    private var playingUi = false
    private var locked = false
    private var sheet: View? = null
    private var sheetBottom = false       // 当前面板是从底部弹出来的（竖屏），关闭时往下收
    private var sheetBack: (() -> Unit)? = null   // 子面板的返回动作：字幕设置 → 播放设置、搜索字幕 → 字幕设置
    private var scaleMode = 1                 // 0 满屏 1 原比例 2 4:3 3 16:9 4 21:9
    private var loopOne = false            // 单集循环
    private var bgAudio = false            // 锁屏/切后台后继续播放声音
    private var videoDetached = false      // 后台时已释放画面，回来要重新挂载
    private var timerMode = 0              // 定时关闭：0 不开启 1 播完当前 2 30分钟 3 60分钟
    private var timerRunnable: Runnable? = null
    private var notiKey = ""               // 上次推给通知栏的「第几集 + 标题 + 播放态」指纹
    private var started = true             // 页面可见（onStop 置 false）：只有这时才允许拉起前台服务
    private var stopWasPlaying = false      // onStop 前的播放态：API 28+ 状态保存在 onStop 之后，重建恢复时要用它
    private var sessionStarted = false     // 这条实例真正接管了播放，才有资格改通知栏/网页状态
    private var closedEmitted = false      // 已经通知网页「关掉了」，onDestroy 别再补一条
    private var rawList = ""               // 进来时那条队列的原始 JSON，会话快照要原样存
    private var lastVProgAt = 0L           // 上次原生落盘进度的时刻（毫秒），节流用
    private var playingTrackId = ""        // 当前 player 实例真正装着的那条视频 id（落盘归属用，避免记错集）

    /* ── 字幕 ── */
    private var subTracks: List<Subs.Track> = emptyList()
    private var subActive: String? = null       // 当前挂载的字幕 id（null = 没挂/关闭）
    private var subOn = true                    // 字幕开关（跨视频记住）
    private var subSize = 1                     // 字号档
    private var subColor = 0                    // 颜色档
    private var subLangPref = "zh"              // 语言模式：zh 中文 / en 英文 / both 中英双语
    private var subAuto = true                  // 没找到字幕时自动从字幕源下载
    private var subConfigured = false           // 服务端是否配置了在线字幕源
    private var subGen = 0                      // 换集/销毁时作废在途字幕回调
    private var subCall: Call? = null
    private var subAutoCall: Call? = null
    private var subSearchCall: Call? = null
    private var subDownloadCall: Call? = null
    private var subAttachedUrl: String? = null
    private val subLoadCalls = ArrayList<Call>() // 在途的字幕文本请求（单条 / 中英双语共用）
    private var subLoadGen = 0                   // 作废在途字幕加载回调：取消请求不代表读响应的线程已经停下

    /* 画面尺寸：满屏（拉伸铺满全屏）／原比例（保持宽高比，留黑边） */
    private val SCALE_NAMES = arrayOf("满屏", "原比例", "4:3", "16:9")
    private val LOOP_NAMES = arrayOf("连续播放", "单集循环")
    private val TIMER_NAMES = arrayOf("不开启", "播完当前", "30分钟", "60分钟")

    private var downX = 0f
    private var downY = 0f
    private var downT = 0L
    private var moved = false
    private var gesture = 0
    private var startVol = 0
    private var maxVol = 15
    private var startBright = 0.5f
    private var slop = 12

    /* 横滑进度：方向锁定后记住起点时间/是否在播，拖动中暂停，松手才跳转并恢复 */
    private var seekStart = 0L
    private var seekDuration = 0L
    private var seekTarget = 0L
    private var seekWasPlaying = false
    private var seekDragging = false
    private var seekResuming = false        // 松手后正在恢复播放：忽略拖动暂停留下的延迟回调
    private val seekResumeClear = Runnable { seekResuming = false }

    private fun themeDark() = ThemePrefs.isDark(this)
    private fun themePrimary() = ThemePrefs.primary(this)
    private fun themeSecondary() = ThemePrefs.secondary(this)
    private fun themePanel() = if (themeDark()) 0xF2141A22.toInt() else 0xF2FFFFFF.toInt()
    private fun themeSolid(color: Int, radiusDp: Int = 0) = GradientDrawable().apply {
        setColor(color)
        if (radiusDp > 0) cornerRadius = dp(radiusDp).toFloat()
    }

    private fun withAlpha(color: Int, alpha: Int) = (color and 0x00FFFFFF) or ((alpha and 0xFF) shl 24)

    /* 字幕搜索结果的小徽章：语言用主题色强调，来源/格式/下载次数用中性底色 */
    private fun subBadge(text: String, accent: Boolean = false, first: Boolean = false): TextView {
        val dark = themeDark()
        return TextView(this).apply {
            this.text = text
            textSize = 10f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
            setPadding(dp(7), dp(2), dp(7), dp(2))
            setTextColor(if (accent) themePrimary() else themeSecondary())
            background = if (accent)
                themeSolid(withAlpha(themePrimary(), if (dark) 0x2E else 0x1C), 6)
            else
                themeSolid(if (dark) 0x17FFFFFF else 0x0E000000, 6)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = if (first) 0 else dp(4) }
            if (text.length > 10) maxWidth = dp(96)
        }
    }

    private fun fmtDownloads(n: Long): String = when {
        n >= 100_000_000 -> String.format("%.1f", n / 100_000_000.0).trimEnd('0').trimEnd('.') + "亿"
        n >= 10_000 -> String.format("%.1f", n / 10_000.0).trimEnd('0').trimEnd('.') + "万"
        else -> n.toString()
    }

    private val ticker = object : Runnable {
        override fun run() {
            val p = player ?: return
            val d = p.duration
            if (d > 0) {
                if (seekDragging) {
                    /* 拖动中进度条停在预览位置（目标），左侧时间保持拖动起点，别被每秒的 ticker 拽回 */
                    seek.setProgress(seekTarget.toFloat() / d)
                    curView.text = fmt(seekStart)
                } else {
                    seek.setProgress(p.currentPosition.toFloat() / d)
                    curView.text = fmt(p.currentPosition)
                }
                seek.setBuffered(p.bufferedPosition.toFloat() / d)
                durView.text = fmt(d)
            }
            emitTime()
            publish()
            /* 只在真正播放时按 tick 落盘：暂停/后台若继续写，会把位置没变的旧进度
               反复盖上新时间戳，回头按时间戳合并时可能反过来盖掉别处更新的进度。
               暂停那一刻由 onIsPlayingChanged/BG 生命周期单独落盘。 */
            if (!seekDragging && p.isPlaying) persistVideoProgress()
            if (::subtitleOverlay.isInitialized) subtitleOverlay.updatePosition(p.currentPosition)
            ui.postDelayed(this, 1000)
        }
    }

    /* 字幕显示按播放进度驱动：只管当前是否该显示某几条字幕，不动播放器/视频源 */
    private val subCueTicker = object : Runnable {
        override fun run() {
            val p = player ?: return
            if (!::subtitleOverlay.isInitialized) return
            subtitleOverlay.updatePosition(p.currentPosition)
            if (p.isPlaying && subtitleOverlay.hasCues()) ui.postDelayed(this, 80)
        }
    }

    private fun startSubCueTicker() {
        ui.removeCallbacks(subCueTicker)
        ui.post(subCueTicker)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ThemePrefs.apply(this)
        audioOnly = intent?.getBooleanExtra("audio", false) == true
        /* 视频先竖屏看，点「全屏」才横过来；纯音频跟系统走 */
        requestedOrientation = if (audioOnly) ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        base = (getSharedPreferences("fm", MODE_PRIVATE).getString("base", "") ?: "").trim().trimEnd('/')
        am = getSystemService(AudioManager::class.java)
        slop = ViewConfiguration.get(this).scaledTouchSlop
        resetPlaybackSettings()
        loadSubPrefs()
        parseIntent(intent)
        client = OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
        buildUi()
        if (audioOnly) videoFrame.visibility = View.GONE
        if (audioOnly && ::subtitleOverlay.isInitialized) subtitleOverlay.visibility = View.GONE
        /* 系统重建（改字体/深色模式等）后保持原来的全屏状态，别莫名其妙退回竖屏 */
        if (!audioOnly && savedInstanceState?.getBoolean(KEY_FS) == true) setFullscreen(true)
        /* 没有队列就没什么可放的。通知栏带着「回到播放页」的意图点进来、而这条播放页
           已经被系统回收时就是这种情况：安静退回底下的网页主页，别弹错误提示 */
        if (tracks.isEmpty()) {
            if (intent?.hasExtra("list") == true) toast("没有可播放的视频")
            finish()
            return
        }
        /* 只有真正接管播放才登记成「当前播放页」：空启动那条路不能把在用的那条实例踩掉 */
        current = this
        sessionStarted = true
        /* 系统重建（如改字体/深色模式）时按重建前的进度和播放态接着放，不从头来 */
        val restorePos = savedInstanceState?.getLong(KEY_POS, -1L) ?: -1L
        val restoreAuto = savedInstanceState?.getBoolean(KEY_PLAYING, autoplay) ?: autoplay
        if (restorePos >= 0L) {
            index = savedInstanceState?.getInt(KEY_INDEX, index) ?: index
            playIndex(index, restorePos, restoreAuto)
        } else {
            val t = tracks.getOrNull(index)
            playIndex(index, if (t != null) resumeStartFor(t, startFrom(intent)) else startFrom(intent), autoplay)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(KEY_FS, isFullscreen)
        outState.putInt(KEY_INDEX, index)
        val p = player
        if (p != null) {
            /* 拖动未松手就离开：位置存拖动前的真实进度，播放态按拖动前的状态算。
               API 28+ 这里在 onStop 之后调用，非后台播放时 playWhenReady 已被置 false，
               所以非拖动态改用 onStop 前记下的 stopWasPlaying，重建时才按离开前的状态接着放 */
            outState.putLong(KEY_POS, p.currentPosition)
            outState.putBoolean(KEY_PLAYING, when {
                seekDragging -> seekWasPlaying
                started -> p.playWhenReady
                else -> stopWasPlaying
            })
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        /* 通知栏点回来（播放页只是被重排到前台）不带队列：接着放当前这集，
           别当成新播放请求从 0:00 重来 */
        if (!intent.hasExtra("list")) return
        setIntent(intent)
        parseIntent(intent)
        /* 换了一条新视频：设置回到默认，别把上一条的倍速/尺寸/循环方式带过来 */
        resetPlaybackSettings()
        applyScale(scaleMode)
        syncSpeedBtn()
        if (tracks.isNotEmpty()) {
            val t = tracks.getOrNull(index)
            playIndex(index, if (t != null) resumeStartFor(t, startFrom(intent)) else startFrom(intent), autoplay)
        }
    }

    /* 每打开一条新视频都从默认状态起播：倍速 1x、原比例、连续播放、后台播放关闭。
       这四项刻意不落盘，上次调过的设置不该影响下一个视频 */
    private fun resetPlaybackSettings() {
        rate = 1f
        scaleMode = 1
        loopOne = false
        bgAudio = false
    }

    private fun parseIntent(i: Intent?) {
        if (i == null) return
        val raw = i.getStringExtra("list") ?: return
        val arr = runCatching { JSONArray(raw) }.getOrDefault(JSONArray())
        val list = ArrayList<Track>()
        for (k in 0 until arr.length()) {
            val o = arr.optJSONObject(k) ?: continue
            list.add(Track(o.optString("rel"), o.optString("id"), o.optString("title"), o.optString("sub"),
                o.optString("libId"), o.optString("src")))
        }
        if (list.isEmpty()) return
        tracks = list
        rawList = raw
        index = i.getIntExtra("index", 0).coerceIn(0, list.size - 1)
        autoplay = i.getBooleanExtra("autoplay", true)
    }

    private fun startFrom(i: Intent?): Long = i?.getLongExtra("start", 0L) ?: 0L

    /* ── 进度原生落盘 ──
       网页靠 onNative(time/closed) 把进度写进 localStorage，但视频播放时承载网页的
       MainActivity 已经退到后台，WebView 会被系统节流甚至回收，退出/异常退出那一刻的
       进度不一定写得到。所以原生自己在这些时机落一份盘（毫秒），重开时优先用它续播：
       播放中（ticker 节流）、暂停、切后台 / 熄屏（onPause/onStop）、用户退出（finish）、
       被系统回收（onDestroy）。force=true 的时机一定写，避免被节流拦掉。 */
    private fun persistVideoProgress(force: Boolean = false) {
        val p = player ?: return
        /* 用「player 实际装着的那条」id 落盘：onNewIntent 里 parseIntent 会先把 index 改到新集，
           若按 index 记，就会把旧 player 的位置错记到新集名下 */
        val id = playingTrackId
        if (id.isEmpty()) return
        val pos = p.currentPosition.coerceAtLeast(0L)
        /* 还没真正播起来（刚建播放器、位置还在 0）就别落盘，免得用 0 盖掉上次的旧进度 */
        if (pos <= 0L) return
        val now = System.currentTimeMillis()
        if (!force && now - lastVProgAt < 2000L) return
        lastVProgAt = now
        val dur = if (p.duration > 0L && p.duration != C.TIME_UNSET) p.duration else 0L
        runCatching {
            val sp = getSharedPreferences(VPROG_PREFS, MODE_PRIVATE)
            val map = sp.getString(VPROG_KEY, null)?.let { JSONObject(it) } ?: JSONObject()
            map.put(id, JSONObject().put("p", pos.toDouble()).put("d", dur.toDouble()).put("t", now.toDouble()))
            /* 粗裁剪：只留最近 VPROG_MAX 条，长期使用不会无限增长 */
            val toSave = if (map.length() > VPROG_MAX) {
                val keep = map.keys().asSequence().toList()
                    .sortedByDescending { k -> map.optJSONObject(k)?.optLong("t") ?: 0L }
                    .take(VPROG_MAX)
                val trimmed = JSONObject()
                for (k in keep) map.optJSONObject(k)?.let { trimmed.put(k, it) }
                trimmed
            } else map
            sp.edit().putString(VPROG_KEY, toSave.toString()).apply()
        }
    }

    /* 打开某条视频时的起始位置（毫秒）：调用方给的 start（网页进度）优先；
       没有就取原生落盘的记录。太靠前（< 3s）或快看完了（离结尾 < 8s）不复位，从头放，
       与网页 load() 的续播规则保持一致 */
    private fun resumeStartFor(t: Track, rawStartMs: Long): Long {
        if (rawStartMs > 0L) return rawStartMs
        val rec = savedProgress(this, t.id) ?: return 0L
        val pos = rec.optLong("p", 0L)
        val dur = rec.optLong("d", 0L)
        if (pos <= 3000L) return 0L
        if (dur > 0L && pos >= dur - 8000L) return 0L
        return pos
    }

    /* ── UI ── */
    private fun buildUi() {
        val dark = themeDark()
        val primary = themePrimary()
        val secondary = themeSecondary()
        val root = FrameLayout(this).apply { setBackgroundColor(0xFF000000.toInt()) }
        rootLayout = root
        tex = TextureView(this)

        /* 画面层：按视频原始宽高比摆放，不再拉伸铺满 */
        videoFrame = AspectLayout(this)
        applyScale(scaleMode)
        videoFrame.onContentLayout = { syncSubtitleInsets() }
        videoFrame.addView(tex, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(videoFrame, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        /* 字幕层在画面之上、手势层之下；自身不消费触摸，不挡手势 */
        subtitleOverlay = SubtitleOverlay(this)
        applySubStyle()
        root.addView(subtitleOverlay, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        /* 手势层：覆盖全屏（含上下黑边），控件层在其上 */
        val gestureLayer = View(this)
        root.addView(gestureLayer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        val frame = FrameLayout(this)
        root.addView(frame, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        val scrimTop = View(this).apply { setBackgroundResource(R.drawable.scrim_top) }
        frame.addView(scrimTop, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(120), Gravity.TOP))
        val scrimBottom = View(this).apply { setBackgroundResource(R.drawable.scrim_bottom) }
        frame.addView(scrimBottom, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(170), Gravity.BOTTOM))

        /* 顶部 */
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), dp(10), dp(16), dp(6))
        }
        val back = iconBtn(R.drawable.ic_back, 44) { finishWithClosed(true) }
        val titles = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(10), 0, 0, 0) }
        titleView = TextView(this).apply {
            setTextColor(primary); textSize = 15f; if (dark) setShadowLayer(6f, 0f, 1f, 0x99000000.toInt())
            maxLines = 1; ellipsize = TextUtils.TruncateAt.END
        }
        subView = TextView(this).apply { setTextColor(secondary); textSize = 11.5f; maxLines = 1 }
        titles.addView(titleView); titles.addView(subView)
        top.addView(back)
        top.addView(titles, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        top.addView(iconBtn(R.drawable.ic_more, 44) { showSettingsPanel() })
        frame.addView(top, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))

        /* 底部 */
        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(2), dp(12), dp(12))
        }

        /* 底栏就一行：竖屏只留 播放/暂停 + 进度条（两侧时间）+ 列表 + 最大化，
           下一集 / 倍速在横屏才显示，见 layoutControlRows() */
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        playPauseBtn = iconBtn(R.drawable.ic_pause, 40) { togglePlay() }
        nextBtn = iconBtn(R.drawable.ic_next, 40) { goNext() }
        curView = timeText()
        seek = VideoSeekBar(this)
        seek.onSeek = { ratio -> player?.let { if (it.duration > 0) it.seekTo((ratio * it.duration).toLong()) } ; showControls() }
        durView = timeText()
        speedBtn = textBtn(fmtRate(rate) + "x") { showSpeedPanel() }
        subBtn = textBtn("字幕") { showSubtitlePanel() }
        episodeBtn = textBtn("选集") { showEpisodeDrawer() }
        episodeIcon = iconBtn(R.drawable.ic_list, 40) { showEpisodeDrawer() }.apply {
            contentDescription = "选集"
            visibility = View.GONE
        }
        fullscreenBtn = iconBtn(R.drawable.ic_fullscreen, 40) { toggleFullscreen() }.apply {
            contentDescription = "全屏"
        }
        row.addView(playPauseBtn)
        row.addView(nextBtn)
        row.addView(curView)
        row.addView(seek, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(10); marginEnd = dp(10) })
        row.addView(durView)
        row.addView(speedBtn)
        row.addView(subBtn)
        row.addView(episodeBtn)
        row.addView(episodeIcon)
        if (!audioOnly) row.addView(fullscreenBtn)
        bottom.addView(row)

        frame.addView(bottom, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))

        /* 中央播放/暂停键：白底圆形按钮 + 黑色图标（暂停=三角，播放=双竖条） */
        centerBtn = CenterPlayButton(this).apply {
            visibility = View.GONE
            setOnClickListener { togglePlay() }
        }
        root.addView(centerBtn, FrameLayout.LayoutParams(dp(78), dp(78), Gravity.CENTER))

        /* 右侧锁定 */
        lockBtn = iconBtn(R.drawable.ic_unlock, 42) { toggleLock() }
        lockBtn.visibility = View.VISIBLE
        root.addView(lockBtn, FrameLayout.LayoutParams(dp(42), dp(42), Gravity.END or Gravity.CENTER_VERTICAL).apply { marginEnd = dp(6) })

        /* 缓冲圈 */
        loading = ProgressBar(this).apply {
            indeterminateTintList = ColorStateList.valueOf(0xFFFFFFFF.toInt())
            visibility = View.GONE
        }
        root.addView(loading, FrameLayout.LayoutParams(dp(42), dp(42), Gravity.CENTER))

        /* HUD */
        hud = TextView(this).apply {
            setTextColor(primary); textSize = 14f
            background = themeSolid(if (dark) 0xB3000000.toInt() else 0xF2FFFFFF.toInt(), 22)
            setPadding(dp(18), dp(8), dp(18), dp(8))
            gravity = Gravity.CENTER
            alpha = 0f
            visibility = View.GONE
        }
        root.addView(hud, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply { topMargin = -dp(96) })

        /* 横滑进度浮层：居中的大号目标时间 + 下方一条细进度线（对齐主流播放器拖动画面） */
        seekHud = SeekHudView(this)
        seekHud.visibility = View.GONE
        root.addView(seekHud, FrameLayout.LayoutParams(dp(220), dp(112), Gravity.CENTER))

        controls = frame
        bindGestures(gestureLayer)
        setContentView(root)
        layoutControlRows()
        setControls(true, false)
    }

    /* 底栏只有一行，按钮和进度条并排。
       竖屏和横屏共用一套尺寸，不再「竖屏收小一档」：
       图标键统一 40dp 框 + 7dp 内边距（图标都画到 26dp，跟 快进/后退 这类图标键一样大），
       文字键 15sp、高度也钉成 40dp 并垂直居中，整行 center_vertical，图标和文字才对得齐；
       横屏空间够，再把 下一集 / 倍速 补回来 */
    private fun layoutControlRows() {
        if (audioOnly) return
        val wide = isFullscreen
        /* 图标键：四个键同一尺寸，谁的图标都不会显得小一号 */
        listOf(playPauseBtn, nextBtn, episodeIcon, fullscreenBtn).forEach { b ->
            b.setPadding(dp(7), dp(7), dp(7), dp(7))
            (b.layoutParams as? LinearLayout.LayoutParams)?.let { lp ->
                lp.width = dp(40)
                lp.height = dp(40)
                b.requestLayout()             // 直接改 LayoutParams 不会自动重排
            }
        }
        /* 文字键：字号提到 15sp，高度跟图标键对齐成 40dp 并居中 */
        listOf(speedBtn, subBtn, episodeBtn).forEach { b ->
            b.textSize = 15f
            b.gravity = Gravity.CENTER
            b.minWidth = dp(52)
            b.setPadding(dp(10), 0, dp(10), 0)
            (b.layoutParams as? LinearLayout.LayoutParams)?.let { lp ->
                lp.height = dp(40)
                b.requestLayout()
            }
        }
        /* 竖屏窄，选集也用图标；横屏恢复文字，认起来更清楚 */
        episodeBtn.visibility = if (wide) View.VISIBLE else View.GONE
        episodeIcon.visibility = if (wide) View.GONE else View.VISIBLE
        /* 竖屏底栏只留 播放/暂停 · 进度条（带当前时间/总时长）· 列表 · 最大化，下一集/倍速/字幕收掉 */
        nextBtn.visibility = if (wide) View.VISIBLE else View.GONE
        speedBtn.visibility = if (wide) View.VISIBLE else View.GONE
        subBtn.visibility = if (wide) View.VISIBLE else View.GONE
        syncSpeedBtn()
        (seek.layoutParams as? LinearLayout.LayoutParams)?.let { lp ->
            lp.marginStart = dp(if (wide) 10 else 8)
            lp.marginEnd = dp(if (wide) 10 else 8)
        }
    }

    /* 横屏空间足，「1x」这种缩写认不出来，1 倍速时改写「倍速」；
       选了别的档位仍回显数值，按钮上才看得出当前倍速 */
    private fun syncSpeedBtn() {
        if (!::speedBtn.isInitialized) return
        speedBtn.text = if (isFullscreen && abs(rate - 1f) < 0.001f) "倍速" else fmtRate(rate) + "x"
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun rippleBg(): Int {
        val out = TypedValue()
        return if (theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, out, true)) out.resourceId else 0
    }

    private fun iconBtn(res: Int, size: Int, onClick: () -> Unit): ImageButton {
        val b = ImageButton(this)
        b.setImageResource(res)
        b.scaleType = ImageView.ScaleType.CENTER_INSIDE
        b.setPadding(dp(8), dp(8), dp(8), dp(8))
        val bg = rippleBg(); if (bg != 0) b.setBackgroundResource(bg)
        b.setOnClickListener { onClick() }
        b.layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        return b
    }

    private fun timeText(): TextView = TextView(this).apply {
        setTextColor(themeSecondary()); textSize = 12f
        typeface = android.graphics.Typeface.MONOSPACE
    }

    private fun textBtn(label: String, onClick: () -> Unit): TextView = TextView(this).apply {
        text = label
        setTextColor(themeSecondary()); textSize = 13f
        setPadding(dp(12), dp(7), dp(12), dp(7))
        setOnClickListener { onClick() }
    }

    private fun closeSheet() {
        sheet?.let { (it.parent as? ViewGroup)?.removeView(it) }
        sheet = null
        sheetBottom = false
        sheetBack = null
    }

    /* 面板内返回：有父面板就回到父面板，没有就收掉当前面板 */
    private fun sheetBackOrClose() {
        val back = sheetBack
        if (back != null) {
            sheetBack = null
            back()
        } else {
            closeSheetAnimated()
        }
    }

    /* 面板按方向换形态：竖屏从底部弹（主流播放器做法），横屏仍从右侧抽屉滑出。
       heightPx > 0 用固定高度，否则按内容贴合 —— 倍速/设置贴合，选集给 0.6 屏高。
       onBack 非空时系统返回键和标题栏返回箭头会回到父面板。 */
    private fun openPanel(heightPx: Int, onBack: (() -> Unit)? = null, fill: LinearLayout.() -> Unit) {
        if (isFullscreen) openRightPanel(onBack, fill) else openBottomSheet(heightPx, onBack, fill)
    }

    private fun openBottomSheet(heightPx: Int, onBack: (() -> Unit)? = null, fill: LinearLayout.() -> Unit) {
        closeSheet()
        val dim = FrameLayout(this).apply {
            setBackgroundColor(if (themeDark()) 0x66000000 else 0x400F172A)
            isClickable = true
            setOnClickListener { closeSheetAnimated() }
        }
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = themeSolid(themePanel(), 18)
            setPadding(dp(16), dp(4), dp(16), dp(16))
            isClickable = true
            alpha = 0f                    // 量出高度前先别露，免得从 0 位置闪一下
        }
        panel.addView(View(this).apply {
            setBackgroundResource(R.drawable.bg_handle)
            layoutParams = LinearLayout.LayoutParams(dp(38), dp(4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = dp(7)
            }
        })
        panel.fill()
        val lp = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
        if (heightPx > 0) lp.height = heightPx
        dim.addView(panel, lp)
        rootLayout.addView(dim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        sheet = dim
        sheetBottom = true
        sheetBack = onBack
        panel.post {
            if (sheet !== dim) return@post
            panel.translationY = panel.height.toFloat()
            panel.alpha = 1f
            panel.animate().translationY(0f).setDuration(220).start()
        }
    }

    /* 底部弹窗的小标题：和右侧抽屉里的段落标题同一套字号 */
    private fun sheetTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(themePrimary())
        textSize = 15f
        setPadding(dp(2), dp(14), 0, dp(10))
    }

    /* 带返回箭头的标题（字幕设置 / 搜索字幕）：点击返回上一级设置面板 */
    private fun sheetTitleWithBack(text: String, onBack: () -> Unit): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8), 0, dp(4))
        }
        row.addView(ImageButton(this).apply {
            setImageResource(R.drawable.ic_back)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setColorFilter(themePrimary())
            setPadding(dp(5), dp(5), dp(5), dp(5))
            val bg = rippleBg()
            if (bg != 0) setBackgroundResource(bg)
            contentDescription = "返回"
            setOnClickListener { onBack() }
        }, LinearLayout.LayoutParams(dp(32), dp(32)))
        row.addView(TextView(this).apply {
            this.text = text
            setTextColor(themePrimary())
            textSize = 15f
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply { marginStart = dp(4) })
        return row
    }

    /* ── 右侧设置面板（倍速 / 播放方式 / 定时关闭共用）：占屏宽 30%，从右滑出 ── */
    private fun openRightPanel(onBack: (() -> Unit)?, fill: LinearLayout.() -> Unit) {
        closeSheet()
        val dim = FrameLayout(this).apply {
            setBackgroundColor(0x66000000)
            isClickable = true
            setOnClickListener { closeSheetAnimated() }
        }
        val panelW = panelWidth()
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = themeSolid(themePanel(), 16)
            setPadding(dp(16), dp(6), dp(14), dp(16))
            isClickable = true
        }
        panel.addView(divider())
        /* 设置项变多后横屏侧栏可能放不下：内容放进可滚动容器，不再被底部裁掉 */
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.fill()
        val scroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            addView(content, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        panel.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        panel.addView(divider())
        dim.addView(panel, FrameLayout.LayoutParams(panelW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END))
        rootLayout.addView(dim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        sheet = dim
        sheetBottom = false
        sheetBack = onBack
        panel.translationX = panelW.toFloat()
        panel.animate().translationX(0f).setDuration(200).start()
    }

    private fun panelWidth(): Int =
        (resources.displayMetrics.widthPixels * 0.34f).toInt().coerceAtLeast(dp(230))

    private fun chipView(name: String): TextView = TextView(this).apply {
        text = name
        textSize = 13f
        maxLines = 1
        gravity = Gravity.CENTER
        setPadding(dp(8), dp(6), dp(8), dp(6))
    }

    private fun styleChip(v: TextView, selected: Boolean) {
        v.setTextColor(if (selected) themePrimary() else themeSecondary())
        if (selected) v.background = themeSolid(if (themeDark()) 0x40FFFFFF else 0x160F172A, 7) else v.background = null
    }

    /* 右上角三点：播放设置（竖屏底部弹窗，横屏右侧抽屉） */
    private fun showSettingsPanel() {
        openPanel(0) {
            if (!audioOnly) {
                /* 字幕开关：开着才在下面露出「字幕设置」入口，关掉就收起来 */
                val settingsRow = subSettingsRow()
                addView(subToggleRow { on -> settingsRow.visibility = if (on) View.VISIBLE else View.GONE })
                addView(settingsRow)
                addView(divider())
            }
            addView(rateRow())
            addView(divider())
            addView(loopRow())
            addView(divider())
            addView(timerRow())
            addView(divider())
            addView(bgPlayRow())
        }
    }

    /* ── 字幕面板行 / 搜索弹窗 / 播放器挂载 ───────────────────── */
    private fun loadSubPrefs() {
        val sp = getSharedPreferences("fm", MODE_PRIVATE)
        subOn = sp.getBoolean("subOn", true)
        subSize = sp.getInt("subSize", 1).coerceIn(0, Subs.SIZE_NAMES.size - 1)
        subColor = sp.getInt("subColor", 0).coerceIn(0, Subs.COLOR_NAMES.size - 1)
        val lp = sp.getString("subLang", "zh") ?: "zh"
        subLangPref = if (Subs.LANG_MODES.contains(lp)) lp else "zh"
        subAuto = sp.getBoolean("subAuto", true)
    }

    private fun saveSubPrefs() {
        getSharedPreferences("fm", MODE_PRIVATE).edit()
            .putBoolean("subOn", subOn).putInt("subSize", subSize).putInt("subColor", subColor)
            .putString("subLang", subLangPref).putBoolean("subAuto", subAuto).apply()
    }

    private fun applySubStyle() {
        if (!::subtitleOverlay.isInitialized) return
        subtitleOverlay.setStyle(Subs.SIZE_SP[subSize], Subs.COLOR_VALUES[subColor])
    }

    private fun subLabel(s: Subs.Track): String {
        val l = s.label.ifEmpty { Subs.labelFor(s.lang) }
        return if (l == "未标注字幕" && s.lang.isEmpty()) l + " · " + s.ext.uppercase() else l
    }

    private fun subCardSurface(): GradientDrawable =
        themeSolid(if (themeDark()) 0x14FFFFFF else 0x0A0F172A, 12)

    private fun cardParams(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply { topMargin = dp(8) }

    /* 设置行左侧图标：统一 18dp、跟正文同色略淡，风格与现有矢量图标一致 */
    private fun rowIcon(res: Int): ImageView = ImageView(this).apply {
        setImageResource(res)
        scaleType = ImageView.ScaleType.CENTER_INSIDE
        setColorFilter(themePrimary())
        alpha = 0.85f
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /* 菜单里的字幕总开关：关=卸载文本轨并清画面，开=按当前语言模式重新匹配挂载 */
    private fun setSubtitleEnabled(on: Boolean, fromUser: Boolean = true) {
        if (subOn == on) return
        subOn = on
        saveSubPrefs()
        if (!on) {
            cancelSubLoads()
            ui.removeCallbacks(subCueTicker)
            player?.let { p ->
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            }
            subtitleOverlay.clear()
            if (fromUser) { showHud("字幕已关闭"); hideHudSoon() }
            return
        }
        /* 重新打开：清掉旧的挂载标记，让 applySubMode 真正重新挂上轨道 */
        subActive = null
        subAttachedUrl = null
        val t = tracks.getOrNull(index)
        if (t != null && player != null && !audioOnly) {
            applySubMode(subGen, t, allowFetch = true, fromUser = fromUser)
        }
    }

    private fun subToggleRow(onToggle: (Boolean) -> Unit = {}): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(12), 0, dp(12))
        }
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(this).apply {
            text = "字幕"
            setTextColor(themePrimary())
            textSize = 13f
        })
        texts.addView(TextView(this).apply {
            text = "自动匹配本机或字幕源字幕"
            setTextColor(themeSecondary())
            textSize = 11f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(rowIcon(R.drawable.ic_subtitles), LinearLayout.LayoutParams(dp(18), dp(18)))
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(7) })
        row.addView(Switch(this).apply {
            isChecked = subOn
            showText = false
            contentDescription = "字幕开关"
            setPadding(0, 0, 0, 0)
            setOnCheckedChangeListener { _, on ->
                setSubtitleEnabled(on)
                onToggle(on)
            }
        })
        return row
    }

    private fun subToggleCard(onToggle: (Boolean) -> Unit = {}): LinearLayout {
        val row = subToggleRow(onToggle)
        row.setPadding(dp(10), dp(11), dp(6), dp(11))
        row.background = subCardSurface()
        row.layoutParams = cardParams()
        return row
    }

    private fun subSettingsRow(): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(12), 0, dp(12))
            isClickable = true
            setOnClickListener { showSubtitlePanel(parent = { showSettingsPanel() }) }
            visibility = if (subOn) View.VISIBLE else View.GONE
        }
        row.addView(rowIcon(R.drawable.ic_tune), LinearLayout.LayoutParams(dp(18), dp(18)))
        row.addView(TextView(this).apply {
            text = "字幕设置"
            setTextColor(themePrimary())
            textSize = 13f
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(7) })
        row.addView(TextView(this).apply {
            text = "›"
            setTextColor(themeSecondary())
            textSize = 16f
        })
        return row
    }

    /* 字幕设置面板：搜索字幕 + 字幕显示设置（轨道 / 语言 / 字号 / 颜色），卡片式行样式。
       开关/切轨/切语言会改变其他行的选中态，重建 body 让高亮与开关状态立刻跟上。
       parent 非空时（从播放设置进入）返回键回到播放设置。 */
    private fun showSubtitlePanel(parent: (() -> Unit)? = null) {
        openPanel(0, onBack = parent) {
            addView(sheetTitleWithBack("字幕设置") { sheetBackOrClose() })
            val body = LinearLayout(this@VideoPlayerActivity).apply { orientation = LinearLayout.VERTICAL }
            addView(body, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            fun rebuild() {
                body.removeAllViews()
                body.addView(subToggleCard { body.post { rebuild() } })
                body.addView(subSearchRow { showSubSearchPanel(onBack = { showSubtitlePanel(parent) }) })
                body.addView(subClearCacheRow())
                /* 同一种语言只有一条字幕时，「字幕语言」已经能选到它，轨道行不再重复展示 */
                if (hasMultiTrackLang()) body.addView(subTrackRow(card = true) { body.post { rebuild() } })
                body.addView(subLangRow(card = true) { body.post { rebuild() } })
                body.addView(subSizeRow(card = true))
                body.addView(subColorRow(card = true))
            }
            rebuild()
        }
    }

    /* 是否存在同一语言下的多条字幕（简繁/多来源等），只有这时才需要手动选轨 */
    private fun hasMultiTrackLang(): Boolean {
        val counts = HashMap<String, Int>()
        for (s in subTracks) {
            val k = Subs.langFamily(s.lang)
            val n = (counts[k] ?: 0) + 1
            if (n > 1) return true
            counts[k] = n
        }
        return false
    }

    private fun subTrackRow(card: Boolean = false, onPicked: () -> Unit = {}): LinearLayout {
        val names = ArrayList<String>()
        subTracks.forEach { names.add(subLabel(it)) }
        if (names.isEmpty()) names.add("未找到字幕")
        val sel = {
            if (!subOn || subTracks.isEmpty()) -1
            else {
                val idx = subTracks.indexOfFirst { it.id == subActive }
                if (idx >= 0) idx else -1   // 中英双语合并态不属于单条轨道，不选任何单轨
            }
        }
        return chipGridRow("字幕轨道", names.toTypedArray(), sel, card = card, iconRes = R.drawable.ic_list) { i ->
            val s = subTracks.getOrNull(i) ?: return@chipGridRow
            if (!subOn) {
                showHud("请先开启字幕"); hideHudSoon()
                return@chipGridRow
            }
            /* 手动选了具体某条字幕：退出双语合并，并记住这条的语言 */
            val nextMode = if (Subs.isEn(s.lang)) "en" else "zh"
            if (subLangPref != nextMode) {
                subLangPref = nextMode
                saveSubPrefs()
            }
            pickSubtitle(s)
            onPicked()
        }
    }

    private fun subLangRow(card: Boolean = false, onPicked: () -> Unit = {}): LinearLayout =
        chipGridRow("字幕语言", Subs.LANG_NAMES, { Subs.LANG_MODES.indexOf(subLangPref).coerceAtLeast(0) }, card = card, iconRes = R.drawable.ic_translate) { i ->
            subLangPref = Subs.LANG_MODES[i]
            saveSubPrefs()
            subTracks = Subs.sortByPrefs(subTracks, Subs.prefsFor(subLangPref))
            val t = tracks.getOrNull(index)
            if (subOn && t != null && !audioOnly) {
                applySubMode(subGen, t, allowFetch = true, fromUser = true)
            } else {
                showHud(Subs.LANG_NAMES[i]); hideHudSoon()
            }
            onPicked()
        }

    private fun subSizeRow(card: Boolean = false): LinearLayout =
        chipGridRow("字幕字号", Subs.SIZE_NAMES, { subSize }, card = card, iconRes = R.drawable.ic_text_size) { i ->
            subSize = i
            saveSubPrefs()
            applySubStyle()
        }

    private fun subColorRow(card: Boolean = false): LinearLayout =
        chipGridRow("字幕颜色", Subs.COLOR_NAMES, { subColor }, card = card, iconRes = R.drawable.ic_palette) { i ->
            subColor = i
            saveSubPrefs()
            applySubStyle()
        }

    private fun subSearchRow(onClick: () -> Unit = { showSubSearchPanel() }): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(11), dp(8), dp(11))
            background = subCardSurface()
            layoutParams = cardParams()
            isClickable = true
            setOnClickListener { onClick() }
        }
        row.addView(rowIcon(R.drawable.ic_search), LinearLayout.LayoutParams(dp(18), dp(18)))
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(this).apply {
            text = "搜索字幕"
            setTextColor(themePrimary())
            textSize = 13f
        })
        texts.addView(TextView(this).apply {
            text = if (base.isEmpty()) "未连接服务器" else "按片名从字幕源搜索并下载"
            setTextColor(themeSecondary())
            textSize = 11f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(7) })
        row.addView(TextView(this).apply {
            text = "›"
            setTextColor(themeSecondary())
            textSize = 16f
        })
        return row
    }

    /* 清除字幕缓存：删掉服务器上本视频已下载的缓存字幕，方便重新搜索下载正确版本 */
    private fun subClearCacheRow(): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(11), dp(8), dp(11))
            background = subCardSurface()
            layoutParams = cardParams()
            isClickable = true
            setOnClickListener { confirmClearSubCache() }
        }
        row.addView(rowIcon(R.drawable.ic_subtitles), LinearLayout.LayoutParams(dp(18), dp(18)))
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(this).apply {
            text = "清除字幕缓存"
            setTextColor(themePrimary())
            textSize = 13f
        })
        texts.addView(TextView(this).apply {
            text = if (base.isEmpty()) "未连接服务器" else "删掉本视频已下载的缓存字幕，可重新下载"
            setTextColor(themeSecondary())
            textSize = 11f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(7) })
        return row
    }

    private fun confirmClearSubCache() {
        val t = tracks.getOrNull(index) ?: return
        val srel = serverRel(t)
        if (base.isEmpty() || srel.isEmpty()) { toast("当前没有可清除的在线字幕缓存"); return }
        AlertDialog.Builder(this)
            .setTitle("清除字幕缓存")
            .setMessage("将删除本视频在服务器上已下载的全部字幕缓存，本地字幕文件不受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("清除") { _, _ -> clearSubCache(t, srel) }
            .show()
    }

    private fun clearSubCache(t: Track, srel: String) {
        val o = JSONObject().put("rel", srel).put("libId", t.libId)
        val req = authedBuilder(base + "/api/sub/cache/clear?libId=" + Uri.encode(t.libId))
            .post(o.toString().toRequestBody(JSON_MEDIA)).build()
        val call = client?.newCall(req) ?: return
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!call.isCanceled()) ui.post { toast("清除字幕缓存失败：网络错误") }
            }
            override fun onResponse(call: Call, response: Response) {
                val body = try { response.use { if (!it.isSuccessful) "" else it.body?.string().orEmpty() } } catch (e: Exception) { "" }
                var cleared = -1
                try {
                    val jo = JSONObject(body)
                    if (jo.optBoolean("ok")) cleared = jo.optInt("cleared", 0)
                } catch (e: Exception) {}
                ui.post {
                    if (isFinishing || isDestroyed) return@post
                    if (cleared < 0) { toast("清除字幕缓存失败"); return@post }
                    dropCachedSubTracks(t)
                    toast(if (cleared > 0) "已清除 " + cleared + " 条缓存字幕，可点「搜索字幕」重新下载" else "本视频没有字幕缓存")
                }
            }
        })
    }

    /* 清缓存成功后同步本地状态：移除 cache: 轨道；当前挂的若含缓存字幕（单条 cache: 或 mix: 组合），
       先摘掉再用剩余轨道重挂。allowFetch=false：刚清完就别立刻自动下回同一条错版字幕。 */
    private fun dropCachedSubTracks(t: Track) {
        subTracks = subTracks.filterNot { it.id.startsWith("cache:") }
        val active = subActive
        val activeIsCache = active != null &&
            (active.startsWith("cache:") || (active.startsWith("mix:") && active.contains("cache:")))
        if (activeIsCache) {
            subGen++          // 作废在途的字幕加载回调
            cancelSubLoads()
            subActive = null
            subAttachedUrl = null
            ui.removeCallbacks(subCueTicker)
            if (::subtitleOverlay.isInitialized) subtitleOverlay.clear()
            if (subOn) applySubMode(subGen, t, allowFetch = false, fromUser = false)
        }
    }

    private fun serverRel(t: Track): String {
        if (t.rel.startsWith("http://") || t.rel.startsWith("https://")) return ""
        return t.rel
    }

    private fun authedBuilder(url: String): Request.Builder {
        val b = Request.Builder().url(url)
        if (!url.startsWith("http://127.0.0.1")) {
            val cookie = try { CookieManager.getInstance().getCookie(url) ?: "" } catch (e: Exception) { "" }
            if (cookie.isNotEmpty()) b.header("Cookie", cookie)
            val tok = try { getSharedPreferences("fm", MODE_PRIVATE).getString("token", "").orEmpty() } catch (e: Exception) { "" }
            if (tok.isNotEmpty()) b.header("Authorization", "Bearer " + tok)
        }
        return b
    }

    private fun cancelSubLoads() {
        subLoadGen++
        val list = synchronized(subLoadCalls) {
            val copy = subLoadCalls.toList()
            subLoadCalls.clear()
            copy
        }
        list.forEach { try { it.cancel() } catch (e: Exception) {} }
    }

    private fun stopSubtitleWork() {
        subGen++
        try { subCall?.cancel() } catch (e: Exception) {}
        try { subAutoCall?.cancel() } catch (e: Exception) {}
        try { subSearchCall?.cancel() } catch (e: Exception) {}
        try { subDownloadCall?.cancel() } catch (e: Exception) {}
        subCall = null; subAutoCall = null; subSearchCall = null; subDownloadCall = null
        cancelSubLoads()
        subTracks = emptyList()
        subActive = null
        subAttachedUrl = null
        subConfigured = false
        ui.removeCallbacks(subCueTicker)
        if (::subtitleOverlay.isInitialized) subtitleOverlay.clear()
    }

    /* 字幕不再写进 MediaItem：只给播放器视频地址，文本由 App 拉取/解析后交给 SubtitleOverlay 绘制 */
    private fun buildMediaItem(url: String): MediaItem = MediaItem.Builder().setUri(url).build()

    private fun localSubTracks(srel: String): List<Subs.Track> {
        if (srel.isEmpty()) return emptyList()
        return runCatching {
            Dl.init(this)
            Dl.localSubs(srel).map { e ->
                Subs.Track("local:" + e.lang + "." + e.ext, "local." + e.ext, e.ext, e.lang,
                    Subs.labelFor(e.lang), Dl.localSubUrl(srel, e.lang, e.ext), "local")
            }
        }.getOrDefault(emptyList())
    }

    private fun bestSubOf(pred: (Subs.Track) -> Boolean, mode: String): Subs.Track? {
        val prefs = Subs.prefsFor(mode)
        return Subs.sortByPrefs(subTracks.filter(pred), prefs).firstOrNull()
    }

    private fun bestZhSub(): Subs.Track? = bestSubOf({ Subs.isZh(it.lang) }, "zh")
    private fun bestEnSub(): Subs.Track? = bestSubOf({ Subs.isEn(it.lang) }, "en")

    /* 挂单条字幕：文本拉取与解析都在后台线程，回到主线程只换 Overlay 的 cue 列表，不碰播放器 */
    private fun attachSingle(p: ExoPlayer, t: Track, sub: Subs.Track, hud: Boolean = true) {
        subActive = sub.id
        subOn = true
        subAttachedUrl = sub.url
        saveSubPrefs()
        applySubStyle()
        subtitleOverlay.clear()
        loadSingleCues(p, sub, hud)
    }

    private fun loadSingleCues(p: ExoPlayer, sub: Subs.Track, hud: Boolean) {
        cancelSubLoads()
        val token = subLoadGen
        val subId = sub.id
        val isFile = sub.url.startsWith("file://")
        val call = if (isFile) null else (client?.newCall(authedBuilder(sub.url).build()) ?: return)
        if (call != null) synchronized(subLoadCalls) { subLoadCalls.add(call) }
        Thread {
            val text = fetchCueText(sub.url, call)
            if (call != null) synchronized(subLoadCalls) { subLoadCalls.remove(call) }
            val cues = if (text.isNullOrBlank()) emptyList() else Subs.parseCues(text, sub.ext)
            ui.post {
                if (token != subLoadGen || player !== p || isFinishing || isDestroyed) return@post
                if (!subOn || subActive != subId) return@post
                if (cues.isEmpty()) {
                    subAttachedUrl = null
                    if (hud) { showHud("字幕加载失败"); hideHudSoon() }
                    return@post
                }
                subtitleOverlay.setTimedCues(cues)
                subtitleOverlay.updatePosition(p.currentPosition)
                startSubCueTicker()
                if (hud) { showHud("字幕：" + subLabel(sub)); hideHudSoon() }
            }
        }.start()
    }

    private fun fetchCueText(url: String, call: Call?): String? {
        if (url.startsWith("file://")) {
            val path = Uri.parse(url).path ?: return null
            return try { java.io.File(path).readText(Charsets.UTF_8) } catch (e: Exception) { null }
        }
        return if (call != null) fetchCallText(call) else null
    }

    private fun pickSubtitle(sub: Subs.Track) {
        val p = player ?: return
        val t = tracks.getOrNull(index) ?: return
        attachSingle(p, t, sub, true)
    }

    /* 按当前「字幕语言」模式真正切换当前字幕（中文 / 英文 / 中英双语）。
       allowFetch=true 时目标语言缺失会自动向字幕源补下载；fromUser 时给出提示。
       返回 true 表示目标模式已落实。 */
    private fun applySubMode(gen: Int, t: Track, allowFetch: Boolean, fromUser: Boolean): Boolean {
        if (gen != subGen) return false
        val p = player ?: return false
        if (audioOnly) return false
        /* 字幕总开关关着：在途的自动下载/搜索回调回来也不能偷偷把字幕重新挂上 */
        if (!subOn) return false
        val srel = serverRel(t)
        val canFetch = allowFetch && base.isNotEmpty() && srel.isNotEmpty()
        fun noSubHint() {
            if (fromUser) {
                val what = when (subLangPref) { "en" -> "英文字幕"; "both" -> "中英字幕"; else -> "字幕" }
                showHud("没有找到" + what + "，可点「搜索字幕」手动下载"); hideHudSoon()
            }
        }
        when (subLangPref) {
            "en" -> {
                val en = bestEnSub()
                if (en != null) {
                    if (!subOn || subActive != en.id || subAttachedUrl != en.url) attachSingle(p, t, en, fromUser)
                    return true
                }
                if (canFetch) {
                    autoFetchSubtitle(t, gen, dual = false, langs = Subs.prefsFor("en"), hintOnFail = fromUser)
                    return false
                }
                val fallback = bestZhSub() ?: subTracks.firstOrNull()
                if (fallback != null) {
                    if (!subOn || subActive != fallback.id || subAttachedUrl != fallback.url) attachSingle(p, t, fallback, false)
                }
                if (fromUser) {
                    showHud(if (fallback != null) "未找到英文字幕，可点「搜索字幕」下载" else "未找到字幕，可点「搜索字幕」搜索")
                    hideHudSoon()
                }
                return false
            }
            "both" -> {
                var zh = bestZhSub() ?: subTracks.firstOrNull { !Subs.isEn(it.lang) }
                var en = bestEnSub()
                /* 双语不混版本：两条缓存字幕来自不同下载（providerId 不同）时，
                   换成最靠前的同 providerId 的一对；配不出对才维持原选择 */
                if (zh != null && en != null &&
                    zh.providerId.isNotEmpty() && en.providerId.isNotEmpty() && zh.providerId != en.providerId
                ) {
                    val enPool = subTracks.filter { Subs.isEn(it.lang) }
                    val pairZh = subTracks
                        .filter { Subs.isZh(it.lang) && it.providerId.isNotEmpty() }
                        .firstOrNull { z -> enPool.any { it.providerId == z.providerId } }
                    if (pairZh != null) {
                        zh = pairZh
                        en = enPool.first { it.providerId == pairZh.providerId }
                    }
                }
                if (zh != null && en != null) {
                    val mixId = "mix:" + zh.id + "|" + en.id
                    if (subOn && subActive == mixId && subAttachedUrl != null) return true
                    attachBilingual(zh, en, t, gen, p)
                    return true
                }
                if (canFetch) {
                    if (zh == null) {
                        autoFetchSubtitle(t, gen, dual = true, langs = Subs.prefsFor("both"), hintOnFail = fromUser)
                    } else {
                        autoFetchSubtitle(t, gen, dual = false, langs = Subs.prefsFor("en"), hintOnFail = fromUser)
                    }
                    return false
                }
                val one = zh ?: en
                if (one != null) {
                    if (!subOn || subActive != one.id || subAttachedUrl != one.url) attachSingle(p, t, one, false)
                }
                if (fromUser) {
                    showHud(if (one != null) "未找到另一种语言字幕，可点「搜索字幕」下载" else "未找到字幕，可点「搜索字幕」搜索")
                    hideHudSoon()
                }
                return false
            }
            else -> {
                val zh = bestZhSub() ?: subTracks.firstOrNull()
                if (zh != null) {
                    if (!subOn || subActive != zh.id || subAttachedUrl != zh.url) attachSingle(p, t, zh, fromUser)
                    return true
                }
                if (canFetch) {
                    autoFetchSubtitle(t, gen, dual = false, langs = Subs.prefsFor("zh"), hintOnFail = fromUser)
                    return false
                }
                noSubHint()
                return false
            }
        }
    }

    private fun fetchCallText(call: Call): String? {
        return try {
            call.execute().use { r -> if (!r.isSuccessful) null else r.body?.string() }
        } catch (e: Exception) { null }
    }

    /* 中英双语：后台拉取并解析中英两条字幕，按时间轴合并 cue 列表后交给 Overlay 绘制 */
    private fun attachBilingual(zh: Subs.Track, en: Subs.Track, t: Track, gen: Int, p: ExoPlayer) {
        val callZh = if (zh.url.startsWith("file://")) null else client?.newCall(authedBuilder(zh.url).build())
        val callEn = if (en.url.startsWith("file://")) null else client?.newCall(authedBuilder(en.url).build())
        if (callZh == null && !zh.url.startsWith("file://")) return
        if (callEn == null && !en.url.startsWith("file://")) return
        cancelSubLoads()
        val token = subLoadGen
        val mixId = "mix:" + zh.id + "|" + en.id
        subActive = mixId
        subAttachedUrl = mixId
        subtitleOverlay.clear()
        synchronized(subLoadCalls) {
            callZh?.let { subLoadCalls.add(it) }
            callEn?.let { subLoadCalls.add(it) }
        }
        Thread {
            val textZh = fetchCueText(zh.url, callZh)
            val textEn = fetchCueText(en.url, callEn)
            synchronized(subLoadCalls) {
                callZh?.let { subLoadCalls.remove(it) }
                callEn?.let { subLoadCalls.remove(it) }
            }
            val zhCues = if (textZh.isNullOrBlank()) emptyList() else Subs.parseCues(textZh, zh.ext)
            val enCues = if (textEn.isNullOrBlank()) emptyList() else Subs.parseCues(textEn, en.ext)
            val merged = Subs.mergeCueLists(zhCues, enCues)
            val fallback = if (zhCues.isNotEmpty()) zh to zhCues else if (enCues.isNotEmpty()) en to enCues else null
            ui.post {
                if (token != subLoadGen || gen != subGen || player !== p || isFinishing || isDestroyed) return@post
                /* 加载期间用户关掉了字幕：别再把结果挂回去或弹失败提示 */
                if (!subOn || subActive != mixId) return@post
                if (merged.isEmpty()) {
                    if (fallback != null) {
                        attachSingle(p, t, fallback.first, false)
                        showHud("字幕：" + subLabel(fallback.first)); hideHudSoon()
                    } else {
                        subActive = null
                        subAttachedUrl = null
                        showHud("中英字幕加载失败"); hideHudSoon()
                    }
                    return@post
                }
                saveSubPrefs()
                applySubStyle()
                subtitleOverlay.setTimedCues(merged)
                subtitleOverlay.updatePosition(p.currentPosition)
                startSubCueTicker()
                showHud("字幕：中英双语"); hideHudSoon()
            }
        }.start()
    }

    private fun showNoSubHint() {
        val what = when (subLangPref) { "en" -> "英文字幕"; "both" -> "中英字幕"; else -> "字幕" }
        showHud("没有找到" + what + "，可点「搜索字幕」手动下载")
        hideHudSoon()
    }

    /* 按语言从字幕源自动补下载。dual=true 时尽量一次把中英两条都备齐 */
    private fun autoFetchSubtitle(t: Track, gen: Int, dual: Boolean, langs: List<String>, hintOnFail: Boolean = false) {
        val srel = serverRel(t)
        fun finishFail() {
            if (gen != subGen || player == null || isFinishing || isDestroyed) return
            applySubMode(gen, t, allowFetch = false, fromUser = false)
            if (hintOnFail) showNoSubHint()
        }
        if (base.isEmpty() || srel.isEmpty()) { if (hintOnFail) finishFail(); return }
        try { subAutoCall?.cancel() } catch (e: Exception) {}
        val o = JSONObject().put("rel", srel).put("libId", t.libId).put("title", t.title)
            .put("langs", JSONArray(langs)).put("dual", dual)
        val req = authedBuilder(base + "/api/sub/auto?libId=" + Uri.encode(t.libId))
            .post(o.toString().toRequestBody(JSON_MEDIA)).build()
        val call = client?.newCall(req) ?: return
        subAutoCall = call
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!call.isCanceled()) ui.post { finishFail() }
            }
            override fun onResponse(call: Call, response: Response) {
                val body = try { response.use { if (!it.isSuccessful) "" else it.body?.string().orEmpty() } } catch (e: Exception) { "" }
                val list = ArrayList<Subs.Track>()
                var ok = false
                try {
                    val jo = JSONObject(body)
                    ok = jo.optBoolean("ok", false)
                    if (ok) {
                        val arr = jo.optJSONArray("subs")
                        if (arr != null) list.addAll(parseSubTracks(arr, base))
                        else jo.optJSONObject("sub")?.let { list.add(subTrackOf(it, base)) }
                    }
                } catch (e: Exception) {}
                ui.post {
                    if (gen != subGen || player == null || isFinishing || isDestroyed) return@post
                    if (!ok || list.isEmpty()) { finishFail(); return@post }
                    for (sub in list) {
                        if (subTracks.none { it.id == sub.id || it.url == sub.url }) {
                            subTracks = subTracks + sub
                        }
                    }
                    subTracks = Subs.sortByPrefs(subTracks, Subs.prefsFor(subLangPref))
                    val applied = applySubMode(gen, t, allowFetch = false, fromUser = false)
                    if (!applied && hintOnFail) showNoSubHint()
                }
            }
        })
    }

    private fun loadSubtitles(t: Track) {
        if (audioOnly) return
        val gen = subGen
        val srel = serverRel(t)
        /* 1. 离线优先：已下载视频的本机 sidecar，不发任何网络请求 */
        val local = localSubTracks(srel)
        if (local.isNotEmpty()) {
            subTracks = Subs.sortByPrefs(local, Subs.prefsFor(subLangPref))
            if (subOn) applySubMode(gen, t, allowFetch = false, fromUser = false)
            return
        }
        if (srel.isEmpty() || base.isEmpty()) return
        val langs = Uri.encode(Subs.prefsFor(if (subLangPref == "en") "en" else "zh").joinToString(","))
        val url = base + "/api/sub/list?libId=" + Uri.encode(t.libId) + "&rel=" + Uri.encode(srel) + "&langs=" + langs
        val call = client?.newCall(authedBuilder(url).build()) ?: return
        subCall = call
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { /* 静默降级：没有字幕也照常播 */ }
            override fun onResponse(call: Call, response: Response) {
                val body = try { response.use { if (!it.isSuccessful) "" else it.body?.string().orEmpty() } } catch (e: Exception) { "" }
                if (body.isEmpty()) return
                var list: List<Subs.Track> = emptyList()
                var configured = false
                try {
                    val o = JSONObject(body)
                    configured = o.optBoolean("configured", false)
                    list = Subs.sortByPrefs(parseSubTracks(o.optJSONArray("subs"), base), Subs.prefsFor(subLangPref))
                } catch (e: Exception) { return }
                ui.post {
                    if (gen != subGen || player == null || isFinishing || isDestroyed) return@post
                    subConfigured = configured
                    subTracks = list
                    if (list.isNotEmpty()) {
                        if (subOn) applySubMode(gen, t, allowFetch = subAuto && configured, fromUser = false)
                    } else if (subAuto && configured) {
                        autoFetchSubtitle(
                            t, gen, dual = subLangPref == "both",
                            langs = Subs.prefsFor(if (subLangPref == "en") "en" else "zh")
                        )
                    }
                }
            }
        })
    }

    /* 手动搜索字幕：可改关键词，点结果下载并挂载 */
    private fun showSubSearchPanel(onBack: (() -> Unit)? = null) {
        val t = tracks.getOrNull(index) ?: return
        val srel = serverRel(t)
        if (base.isEmpty() || srel.isEmpty()) { toast("当前不可搜索字幕"); return }
        val gen = subGen
        val input = EditText(this).apply {
            setText(Subs.searchHint(t.title, srel))
            setTextColor(themePrimary()); setHintTextColor(themeSecondary())
            textSize = 14f
            setSingleLine(true)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = themeSolid(if (themeDark()) 0x1AFFFFFF else 0x0D000000, 8)
        }
        val status = TextView(this).apply {
            setTextColor(themeSecondary()); textSize = 12f; setPadding(dp(2), dp(8), 0, 0)
        }
        val results = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val langArr = JSONArray(Subs.prefsFor(subLangPref))

        fun download(item: JSONObject) {
            val itemLang = item.optString("lang")
            val itemLangs = item.optJSONArray("langs")
            var hasEn = Subs.isEn(itemLang)
            var hasZh = Subs.isZh(itemLang)
            if (itemLangs != null) {
                for (j in 0 until itemLangs.length()) {
                    val l = itemLangs.optString(j)
                    if (Subs.isEn(l)) hasEn = true
                    if (Subs.isZh(l)) hasZh = true
                }
            }
            /* 点的是英文条目或当前是英文模式且该条目含英文，就按英文优先取文件 */
            val preferEn = when (subLangPref) {
                "en" -> hasEn
                else -> !hasZh && hasEn
            }
            val langs = if (preferEn) listOf("en", "zh-Hans", "zh-Hant", "zh") else Subs.prefsFor("zh")
            val dual = subLangPref == "both"
            val body = JSONObject().put("rel", srel).put("libId", t.libId)
                .put("id", item.optString("id")).put("provider", item.optString("provider", "assrt"))
                .put("langs", JSONArray(langs)).put("dual", dual).toString()
            val req = authedBuilder(base + "/api/sub/download?libId=" + Uri.encode(t.libId))
                .post(body.toRequestBody(JSON_MEDIA)).build()
            val call = client?.newCall(req) ?: return
            try { subDownloadCall?.cancel() } catch (e: Exception) {}
            subDownloadCall = call
            /* 点完就退回视频，下载在后台继续，完成后再自动挂上 */
            closeSheetAnimated()
            showHud("字幕后台自动下载中，下载后将自动加载")
            hideHudAfter(2500)
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (call.isCanceled()) return
                    ui.post {
                        if (subDownloadCall !== call) return@post
                        subDownloadCall = null
                        if (gen != subGen || player == null || isFinishing || isDestroyed) return@post
                        showHud("字幕下载失败，请稍后再试"); hideHudSoon()
                    }
                }
                override fun onResponse(call: Call, response: Response) {
                    val text = try { response.use { it.body?.string().orEmpty() } } catch (e: Exception) { "" }
                    val o = try { JSONObject(text) } catch (e: Exception) { null }
                    val got = ArrayList<Subs.Track>()
                    if (o != null && o.optBoolean("ok", false)) {
                        val arr = o.optJSONArray("subs")
                        if (arr != null) got.addAll(parseSubTracks(arr, base))
                        if (got.isEmpty()) o.optJSONObject("sub")?.let { got.add(subTrackOf(it, base)) }
                    }
                    ui.post {
                        if (subDownloadCall !== call) return@post
                        subDownloadCall = null
                        if (gen != subGen || player == null || isFinishing || isDestroyed) return@post
                        if (got.isEmpty()) {
                            val msg = o?.optJSONObject("error")?.optString("message").orEmpty()
                            showHud(if (msg.isNotEmpty()) msg else "字幕下载失败，请稍后再试")
                            hideHudSoon()
                            return@post
                        }
                        for (sub in got) {
                            subTracks = subTracks.filter { it.id != sub.id && it.url != sub.url } + sub
                        }
                        subTracks = Subs.sortByPrefs(subTracks, Subs.prefsFor(subLangPref))
                        subOn = true
                        val applied = applySubMode(gen, t, allowFetch = true, fromUser = false)
                        if (applied) {
                            val msg = if (subActive?.startsWith("mix:") == true) "字幕：中英双语"
                                else subTracks.firstOrNull { it.id == subActive }?.let { "字幕：" + subLabel(it) }
                                    ?: "字幕已加载"
                            showHud(msg); hideHudSoon()
                        } else {
                            showHud("字幕下载完成，正在加载"); hideHudSoon()
                        }
                    }
                }
            })
        }

        fun render(arr: JSONArray?) {
            results.removeAllViews()
            if (arr == null || arr.length() == 0) {
                status.text = "没有找到匹配的字幕，可以换个关键词再试"
                return
            }
            status.text = "点一条字幕下载并应用"
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val title = item.optString("title")
                val rawLabel = item.optString("label")
                val label = rawLabel.ifEmpty { Subs.labelFor(item.optString("lang")) }
                val fmt = item.optString("format").uppercase()
                val source = item.optString("source").trim()
                val downloads = item.optLong("downloads", 0L)
                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(10), dp(9), dp(10), dp(9))
                    isClickable = true
                    background = themeSolid(if (themeDark()) 0x14FFFFFF else 0x0A000000, 8)
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6) }
                    setOnClickListener { download(item) }
                }
                row.addView(TextView(this).apply {
                    text = title.ifEmpty { "未命名字幕" }
                    setTextColor(themePrimary()); textSize = 13f; maxLines = 2
                })
                /* 元信息统一用徽章展示：首行语言/格式/下载次数，次行来源，窄屏不裁掉关键字段 */
                val badgeWrap = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, dp(6), 0, 0)
                }
                val topBadges = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                topBadges.addView(subBadge(label.ifEmpty { "未知语言" }, accent = true, first = true))
                if (fmt.isNotEmpty()) topBadges.addView(subBadge(fmt))
                topBadges.addView(subBadge("↓ " + if (downloads > 0L) fmtDownloads(downloads) else "—"))
                badgeWrap.addView(topBadges, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT))
                val bottomBadges = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                bottomBadges.addView(subBadge("来源 " + source.ifEmpty { "未知" }, first = true))
                badgeWrap.addView(bottomBadges, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
                row.addView(badgeWrap, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT))
                results.addView(row)
            }
        }

        fun doSearch() {
            val q = input.text.toString().trim()
            if (q.isEmpty()) { status.text = "请输入关键词"; return }
            status.text = "搜索中…"
            results.removeAllViews()
            val body = JSONObject().put("rel", srel).put("libId", t.libId).put("q", q).put("langs", langArr).toString()
            val req = authedBuilder(base + "/api/sub/search?libId=" + Uri.encode(t.libId))
                .post(body.toRequestBody(JSON_MEDIA)).build()
            try { subSearchCall?.cancel() } catch (e: Exception) {}
            val call = client?.newCall(req)
            subSearchCall = call
            call?.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    ui.post { if (!call.isCanceled()) status.text = "搜索失败，请检查网络或字幕源配置" }
                }
                override fun onResponse(call: Call, response: Response) {
                    val text = try { response.use { it.body?.string().orEmpty() } } catch (e: Exception) { "" }
                    val o = try { JSONObject(text) } catch (e: Exception) { null }
                    ui.post {
                        if (call.isCanceled() || gen != subGen || isFinishing || isDestroyed) return@post
                        if (o == null || !response.isSuccessful) {
                            val msg = o?.optJSONObject("error")?.optString("message").orEmpty()
                            status.text = if (msg.isNotEmpty()) msg else "搜索失败，请检查网络或字幕源配置"
                            return@post
                        }
                        if (!o.optBoolean("configured", false)) {
                            status.text = "服务端还没有配置字幕源，请管理员在设置里填写 Assrt Token"
                            return@post
                        }
                        render(o.optJSONArray("results"))
                    }
                }
            })
        }

        val bar = LinearLayout(this@VideoPlayerActivity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(6), 0, 0)
        }
        bar.addView(TextView(this@VideoPlayerActivity).apply {
            text = "搜索"
            setTextColor(if (themeDark()) 0xFF111827.toInt() else 0xFFFFFFFF.toInt())
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(dp(18), dp(8), dp(18), dp(8))
            background = themeSolid(themePrimary(), 8)
            setOnClickListener { doSearch() }
        })
        bar.addView(TextView(this@VideoPlayerActivity).apply {
            text = "恢复默认关键词"
            setTextColor(themeSecondary()); textSize = 12f
            setPadding(dp(14), dp(8), 0, dp(8))
            setOnClickListener { input.setText(Subs.searchHint(t.title, srel)); doSearch() }
        })

        /* 面板头部：标题 + 关键词输入框 + 搜索栏 + 状态行，两种形态共用 */
        fun addHeader(c: LinearLayout) {
            c.addView(sheetTitleWithBack("搜索字幕") { sheetBackOrClose() })
            c.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            c.addView(bar)
            c.addView(status)
        }

        if (isFullscreen) {
            /* 横屏右侧抽屉本身已套了一层 ScrollView：结果直接铺开交给它滚动。
               再套一层同向 ScrollView 会和外层抢手势，表现就是结果只显示一屏、滑不动 */
            openRightPanel(onBack) {
                addHeader(this)
                addView(results, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
        } else {
            /* 竖屏底部弹窗：给一个上限高度，列表用 weight 占满标题/输入框之外剩下的高度单独滚动 */
            val h = (resources.displayMetrics.heightPixels * 0.72f).toInt()
            openBottomSheet(h, onBack) {
                addHeader(this)
                addView(ScrollView(this@VideoPlayerActivity).apply {
                    isVerticalScrollBarEnabled = false
                    addView(results, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            }
        }
        /* 打开弹窗就按默认关键词搜一次，少点一步 */
        ui.post { doSearch() }
    }

    /* 一行设置：图标 + 标题在左，选项在右；放不下时单行左右滑动，不换行
     * visible 用来按当前状态藏掉没意义的选项；card=true 时按字幕设置面板的卡片样式渲染 */
    private fun chipGridRow(label: String, names: Array<String>,
                            selectedOf: () -> Int, visible: (Int) -> Boolean = { true },
                            card: Boolean = false, iconRes: Int = 0,
                            onPick: (Int) -> Unit): LinearLayout {
        val chips = ArrayList<Pair<Int, TextView>>()
        val opts = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        names.forEachIndexed { i, name ->
            if (!visible(i)) return@forEachIndexed
            val v = chipView(name)
            chips.add(i to v)
            opts.addView(v, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(4) })
        }
        val scroller = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(opts, ViewGroup.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            if (card) {
                setPadding(dp(10), dp(11), dp(6), dp(11))
                background = subCardSurface()
                layoutParams = cardParams()
            } else {
                setPadding(dp(2), dp(13), 0, dp(13))
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
        }
        if (iconRes != 0) row.addView(rowIcon(iconRes), LinearLayout.LayoutParams(dp(18), dp(18)))
        row.addView(TextView(this).apply {
            text = label
            setTextColor(themePrimary())
            textSize = 13f
            maxLines = 1
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply { if (iconRes != 0) marginStart = dp(7) })
        /* 选项紧跟标题，放不下就滑；卡片行更窄，间距收一点给选项让位 */
        row.addView(scroller, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(if (card) 8 else 10) })

        val paint = {
            val sel = selectedOf()
            chips.forEach { (i, v) -> styleChip(v, i == sel) }
            scroller.post {
                chips.firstOrNull { it.first == sel }?.let { scroller.smoothScrollTo(Math.max(0, it.second.left - dp(8)), 0) }
            }
        }
        chips.forEach { (i, v) -> v.setOnClickListener { onPick(i); paint() } }
        paint()
        return row
    }

    /* 画面尺寸不再开放给用户调（面板里的「画面尺寸」已去掉），
       固定按片源原比例摆放，满屏拉伸 / 4:3 / 16:9 都不再需要入口 */

    /* 倍速入口：竖屏底栏不显示倍速按钮，收到设置面板里；档位表跟底栏 / 倍速磁贴共用 RATES */
    private fun rateRow(): LinearLayout {
        val names = Array(RATES.size) { fmtRate(RATES[it]) + "x" }
        return chipGridRow("倍速", names, { RATES.indexOfFirst { abs(it - rate) < 0.001f } }, iconRes = R.drawable.ic_speed) { i ->
            setRate(RATES[i])
            showHud("倍速 " + names[i]); hideHudSoon()
        }
    }

    private fun loopRow(): LinearLayout =
        chipGridRow("播放方式", LOOP_NAMES, { if (loopOne) 1 else 0 }, iconRes = R.drawable.ic_loop) { i ->
            loopOne = i == 1
            showHud(LOOP_NAMES[i]); hideHudSoon()
        }

    private fun timerRow(): LinearLayout =
        chipGridRow("定时关闭", TIMER_NAMES, { timerMode }, iconRes = R.drawable.ic_timer) { i ->
            setTimer(i)
            showHud(if (i == 0) "定时关闭已取消" else "定时关闭：" + TIMER_NAMES[i]); hideHudSoon()
        }

    private fun bgPlayRow(): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(12), 0, dp(12))
        }
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(this).apply {
            text = "后台自动播放"
            setTextColor(themePrimary())
            textSize = 13f
        })
        texts.addView(TextView(this).apply {
            text = "锁屏的时候后台自动播放音频"
            setTextColor(themeSecondary())
            textSize = 11f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(rowIcon(R.drawable.ic_headphones), LinearLayout.LayoutParams(dp(18), dp(18)))
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            .apply { marginStart = dp(7) })
        row.addView(Switch(this).apply {
            isChecked = bgAudio
            showText = false
            setPadding(0, 0, 0, 0)
            setOnCheckedChangeListener { _, on ->
                bgAudio = on
                player?.setWakeMode(if (on) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE)
                showHud(if (on) "后台自动播放已开启" else "后台自动播放已关闭")
                hideHudSoon()
            }
        })
        return row
    }

    private fun setTimer(mode: Int) {
        timerMode = mode
        timerRunnable?.let { ui.removeCallbacks(it) }
        timerRunnable = null
        val ms = when (mode) { 2 -> 30 * 60_000L; 3 -> 60 * 60_000L; else -> 0L }
        if (ms > 0) {
            val r = Runnable {
                timerMode = 0
                player?.pause()
                showHud("定时关闭：已暂停"); hideHudSoon()
            }
            timerRunnable = r
            ui.postDelayed(r, ms)
        }
    }

    /* 倍速：方块磁贴样式（沿用现有 6 档），竖屏从底部弹、横屏从右侧滑 */
    private fun showSpeedPanel() {
        val grid = speedTiles()
        openPanel(0) {
            if (isFullscreen) {
                addView(TextView(this@VideoPlayerActivity).apply {
                    text = "倍速"
                    setTextColor(themeSecondary())
                    textSize = 13f
                    setPadding(dp(2), dp(14), 0, dp(10))
                })
            } else {
                addView(sheetTitle("倍速"))
            }
            addView(grid, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
    }

    /* 倍速磁贴：两个面板形态共用一份，别写两套 */
    private fun speedTiles(): LinearLayout {
        var cur = 0
        for (k in RATES.indices) if (abs(RATES[k] - rate) < 0.001f) { cur = k; break }
        val tiles = ArrayList<TextView>()
        val grid = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, 0, dp(6))
        }
        RATES.indices.chunked(3).forEach { idxs ->
            val line = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            idxs.forEach { i ->
                val t = TextView(this).apply {
                    text = fmtRate(RATES[i]) + "x"
                    textSize = 14f
                    maxLines = 1
                    gravity = Gravity.CENTER
                }
                tiles.add(t)
                line.addView(t, LinearLayout.LayoutParams(0, dp(44), 1f).apply {
                    marginStart = dp(4); marginEnd = dp(4)
                })
            }
            grid.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                .apply { if (idxs.first() > 0) topMargin = dp(8) })
        }
        val paint = { tiles.forEachIndexed { i, v -> styleTile(v, i == cur) } }
        tiles.forEachIndexed { i, v ->
            v.setOnClickListener {
                cur = i; setRate(RATES[i]); paint()
                showHud("倍速 " + fmtRate(RATES[i]) + "x"); hideHudSoon()
            }
        }
        paint()
        return grid
    }

    private fun styleTile(v: TextView, selected: Boolean) {
        v.setTextColor(if (selected) themePrimary() else themeSecondary())
        v.background = themeSolid(if (selected) {
            if (themeDark()) 0x3DFFFFFF else 0x160F172A
        } else {
            if (themeDark()) 0x1FFFFFFF else 0x0A0F172A
        }, 10)
    }

    private fun divider(): View = View(this).apply {
        setBackgroundColor(if (themeDark()) 0x26FFFFFF else 0x1F0F172A)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1)))
    }

    /* 画面尺寸：满屏拉伸；原比例按片源；固定比例把画面拉伸进该比例的框里
     * 「满屏」只在横屏全屏下算数：竖屏拉伸会把人像片拉成一整屏变形，按原比例留黑边 */
    private fun applyScale(i: Int) {
        scaleMode = i.coerceIn(0, SCALE_NAMES.size - 1)
        videoFrame.stretch = scaleMode == 0 && isFullscreen
        videoFrame.fixedRatio = when (scaleMode) {
            2 -> 4f / 3f
            3 -> 16f / 9f
            else -> 0f
        }
    }

    /* 选集：竖屏从底部弹（0.6 屏高，主流播放器的手感），横屏仍从右侧抽屉滑出 */
    private fun showEpisodeDrawer() {
        if (!isFullscreen) {
            val h = (resources.displayMetrics.heightPixels * 0.6f).toInt()
            openBottomSheet(h) {
                addView(sheetTitle("选集  (" + tracks.size + ")"))
                addView(episodeList(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            }
            return
        }
        closeSheet()
        val dim = FrameLayout(this).apply {
            setBackgroundColor(if (themeDark()) 0x66000000 else 0x400F172A)
            isClickable = true
            setOnClickListener { closeSheetAnimated() }
        }
        val panelW = panelWidth()
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = themeSolid(themePanel(), 16)
            setPadding(dp(14), dp(16), dp(14), dp(16))
            isClickable = true
        }
        panel.addView(TextView(this).apply {
            text = "选集  (" + tracks.size + ")"
            setTextColor(themePrimary()); textSize = 15f
            setPadding(dp(8), dp(2), dp(8), dp(12))
        })
        panel.addView(episodeList(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        dim.addView(panel, FrameLayout.LayoutParams(panelW, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END))
        rootLayout.addView(dim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        sheet = dim
        panel.translationX = panelW.toFloat()
        panel.animate().translationX(0f).setDuration(220).start()
    }

    /* 选集列表：底部弹窗和右侧抽屉共用一份，别写两套 */
    private fun episodeList(): ScrollView {
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        tracks.forEachIndexed { i, t ->
            list.addView(TextView(this).apply {
                text = (i + 1).toString() + ". " + t.title
                textSize = 14f
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                setPadding(dp(10), dp(13), dp(10), dp(13))
                setTextColor(if (i == index) 0xFF0891B2.toInt() else themePrimary())
                setOnClickListener { playIndex(i, 0, true); closeSheetAnimated() }
            })
        }
        return ScrollView(this).apply { addView(list) }
    }

    private fun closeSheetAnimated() {
        val d = sheet ?: return
        sheet = null
        sheetBack = null
        val panel = (d as? ViewGroup)?.getChildAt(0)
        val parent = d.parent as? ViewGroup
        if (panel != null && parent != null) {
            val anim = panel.animate().setDuration(180)
            if (sheetBottom) anim.translationY(panel.height.toFloat()) else anim.translationX(panel.width.toFloat())
            anim.withEndAction { parent.removeView(d) }.start()
            d.animate().alpha(0f).setDuration(180).start()
        } else {
            parent?.removeView(d)
        }
        sheetBottom = false
    }

    /* ── 手势 ── */
    private fun bindGestures(target: View) {
        target.setOnTouchListener { v, e ->
            if (locked) return@setOnTouchListener true
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.x; downY = e.y; downT = System.currentTimeMillis()
                    moved = false; gesture = 0; seekDragging = false
                    ui.removeCallbacks(longRunnable)
                    /* 上一次单击还在等双击窗口：新一次按下先撤掉延迟回调，别让它在滑动途中把控件弹出来 */
                    ui.removeCallbacks(singleTapRunnable)
                    if (player?.isPlaying == true) ui.postDelayed(longRunnable, 500)
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.x - downX
                    val dy = e.y - downY
                    /* 密度与阈值每次现算，不钉死在闭包里：旋转/改显示大小后仍按当前屏幕换算 */
                    val density = resources.displayMetrics.density
                    val trigger = SwipeSeek.triggerPx(density, slop.toFloat())
                    if (gesture == 0) {
                        when (SwipeSeek.decideAxis(dx, dy, density, slop.toFloat())) {
                            SwipeSeek.Axis.HORIZONTAL -> {
                                val p = player
                                /* 横向已锁定：先抑制长按；时长未知时不进入拖动 */
                                moved = true
                                lastTapAt = 0
                                ui.removeCallbacks(longRunnable)
                                if (p != null && p.duration > 0L) {
                                    /* 锁定横滑：记下起点与播放态，拖动期间暂停，松手才真正 seek */
                                    gesture = 4
                                    seekStart = p.currentPosition.coerceIn(0L, p.duration)
                                    seekDuration = p.duration
                                    seekTarget = seekStart
                                    seekWasPlaying = p.playWhenReady
                                    seekDragging = true
                                    if (p.playWhenReady) p.pause()
                                    /* 拖动时把底栏（当前/总时长 + 进度条）一并亮出，和中央浮层配合着看 */
                                    setControls(true, false)
                                    hideRunnable?.let { ui.removeCallbacks(it) }
                                    centerBtn.visibility = View.GONE   // 暂停态下别让中央播放键盖住大号时间
                                    updateSeekHud()
                                }
                            }
                            SwipeSeek.Axis.VERTICAL -> {
                                gesture = if (downX < v.width / 2f) 2 else 1
                                moved = true
                                lastTapAt = 0
                                ui.removeCallbacks(longRunnable)
                                if (gesture == 2) {
                                    startBright = currentBrightness()
                                } else {
                                    startVol = am?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0
                                    maxVol = (am?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 15).coerceAtLeast(1)
                                }
                            }
                            SwipeSeek.Axis.NONE -> {
                                if (!moved && (abs(dy) > slop || abs(dx) > slop)) {
                                    /* 越过系统 slop 但方向还没定：先取消长按，继续等后续 MOVE 判定 */
                                    moved = true
                                    lastTapAt = 0
                                    ui.removeCallbacks(longRunnable)
                                }
                            }
                        }
                    }
                    if (gesture == 4) {
                        seekTarget = SwipeSeek.targetPosition(seekStart, seekDuration, dx, density, trigger)
                        updateSeekHud()
                    } else if (gesture == 1 || gesture == 2) {
                        val ratio = (downY - e.y) / v.height.toFloat().coerceAtLeast(1f)
                        if (gesture == 1) {
                            val nv = (startVol + ratio * maxVol).roundToInt().coerceIn(0, maxVol)
                            am?.setStreamVolume(AudioManager.STREAM_MUSIC, nv, 0)
                            showHud("音量 " + (nv * 100 / maxVol) + "%")
                        } else {
                            val nb = (startBright + ratio).coerceIn(0f, 1f)
                            applyBrightness(nb)
                            showHud("亮度 " + (nb * 100).roundToInt() + "%")
                        }
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    ui.removeCallbacks(longRunnable)
                    val dur = System.currentTimeMillis() - downT
                    if (gesture == 4) {
                        finishSwipeSeek(e.actionMasked == MotionEvent.ACTION_UP)
                    } else if (gesture == 3) exitFast()
                    else if (gesture == 1 || gesture == 2) hideHudSoon()
                    else if (!moved && dur < 500 && e.actionMasked == MotionEvent.ACTION_UP) {
                        /* 单击=显隐控件（延迟 240ms 等第二击）；双击=播放/暂停 */
                        val now = System.currentTimeMillis()
                        if (now - lastTapAt < 300) {
                            ui.removeCallbacks(singleTapRunnable)
                            lastTapAt = 0
                            togglePlay()
                        } else {
                            lastTapAt = now
                            ui.removeCallbacks(singleTapRunnable)
                            ui.postDelayed(singleTapRunnable, 240)
                        }
                    }
                    gesture = 0
                    seekDragging = false
                }
            }
            true
        }
    }

    /* 横滑拖动中：中央浮层显示大号目标时间 + 细进度线；底栏左侧时间停在拖动起点，进度条预览目标 */
    private fun updateSeekHud() {
        val ratio = if (seekDuration > 0L) (seekTarget.toFloat() / seekDuration).coerceIn(0f, 1f) else 0f
        ui.removeCallbacks(seekHudHide)
        seekHud.setData(fmt(seekTarget), ratio)
        fadeSeekHud(true)
        if (seekDuration > 0L) {
            seek.setProgress(ratio)
            curView.text = fmt(seekStart)
        }
    }

    /* 播放键与中央大按钮跟随播放态：拖动预览暂停不走 onIsPlayingChanged，结束时靠它对齐 */
    private fun syncPlayUi(playing: Boolean) {
        playingUi = playing
        playPauseBtn.setImageResource(if (playing) R.drawable.ic_pause else R.drawable.ic_play)
        centerBtn.setPlaying(playing)
        applyCenterVisibility()
    }

    /* 中央按钮显隐：暂停时常驻「播放」；播放中跟随控件层显示「暂停」，控件隐藏后一起收起；锁定隐藏 */
    private fun applyCenterVisibility(animate: Boolean = true) {
        if (!::centerBtn.isInitialized || player == null) return
        val show = !locked && (!playingUi || controlsShown)
        if (show) {
            /* 从 GONE 或半透明态出现时做一次「缩放 + 淡入」，切换更有质感 */
            if (centerBtn.visibility != View.VISIBLE || centerBtn.alpha < 1f) {
                centerBtn.animate().cancel()
                if (!animate) {
                    centerBtn.visibility = View.VISIBLE
                    centerBtn.alpha = 1f
                    centerBtn.scaleX = 1f
                    centerBtn.scaleY = 1f
                } else {
                    centerBtn.visibility = View.VISIBLE
                    centerBtn.alpha = 0f
                    centerBtn.scaleX = 0.82f
                    centerBtn.scaleY = 0.82f
                    centerBtn.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(150).start()
                }
            }
        } else if (centerBtn.visibility == View.VISIBLE) {
            centerBtn.animate().cancel()
            if (!animate) {
                centerBtn.alpha = 1f
                centerBtn.scaleX = 1f
                centerBtn.scaleY = 1f
                centerBtn.visibility = View.GONE
            } else {
                centerBtn.animate().alpha(0f).setDuration(150).withEndAction {
                    if (centerBtn.alpha < 0.05f) centerBtn.visibility = View.GONE
                }.start()
            }
        }
    }

    /* 松手：跳转到目标位置并按拖动前的播放态恢复；取消手势则原地恢复、不跳转 */
    private fun finishSwipeSeek(commit: Boolean) {
        val p = player
        seekDragging = false
        if (p != null && commit) {
            val target = seekTarget.coerceIn(0L, seekDuration.coerceAtLeast(0L))
            p.seekTo(target)
            /* 松手先让浮层停在最终目标上，稍作停留再淡出，跳转结果看得清 */
            val ratio = if (seekDuration > 0L) (target.toFloat() / seekDuration).coerceIn(0f, 1f) else 0f
            seekHud.setData(fmt(target), ratio)
            fadeSeekHud(true)
            ui.removeCallbacks(seekHudHide)
            ui.postDelayed(seekHudHide, 650)
        } else {
            /* 取消手势：不跳转，进度条/当前时间回到拖动前，浮层立即淡出别留残影 */
            if (seekDuration > 0L) {
                seek.setProgress(seekStart.toFloat() / seekDuration)
                curView.text = fmt(seekStart)
            }
            ui.removeCallbacks(hudRunnable)
            ui.removeCallbacks(seekHudHide)
            fadeHud(false)
            fadeSeekHud(false)
        }
        if (p == null) return
        if (seekWasPlaying) {
            seekResuming = true
            ui.removeCallbacks(seekResumeClear)
            ui.postDelayed(seekResumeClear, 1500)
            p.play()
        } else {
            /* 拖动前就是暂停，或拖动中被外部暂停：播放器已是暂停态不会再回调，手动同步一次界面 */
            seekResuming = false
            syncPlayUi(false)
            emit("state", trackJson().put("playing", false))
            publish()
            syncKeepScreenOn()
            showControls()
        }
    }

    private fun enterFast() {
        if (gesture != 0) return
        gesture = 3
        player?.setPlaybackSpeed(FAST)
        showHud("快进 " + fmtRate(FAST) + "x")
    }

    private fun exitFast() {
        player?.setPlaybackSpeed(rate)
        hideHudSoon()
    }

    private fun currentBrightness(): Float {
        val a = window.attributes
        if (a.screenBrightness >= 0f) return a.screenBrightness
        val v = runCatching { Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS) }.getOrDefault(128)
        return (v / 255f).coerceIn(0.05f, 1f)
    }

    private fun applyBrightness(v: Float) {
        val a = window.attributes
        a.screenBrightness = v.coerceIn(0.05f, 1f)
        window.attributes = a
    }

    /* ── HUD ── */
    private fun fadeHud(show: Boolean) {
        if (show) {
            hud.visibility = View.VISIBLE
            hud.animate().alpha(1f).setDuration(120).start()
        } else {
            hud.animate().alpha(0f).setDuration(220).withEndAction { hud.visibility = View.GONE }.start()
        }
    }

    private fun showHud(text: String) {
        hud.text = text
        ui.removeCallbacks(hudRunnable)
        fadeHud(true)
    }

    /* 横滑进度浮层的显隐：淡入快、淡出稍慢，拖动中每次移动都重置淡出计时 */
    private fun fadeSeekHud(show: Boolean) {
        if (!::seekHud.isInitialized) return
        if (show) {
            seekHud.visibility = View.VISIBLE
            seekHud.animate().cancel()
            seekHud.animate().alpha(1f).setDuration(90).start()
        } else {
            seekHud.animate().cancel()
            seekHud.animate().alpha(0f).setDuration(220)
                .withEndAction { seekHud.visibility = View.GONE }.start()
        }
    }

    private fun hideHudSoon() = hideHudAfter(700)

    private fun hideHudAfter(ms: Long) {
        ui.removeCallbacks(hudRunnable)
        ui.postDelayed(hudRunnable, ms)
    }

    /* ── 播放 ── */
    private fun playIndex(i: Int, startMs: Long, auto: Boolean) {
        if (tracks.isEmpty()) return
        /* 换集/换片前先把「当前这一集」的进度落盘（此时 index/player 还是旧的） */
        persistVideoProgress(true)
        stopSubtitleWork()
        /* 换集/换片前把横滑状态清干净：旧拖动不能把 seekTo 落到新播放器上，旧恢复回调也作废 */
        if (gesture == 4) gesture = -1    // 本次触摸剩余事件全部忽略，等下一次按下
        seekDragging = false
        seekResuming = false
        ui.removeCallbacks(seekResumeClear)
        ui.removeCallbacks(hudRunnable)
        ui.removeCallbacks(seekHudHide)
        if (::hud.isInitialized && hud.visibility == View.VISIBLE) fadeHud(false)
        if (::seekHud.isInitialized && seekHud.visibility == View.VISIBLE) fadeSeekHud(false)
        index = i.coerceIn(0, tracks.size - 1)
        val t = tracks[index]
        titleView.text = t.title
        subView.text = if (t.sub.isNotEmpty()) t.sub + "  ·  " + (index + 1) + "/" + tracks.size else (index + 1).toString() + "/" + tracks.size

        val url = mediaUrl(t.rel)
        /* 视频走这个 DataSource；字幕由 OkHttp 单独拉取，不再拼进 MediaItem */
        val cookieUrl = if (url.startsWith("http://127.0.0.1")) base else url
        val cookie = if (cookieUrl.isNotEmpty()) CookieManager.getInstance().getCookie(cookieUrl) ?: "" else ""
        val dsProps = HashMap<String, String>()
        if (cookie.isNotEmpty()) dsProps["Cookie"] = cookie
        val tok = try { getSharedPreferences("fm", MODE_PRIVATE).getString("token", "").orEmpty() } catch (e: Exception) { "" }
        if (tok.isNotEmpty()) dsProps["Authorization"] = "Bearer " + tok
        val dsBase = OkHttpDataSource.Factory(client!!).setDefaultRequestProperties(dsProps)
        val ds = DefaultDataSource.Factory(this, dsBase)
        val msf = DefaultMediaSourceFactory(ds)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(30000, 120000, 5000, 10000)
            .build()

        player?.release()
        val p = ExoPlayer.Builder(this)
            .setMediaSourceFactory(msf)
            .setLoadControl(loadControl)
            .build()
        p.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                subtitleOverlay.updatePosition(p.currentPosition)
                if (playing) startSubCueTicker()
                /* 横滑拖动期间的暂停只是预览手段：不弹中央播放键、不推暂停态给网页/通知栏 */
                if (seekDragging) {
                    syncKeepScreenOn()
                    return
                }
                if (seekResuming && !playing) return
                if (playing) seekResuming = false
                syncPlayUi(playing)
                emit("state", trackJson().put("playing", playing))
                publish()
                syncKeepScreenOn()
                /* 暂停即落盘：用户停下时把当前播放位置记下来 */
                if (!playing && player === p) persistVideoProgress(true)
                if (playing) scheduleHide() else showControls()
            }
            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int
            ) {
                if (player === p) subtitleOverlay.updatePosition(p.currentPosition)
            }
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                var w = videoSize.width * videoSize.pixelWidthHeightRatio
                var h = videoSize.height.toFloat()
                if (videoSize.unappliedRotationDegrees == 90 || videoSize.unappliedRotationDegrees == 270) {
                    val t = w; w = h; h = t
                }
                if (w > 0f && h > 0f) videoFrame.ratio = w / h
            }
            override fun onPlaybackStateChanged(state: Int) {
                loading.visibility = if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
                /* 缓冲时 isPlaying 还是 false，这里补一次，别让缓冲阶段熄屏 */
                syncKeepScreenOn()
                if (state == Player.STATE_ENDED) ui.post { onEnded() }
            }
            override fun onPlayerError(error: PlaybackException) {
                Log.w("VideoPlayer", "error: " + error.errorCodeName + " " + (error.message ?: ""))
                /* 断网/连不上服务器统一文案；其它错误也不暴露原生 code */
                val net = error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                    error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
                toast(if (net) Msg.NET_FAIL else "播放失败，请稍后重试")
            }
        })
        p.setWakeMode(if (bgAudio) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE)
        p.setVideoTextureView(tex)
        /* 后台自动下一集时窗口不可见，surface 挂不上：留标记，回前台由 reattachVideo 补挂 */
        if (!tex.isAvailable) videoDetached = true
        p.setMediaItem(buildMediaItem(url), startMs.coerceAtLeast(0))
        p.setPlaybackSpeed(rate)
        p.prepare()
        /* playWhenReady 在部分机型上要等一次 play() 才真正落地，两个都设，避免打开后停在 0:00 */
        p.playWhenReady = auto
        if (auto) p.play() else p.pause()
        player = p
        /* 记录 player 真正装着的那条视频（进度落盘按它归属，见 persistVideoProgress） */
        playingTrackId = t.id
        lastVProgAt = 0L
        if (!auto) syncPlayUi(false)
        syncKeepScreenOn()
        ui.removeCallbacks(ticker)
        ui.post(ticker)
        publish()
        emit("track", trackJson())
        loadSubtitles(t)
    }

    private fun setRate(r: Float) {
        rate = r
        player?.setPlaybackSpeed(r)
        syncSpeedBtn()
    }

    private fun fmtRate(r: Float): String {
        return if (abs(r - Math.round(r).toFloat()) < 0.001f) Math.round(r).toString()
        else String.format("%.2f", r).trimEnd('0').trimEnd('.')
    }

    private fun togglePlay() {
        val p = player ?: return
        seekResuming = false
        if (p.isPlaying) p.pause() else p.play()
        publish()
        showControls()
    }

    private fun goNext() {
        if (index + 1 < tracks.size) playIndex(index + 1, 0, true) else toast("已经是最后一集")
    }

    private fun onEnded() {
        when {
            loopOne -> { player?.seekTo(0); player?.play() }
            timerMode == 1 -> { timerMode = 0; emit("ended", trackJson()); player?.pause() }
            index + 1 < tracks.size -> playIndex(index + 1, 0, true)
            else -> { emit("ended", trackJson()); player?.pause() }
        }
    }

    private fun mediaUrl(rel: String): String {
        if (rel.startsWith("http://") || rel.startsWith("https://")) return rel
        /* 已下载的曲目优先走本机文件（127.0.0.1 小服务），不直连服务器、不耗流量 */
        val local = runCatching {
            Dl.init(this)
            if (Dl.isDownloaded(rel)) Dl.localUrl(rel) else ""
        }.getOrDefault("")
        if (local.isNotEmpty()) return local
        val enc = rel.split("/").joinToString("/") { Uri.encode(it) }
        return base + "/api/media/" + enc
    }

    /* ── 锁定 ── */
    private fun toggleLock() {
        locked = !locked
        lockBtn.setImageResource(if (locked) R.drawable.ic_lock else R.drawable.ic_unlock)
        if (locked) {
            setControls(false, true)
            centerBtn.visibility = View.GONE
        } else {
            showControls()
            if (player?.isPlaying != true) syncPlayUi(false)
        }
    }

    /* ── 事件回传 ── */
    private fun trackJson(): JSONObject {
        val o = JSONObject()
        o.put("index", index)
        o.put("total", tracks.size)
        if (index in tracks.indices) {
            val t = tracks[index]
            o.put("id", t.id); o.put("title", t.title); o.put("sub", t.sub)
        }
        return o
    }

    private fun emitTime() {
        val p = player ?: return
        val d = p.duration
        if (d <= 0) return
        val o = trackJson()
        o.put("cur", (if (seekDragging) seekTarget else p.currentPosition) / 1000.0)
        o.put("dur", d / 1000.0)
        o.put("playing", if (seekDragging) seekWasPlaying else p.isPlaying)
        emit("time", o)
    }

    private fun emit(type: String, data: JSONObject) {
        val json = data.toString().replace("\\", "\\\\").replace("'", "\\'")
        MainActivity.current?.js(
            "window.FM && FM.android && FM.android.onNativeVideo && FM.android.onNativeVideo('" + type + "', '" + json + "')"
        )
    }

    /* ── 通知栏 / 锁屏 ──
     * 播放页在场时这条通知归它：标题、上一集/下一集、播放态、进度都从 ExoPlayer 来，
     * 网页那边的同名推送在 MainActivity.Bridge 里让路（两边都写会互相覆盖成「暂停」）。
     * 每秒跟着 ticker 走一次，内容没变就只更新进度、不重发通知。 */
    fun publish() {
        val t = tracks.getOrNull(index) ?: return
        val p = player ?: return
        val on = if (seekDragging) seekWasPlaying
            else p.playWhenReady && p.playbackState != Player.STATE_ENDED
        /* 会话快照：播放页被系统回收后，通知栏点回来照原样拉起（位置最多差一拍 1 秒） */
        if (rawList.isNotEmpty()) {
            sessionList = rawList
            sessionIndex = index
            sessionStart = if (seekDragging) seekTarget else p.currentPosition
            sessionPlaying = on
            sessionTitle = t.title
        }
        val svc = PlaybackService.current
        if (svc == null) {
            /* 服务被系统收掉过：前台时拉起来，等下一拍（ticker）再喂内容。
               后台不允许起前台服务（12+ 会抛），等回到前台再说 */
            if (started) runCatching { PlaybackService.start(this) }
            notiKey = ""
            return
        }
        val key = index.toString() + "\u0000" + t.title + "\u0000" + t.sub + "\u0000" + on
        if (key != notiKey) {
            notiKey = key
            svc.updateTrack(t.title, t.sub, "")
            svc.updateNav(index > 0, index + 1 < tracks.size)
            svc.updatePlaying(on)
        }
        val d = p.duration
        if (d > 0) svc.updateProgress(if (seekDragging) seekTarget else p.currentPosition, d)
    }

    /* 通知栏 / 锁屏 / 耳机键的控制：视频在场时由这里执行（PlaybackService.act 转过来），
       不再丢给网页里那台已经暂停的音频播放器。
       切上一集/下一集跟着当前播放态走：暂停时切集不该自己响起来
       （画面上的「下一集」按钮是另一回事，那是用户盯着界面点的） */
    fun onMediaCommand(cmd: String) {
        val p = player ?: return
        /* 拖动中来了外部播放控制：播放态命令只更新松手后要恢复成的状态并立刻刷新通知栏，
           别让松手覆盖用户的意图；切集命令先放弃本次拖动，再照常切 */
        if (seekDragging) {
            when (cmd) {
                "toggle" -> { seekWasPlaying = !seekWasPlaying; publish() }
                "play" -> { seekWasPlaying = true; publish() }
                "pause" -> { seekWasPlaying = false; publish() }
                "next", "prev" -> {
                    finishSwipeSeek(false)
                    gesture = -1    // 本次触摸剩余事件忽略，别在切集后又续上旧拖动
                }
                else -> return
            }
            if (cmd != "next" && cmd != "prev") return
        }
        seekResuming = false
        when (cmd) {
            "toggle" -> if (p.playWhenReady) p.pause() else p.play()
            "play" -> p.play()
            "pause" -> p.pause()
            "next" -> if (index + 1 < tracks.size) playIndex(index + 1, 0, p.playWhenReady) else toast("已经是最后一集")
            "prev" -> if (index > 0) playIndex(index - 1, 0, p.playWhenReady) else toast("已经是第一集")
            else -> return
        }
        publish()   /* 立刻写回新状态，别等下一秒的 tick */
    }

    /* 通知栏被划掉：视频跟着停（后台只听声音时也一样），进度落盘后退出。
       否则又会变成「有声音、没入口」 */
    fun dismissFromNotification() {
        if (isFinishing) return
        player?.pause()
        finishWithClosed()
    }

    /* ── 控件显隐 ── */
    /* 字幕锚点：画面底边到窗口底部的距离（横屏上下有黑边时字幕贴画面底边，不落进黑边） */
    private fun syncSubtitleInsets() {
        if (!::subtitleOverlay.isInitialized || !::rootLayout.isInitialized || !::videoFrame.isInitialized) return
        val inset = (rootLayout.height - videoFrame.contentBottom).coerceAtLeast(0)
        subtitleOverlay.setVideoBottomInset(inset.toFloat())
    }

    private fun setControls(show: Boolean, animate: Boolean) {
        controlsShown = show
        controls.animate().cancel()
        lockBtn.visibility = if (isFullscreen && (show || locked)) View.VISIBLE else View.GONE
        if (!animate) {
            controls.alpha = if (show) 1f else 0f
            controls.visibility = if (show) View.VISIBLE else View.GONE
            applyCenterVisibility(false)
            return
        }
        controls.visibility = View.VISIBLE
        controls.animate().alpha(if (show) 1f else 0f).setDuration(200)
            .withEndAction { if (!controlsShown) controls.visibility = View.GONE }.start()
        applyCenterVisibility(true)
    }

    private fun showControls() {
        setControls(true, false)
        if (player?.isPlaying == true) scheduleHide()
    }

    private fun scheduleHide() {
        hideRunnable?.let { ui.removeCallbacks(it) }
        val r = Runnable { setControls(false, true) }
        hideRunnable = r
        ui.postDelayed(r, 3500)
    }

    private fun toggleControls() {
        if (controlsShown) setControls(false, true) else showControls()
    }

    /* ── 全屏：竖屏看片，点按钮才横过来 ── */
    private fun toggleFullscreen() = setFullscreen(!isFullscreen)

    /* 旋转/全屏切换不重建 Activity（Manifest 已声明 configChanges），播放器实例与播放状态原样保留；
       这里只重算随屏幕尺寸变化的画面尺寸与底栏布局。拖动中旋转时触摸坐标系已变（宽高对调），
       继续按旧 downX 算 dx 会跳变，所以直接取消这次拖动、恢复拖动前状态，并忽略本次触摸剩余事件 */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        slop = ViewConfiguration.get(this).scaledTouchSlop
        applyScale(scaleMode)
        layoutControlRows()
        if (seekDragging) {
            finishSwipeSeek(false)
            gesture = -1
        }
    }

    private fun setFullscreen(on: Boolean) {
        if (audioOnly || isFullscreen == on) return
        isFullscreen = on
        requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        if (on) goImmersive() else exitImmersive()
        applyScale(scaleMode)               /* 满屏只在横屏生效，转屏后重算画面尺寸 */
        layoutControlRows()                 /* 转屏后重排底栏（竖屏藏掉 下一集/倍速） */
        fullscreenBtn.setImageResource(if (on) R.drawable.ic_fullscreen_exit else R.drawable.ic_fullscreen)
        fullscreenBtn.contentDescription = if (on) "退出全屏" else "全屏"
        /* 锁定是横屏看片时才有的操作，回竖屏顺手解开 */
        if (!on && locked) {
            locked = false
            lockBtn.setImageResource(R.drawable.ic_unlock)
        }
        lockBtn.visibility = if (on) View.VISIBLE else View.GONE
        showControls()
    }

    /* 退出沉浸式：系统栏放回来，内容也不再铺到状态栏底下 */
    private fun exitImmersive() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }

    /* ── 生命周期 ── */
    private fun goImmersive() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            )
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        if (!audioOnly && isFullscreen) goImmersive()
        /* 窗口拿到焦点时 TextureView 的 surface 一定重建完了：后台释放过画面就在这儿补挂 */
        reattachVideo()
    }

    override fun onStart() {
        super.onStart()
        started = true
        /* 等这一帧窗口恢复再挂：onStart 时 surface 可能还没重建，直接挂会挂在空处 */
        if (videoDetached) tex.postDelayed({ reattachVideo() }, 60)
        syncKeepScreenOn()
        /* 回到前台补一次：后台期间服务可能被系统收掉，通知栏/锁屏状态也可能过期 */
        publish()
    }

    /* 失去前台（切后台 / 熄屏 / 盖了别的界面）：第一时间把进度落盘。
       onPause 一定在 onStop 之前、且此时 player 还在，位置最准 */
    override fun onPause() {
        super.onPause()
        persistVideoProgress(true)
    }

    override fun onStop() {
        super.onStop()
        started = false
        val p = player
        /* 切后台/熄屏：先把当前进度落盘，再走可能释放画面的逻辑 */
        persistVideoProgress(true)
        /* 记下离开前的播放态：API 28+ onSaveInstanceState 在 onStop 之后调用，
           此时非后台播放已被暂停，重建恢复时要按离开前的状态来 */
        stopWasPlaying = if (seekDragging) seekWasPlaying
            else p != null && p.playWhenReady && p.playbackState != Player.STATE_ENDED
        /* 拖动中被打断（切后台等）：放弃这次拖动、进度回原位；开着后台播放就恢复声音，否则停在暂停态 */
        if (seekDragging) {
            seekDragging = false
            gesture = -1
            ui.removeCallbacks(hudRunnable)
            ui.removeCallbacks(seekHudHide)
            fadeHud(false)
            fadeSeekHud(false)
            if (seekDuration > 0L) {
                seek.setProgress(seekStart.toFloat() / seekDuration)
                curView.text = fmt(seekStart)
            }
            if (seekWasPlaying && bgAudio) {
                seekResuming = true
                ui.removeCallbacks(seekResumeClear)
                ui.postDelayed(seekResumeClear, 1500)
                p?.play()
            } else {
                seekResuming = false
                syncPlayUi(false)
                emit("state", trackJson().put("playing", false))
                publish()
            }
        }
        if (p != null && bgAudio && p.playWhenReady && p.playbackState != Player.STATE_ENDED) {
            /* 后台只保留声音：释放视频画面，避免锁屏后继续解码画面 */
            p.clearVideoSurface()
            videoDetached = true
        } else {
            p?.pause()
        }
        syncKeepScreenOn()
    }

    /* 视频播放/缓冲期间保持屏幕常亮。没有这个 flag，系统休眠时间一到就熄屏，
       接着 onStop 走「后台只听声音」分支：声音还在、画面没了。
       纯音频页不申请，锁屏听音频要正常熄屏。 */
    private fun syncKeepScreenOn() {
        if (audioOnly) return
        val p = player
        val on = started && p != null && (p.isPlaying || p.playbackState == Player.STATE_BUFFERING)
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /* 后台释放过画面后重挂：只有 TextureView 真正可用时才挂，挂上才清标记。
       挂在尚未就绪的 surface 上不会报错，但画面不会回来（声音照常在），
       所以这里挂不上就保留标记，等窗口焦点回调再补一次。 */
    private fun reattachVideo(tries: Int = 0) {
        if (!videoDetached || isFinishing || isDestroyed) return
        val p = player
        if (p == null) {
            videoDetached = false
            return
        }
        if (!tex.isAvailable) {
            /* 窗口刚回来时 surface 要几十毫秒才重建：短轮询几次，别把这次机会浪费掉 */
            if (tries < 20) tex.postDelayed({ reattachVideo(tries + 1) }, 50)
            return
        }
        p.setVideoTextureView(tex)
        videoDetached = false
        syncKeepScreenOn()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        /* 面板开着先回上一级面板/收面板；横屏全屏再退回竖屏；最后才关播放器 */
        if (sheet != null) { sheetBackOrClose(); return }
        if (isFullscreen) { setFullscreen(false); return }
        finishWithClosed(true)
    }

    private fun finishWithClosed(back: Boolean = false) {
        /* 用户退出前先把进度落盘（此时 player 还在，位置最准），再通知网页、关页面 */
        persistVideoProgress(true)
        val o = trackJson()
        player?.let {
            o.put("cur", it.currentPosition / 1000.0)
            o.put("dur", (if (it.duration > 0) it.duration else 0L) / 1000.0)
        }
        /* back = 用户按返回（手势/返回键/左上角返回箭头）：网页侧据此落回影视频道首页；
           通知栏划掉退出不算，保持网页原页面 */
        if (back) o.put("back", true)
        closedEmitted = true
        /* 用户自己关的：会后快照作废，免得点通知又冒出一个已经关掉的视频 */
        clearSession()
        emit("closed", o)
        finish()
    }

    override fun onDestroy() {
        if (sessionStarted && current === this) {
            /* 被系统回收 / 划掉任务等异常退出：player 此时可能还在，先兜底落一次盘，
               确保即使 WebView 已经来不及写本地，原生也留住了最后的播放位置 */
            persistVideoProgress(true)
            current = null
            /* 不是用户自己关的（被系统回收 / 被 MainActivity 清栈）：也得告诉网页一声。
               不说的话网页一直停在「视频交给原生」，底栏播放键、封面点击全都没反应 */
            if (!closedEmitted) {
                val o = trackJson()
                player?.let {
                    o.put("cur", it.currentPosition / 1000.0)
                    o.put("dur", (if (it.duration > 0) it.duration else 0L) / 1000.0)
                }
                closedEmitted = true
                emit("closed", o)
            }
            /* 通知栏交还给网页里的音频播放器：让它把当前状态重推一遍。
               不推的话通知会停在刚关掉的这条视频上（标题、播放态都是死的） */
            MainActivity.current?.js("window.FM && FM.android && FM.android.syncMedia && FM.android.syncMedia(true)")
        }
        super.onDestroy()
        ui.removeCallbacks(ticker)
        ui.removeCallbacks(hudRunnable)
        ui.removeCallbacks(longRunnable)
        ui.removeCallbacks(singleTapRunnable)
        ui.removeCallbacks(seekResumeClear)
        ui.removeCallbacks(seekHudHide)
        hideRunnable?.let { ui.removeCallbacks(it) }
        stopSubtitleWork()
        player?.release()
        player = null
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    private fun fmt(ms: Long): String {
        val s = ms / 1000
        val h = s / 3600
        /* 超过 1 小时才带小时位，否则保持 m:ss */
        return if (h > 0) String.format("%d:%02d:%02d", h, (s % 3600) / 60, s % 60)
        else String.format("%d:%02d", s / 60, s % 60)
    }
}

/* ── 自绘细进度条：细轨道 + 缓冲 + 白色进度 + 拖动圆点 ── */
class VideoSeekBar(ctx: Context) : View(ctx) {

    private var progress = 0f
    private var buffered = 0f
    private var dragging = false
    var onSeek: ((Float) -> Unit)? = null

    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x33FFFFFF }
    private val bufPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x66FFFFFF }
    private val progPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() }
    private val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() }

    private fun dp(v: Float) = v * resources.displayMetrics.density
    private fun edgeL(): Float = dp(6f)
    private fun edgeR(): Float = width - dp(6f)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), dp(26f).toInt())
    }

    override fun onDraw(c: Canvas) {
        val cy = height / 2f
        val l = edgeL(); val r = edgeR(); val w = (r - l).coerceAtLeast(1f)
        val th = if (dragging) dp(4f) else dp(2.5f)
        c.drawRoundRect(l, cy - th / 2, r, cy + th / 2, th / 2, th / 2, trackPaint)
        if (buffered > 0f) {
            val bx = l + w * buffered.coerceIn(0f, 1f)
            c.drawRoundRect(l, cy - th / 2, bx, cy + th / 2, th / 2, th / 2, bufPaint)
        }
        val px = l + w * progress.coerceIn(0f, 1f)
        c.drawRoundRect(l, cy - th / 2, px, cy + th / 2, th / 2, th / 2, progPaint)
        val tr = if (dragging) dp(7f) else dp(4.5f)
        c.drawCircle(px, cy, tr, thumbPaint)
    }

    private fun ratioAt(x: Float): Float {
        val l = edgeL(); val r = edgeR()
        return ((x - l) / (r - l)).coerceIn(0f, 1f)
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragging = true
                progress = ratioAt(e.x)
                parent?.requestDisallowInterceptTouchEvent(true)
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                progress = ratioAt(e.x)
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                dragging = false
                progress = ratioAt(e.x)
                invalidate()
                onSeek?.invoke(progress)
                return true
            }
        }
        return super.onTouchEvent(e)
    }

    fun setProgress(p: Float) { if (!dragging) { progress = p.coerceIn(0f, 1f); invalidate() } }
    fun setBuffered(b: Float) { buffered = b.coerceIn(0f, 1f); invalidate() }
}

/* ── 中央播放/暂停键：白色圆盘 + 黑色图标（参考截图：播放=三角，暂停=双竖条）──
 * 圆盘略透，保留按下轻微缩小反馈；三角按视觉重心略右移，并用圆角描边收边。
 */
class CenterPlayButton(ctx: Context) : View(ctx) {

    private val density = resources.displayMetrics.density
    private fun dp(v: Float) = v * density

    private var playing = false

    private val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xF2FFFFFF.toInt() }
    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF0B0B0B.toInt() }
    private val triPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFF0B0B0B.toInt()
        style = Paint.Style.FILL_AND_STROKE
        strokeWidth = dp(2.4f)
        strokeJoin = Paint.Join.ROUND
    }
    private val tri = Path()

    init {
        isClickable = true
        isFocusable = true
        contentDescription = "播放"
    }

    fun setPlaying(p: Boolean) {
        if (playing != p) {
            playing = p
            contentDescription = if (p) "暂停" else "播放"
            invalidate()
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
    }

    override fun onDraw(c: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val sc = if (isPressed) 0.93f else 1f
        c.save()
        c.scale(sc, sc, cx, cy)

        val r = minOf(cx, cy) - dp(2f)
        c.drawCircle(cx, cy, r, discPaint)

        if (playing) {
            /* 暂停：两条圆角竖条，整体水平居中 */
            val barH = r * 0.85f
            val barW = r * 0.23f
            val gap = r * 0.26f
            val rad = barW * 0.32f
            val top = cy - barH / 2f
            val bottom = cy + barH / 2f
            val left = cx - (barW * 2 + gap) / 2f
            c.drawRoundRect(left, top, left + barW, bottom, rad, rad, iconPaint)
            val right = left + barW + gap
            c.drawRoundRect(right, top, right + barW, bottom, rad, rad, iconPaint)
        } else {
            /* 播放：圆角三角，往右挪一点抵消竖直直边的视觉偏重 */
            val triH = r * 0.85f
            val triW = triH * 0.86f
            val left = cx - triW / 2f + triW * 0.06f
            val top = cy - triH / 2f
            tri.reset()
            tri.moveTo(left, top)
            tri.lineTo(left, top + triH)
            tri.lineTo(left + triW, cy)
            tri.close()
            c.drawPath(tri, triPaint)
        }

        c.restore()
    }

    override fun setPressed(pressed: Boolean) {
        if (isPressed != pressed) {
            super.setPressed(pressed)
            invalidate()
        }
    }
}

/* ── 横滑进度浮层：大号目标时间 + 下方一条细进度线 ──
 * 参照主流播放器拖动时的观感：正中间一个很醒目的大字时间（拖动目标位置），
 * 下面用一条细线 + 圆点标出目标在整段时长里的位置；不加背板，白字带阴影直接压在画面上。
 */
class SeekHudView(ctx: Context) : View(ctx) {

    private var timeText = "0:00"
    private var ratio = 0f

    private val density = resources.displayMetrics.density
    private fun dp(v: Float) = v * density

    private val timePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFFFFFFF.toInt()
        textSize = dp(40f)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
        setShadowLayer(dp(6f), 0f, dp(1f), 0xCC000000.toInt())
    }
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x59FFFFFF }
    private val progPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() }
    private val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt() }

    fun setData(text: String, r: Float) {
        timeText = text
        ratio = r.coerceIn(0f, 1f)
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), dp(112f).toInt())
    }

    override fun onDraw(c: Canvas) {
        val w = width.toFloat()
        /* 大号时间：基线略高于竖直中线，视觉重心更稳 */
        c.drawText(timeText, w / 2f, height * 0.44f, timePaint)

        /* 细进度线：目标位置之前的填白，再叠一个圆点 */
        val trackW = (w - dp(28f)).coerceAtLeast(1f)
        val left = (w - trackW) / 2f
        val cy = height * 0.78f
        val th = dp(3f)
        c.drawRoundRect(left, cy - th / 2f, left + trackW, cy + th / 2f, th / 2f, th / 2f, trackPaint)
        val px = left + trackW * ratio
        c.drawRoundRect(left, cy - th / 2f, px, cy + th / 2f, th / 2f, th / 2f, progPaint)
        c.drawCircle(px, cy, dp(4.5f), thumbPaint)
    }
}

/* ── 画面容器：stretch=false 保持原比例居中留黑边；true 拉伸铺满 ──
 * 只决定视频画面在屏幕上的尺寸与居中方式，容器本身始终占满全屏。
 */
class AspectLayout(ctx: Context) : ViewGroup(ctx) {

    var stretch = false
        set(v) { if (field != v) { field = v; requestLayout() } }

    /** 视频宽高比（width / height），<=0 表示未知，按铺满处理 */
    var ratio = 0f
        set(v) { if (field != v) { field = v; requestLayout() } }

    /** 强制画面比例（0 = 跟随片源），如 4:3 / 16:9；画面会拉伸进该比例的框 */
    var fixedRatio = 0f
        set(v) { if (field != v) { field = v; requestLayout() } }

    private var childW = 0
    private var childH = 0

    /** 画面内容底边在容器内的 y 坐标（含上下黑边时用于字幕贴画面底边） */
    var contentBottom = 0
        private set

    /** 画面内容布局完成后回调（尺寸/比例变化时刷新字幕锚点） */
    var onContentLayout: (() -> Unit)? = null

    init { setClipChildren(true) }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val pw = MeasureSpec.getSize(widthMeasureSpec)
        val ph = MeasureSpec.getSize(heightMeasureSpec)
        setMeasuredDimension(pw, ph)

        /* 还没拿到画面尺寸时按 16:9 留边：否则第一帧出来前会把画面拉满整屏，糊得很难看 */
        val r = when {
            fixedRatio > 0f -> fixedRatio
            ratio > 0f -> ratio
            else -> 16f / 9f
        }
        if (stretch || pw <= 0 || ph <= 0) {
            childW = pw; childH = ph
        } else if (pw / ph.toFloat() > r) {
            /* 屏幕比画面更宽：贴高度，左右留边 */
            childH = ph; childW = (ph * r + 0.5f).toInt()
        } else {
            /* 屏幕比画面更窄：贴宽度，上下留边 */
            childW = pw; childH = (pw / r + 0.5f).toInt()
        }

        if (childCount > 0) {
            getChildAt(0).measure(
                MeasureSpec.makeMeasureSpec(childW, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(childH, MeasureSpec.EXACTLY)
            )
        }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        if (childCount == 0) return
        val cx = (width - childW) / 2
        val cy = (height - childH) / 2
        getChildAt(0).layout(cx, cy, cx + childW, cy + childH)
        contentBottom = cy + childH
        onContentLayout?.invoke()
    }
}

