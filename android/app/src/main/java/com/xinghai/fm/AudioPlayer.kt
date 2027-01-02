package com.xinghai.fm

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.webkit.CookieManager
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * ── 原生音频播放 ───────────────────────────────────────
 *
 * 为什么把音频从 WebView 手里接过来：
 * 熄屏 / 进后台后 WebView 的渲染进程被系统节流，<audio> 在后台连数据源都建不起来
 * （实测 readyState 恒 0、networkState 恒 3，loadedmetadata / error 都不触发），
 * play() 永远不 resolve。表现为「通知栏点播放没声音、进度 0:00，必须点开界面才能播」。
 *
 * ExoPlayer 不受这套节流：自己持有音频焦点、自己拿 WakeLock，锁屏 / 休眠 / 后台照常播。
 *
 * 分工：这里只负责「出声 + 位置」；通知栏与锁屏状态由 PlaybackService 统一写
 * （与视频播放器同一套）；队列 / 切集 / 循环 / 进度落盘仍以网页为唯一真相。
 */
class AudioPlayer(private val ctx: Context) {

    companion object {
        private const val TAG = "AudioPlayer"
        private const val PREFS = "fm_audio"
        private const val KEY_PROGRESS = "last_progress"
        private const val PERSIST_EVERY_MS = 5000L
        /* 重试等待期间 ExoPlayer 处于 IDLE、不持有自己的唤醒锁：临时拿一把
           短锁让退避定时器和重新缓冲能在熄屏/Doze 下跑完 */
        private const val RETRY_WAKE_MS = 60_000L
        /* 切歌 / 播完自动续下一首期间，ExoPlayer 以 playWhenReady=false 准备新源
           不持有自己的唤醒锁，服务侧播放锁也在播完那一刻释放了。没有这把锁，熄屏
           休眠下准备新源 / 网页回推会悬停，表现为「播完不切下一首」。 */
        private const val TRANSITION_WAKE_MS = 60_000L

        /* 主线程访问；MainActivity 创建后立刻登记，供 audioState() / 媒体按钮判断 */
        @Volatile
        var current: AudioPlayer? = null

        /* 原生落盘的最新进度（进程重启、网页被回收后靠它把进度补回来）。
           字段：id / rel / pos(ms) / dur(ms) / t(ms) / playing / libId */
        fun persisted(ctx: Context): JSONObject? = runCatching {
            val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_PROGRESS, null)
            if (raw.isNullOrEmpty()) null else JSONObject(raw)
        }.getOrNull()

        /* 没有活跃播放器时给网页的状态快照：落盘记录一律按「暂停」交给网页，
           避免旧播放态被当成正在播放 */
        fun persistedState(ctx: Context): String = runCatching {
            val rec = persisted(ctx)
            if (rec != null) {
                rec.put("exists", true)
                rec.put("playing", false)
                rec.toString()
            } else {
                JSONObject().put("exists", false).toString()
            }
        }.getOrElse { "{\"exists\":false}" }
    }

    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private val retry = AudioRetry()
    /* 最近一次 load 的参数：重试时按它重建数据源（重新读 CookieManager 拿最新会话 cookie） */
    private data class LoadReq(
        val id: String,
        val rel: String,
        val startMs: Long,
        val autoplay: Boolean,
        val speed: Float,
        val radio: Boolean
    )
    private var lastReq: LoadReq? = null
    private var retryTask: Runnable? = null
    private var retryPending = false
    private var retryWake: PowerManager.WakeLock? = null
    private var transitionWake: PowerManager.WakeLock? = null

    /* 上次把进度写进 SharedPreferences 的时刻（毫秒）。audioState() 把它带给网页，
       用来和本地/服务端的进度比新旧——暂停很久的记录不能拿「现在」冒充新进度覆盖别处 */
    @Volatile
    var lastPersistAt: Long = 0L
        private set

    /* 当前曲目是否已经拿到可信位置（新曲目在网页 seek/play 过来之前不落盘，
       避免用 pos=0 的新时间戳盖掉旧进度） */
    private var persistReady = false
    /* stop()/release() / 换源过渡期里 ExoPlayer 的监听器会同步回调，先挡住落盘 */
    private var suppressPersist = false

    /* 给 JS 桥的只读状态快照。ExoPlayer 只能在主线程读，JS 桥回调在 JavaBridge 线程，
       所以由主线程在这些状态变化时刷新，audioState() 只读这个字符串 */
    @Volatile
    private var stateSnapshot: String = ""

    fun snapshotJson(): String = stateSnapshot

    /* 网页预推的相邻曲目提示（见 AudioNav）。跨线程写读，整体替换引用即可 */
    @Volatile
    private var nav: AudioNav = AudioNav.EMPTY

    fun setNav(next: AudioNav) {
        nav = next ?: AudioNav.EMPTY
    }

    val currentLibId: String get() = libId

    fun refreshStateCache() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post { refreshStateCache() }
            return
        }
        stateSnapshot = runCatching {
            if (trackId.isNotEmpty()) {
                val o = JSONObject()
                o.put("exists", true)
                o.put("id", trackId)
                o.put("playing", isPlaying)
                o.put("pos", position.toDouble())
                o.put("dur", duration.toDouble())
                o.put("t", lastPersistAt.toDouble())
                if (libId.isNotEmpty()) o.put("libId", libId)
                o.toString()
            } else {
                persistedState(ctx)
            }
        }.getOrElse { "{\"exists\":false}" }
    }

    /* 播放中每 5 秒把位置落一份盘：网页的进度上报靠 JS，后台/熄屏时 WebView 可能
       被节流甚至回收，原生这边得自己兜底，否则醒来后进度会回退到进后台前 */
    private val persistTick = object : Runnable {
        override fun run() {
            if (!isPlaying) return
            persistNow()
            handler.postDelayed(this, PERSIST_EVERY_MS)
        }
    }

    private fun syncPersistTick() {
        handler.removeCallbacks(persistTick)
        if (isPlaying) handler.postDelayed(persistTick, PERSIST_EVERY_MS)
    }

    /* 立刻落盘当前进度。所有关键点（暂停/切源/进度条拖动/退出/播完/每 5 秒）都调 */
    fun persistNow() {
        if (suppressPersist || !persistReady) return
        val p = player ?: return
        val id = trackId
        if (id.isEmpty()) return
        val pos = p.currentPosition.coerceAtLeast(0L)
        val dur = duration
        val now = System.currentTimeMillis()
        val o = JSONObject()
            .put("id", id)
            .put("rel", trackRel)
            .put("pos", pos.toDouble())
            .put("dur", dur.toDouble())
            .put("t", now.toDouble())
            .put("playing", isPlaying)
            .put("libId", libId)
        runCatching {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_PROGRESS, o.toString()).apply()
        }
        lastPersistAt = now
        refreshStateCache()
    }

    /* 网页侧回调：状态变了 / 播完了 / 出错，都从这里报回去 */
    var onState: (() -> Unit)? = null
    var onEnded: (() -> Unit)? = null
    var onError: ((String) -> Unit)? = null
    /* 原生自己切了歌（播完自动下一首 / 蓝牙上一首下一首）：通知网页同步队列下标 */
    var onSwitched: ((String, AudioNav.Target) -> Unit)? = null

    var trackId: String = ""
        private set
    var trackRel: String = ""
        private set
    /* 当前是不是电台曲目：电台断流由网页自动换新线路重连，原生不弹即时错误提示，
       等网页把重试次数用尽后再统一报错 */
    private var trackRadio: Boolean = false
    val isRadio: Boolean get() = trackRadio

    /* 上次真正交给 ExoPlayer 的解析后地址：签名地址带过期时间，同一个 id 重试时
       URL 可能已经换新。只比 id 会把「换了源」误判成「同一集」，继续用过期源失败。 */
    private var lastUrl: String = ""
    /* 最近一次播放是否报过错：报错后即使 id/URL 都没变（比如同一秒内重试），
       也必须重建数据源。恢复播放前先看这个标记。 */
    private var hadError: Boolean = false

    val hasError: Boolean get() = hadError

    /* 服务端的签名地址按资源库区分，网页切库时要同步过来 */
    private var libId: String = ""

    fun setLibId(id: String) {
        if (libId == id) return
        libId = id
        refreshStateCache()
    }

    val isPlaying: Boolean
        get() = player?.let {
            it.isPlaying || (it.playWhenReady && it.playbackState == Player.STATE_BUFFERING)
        } == true

    /* 数据源已经准备好（直播没有固定时长，网页靠这个判断元数据就绪） */
    val isReady: Boolean
        get() = player?.playbackState == Player.STATE_READY

    val position: Long
        get() = player?.currentPosition?.coerceAtLeast(0L) ?: 0L

    val duration: Long
        get() = player?.duration?.takeIf { it > 0 && it != C.TIME_UNSET } ?: 0L

    private fun ensure(): ExoPlayer {
        player?.let { return it }
        val loadControl = DefaultLoadControl.Builder()
            /* 音频体积小：起播缓冲压到 1.5 秒，后台恢复要快；上限留足抗弱网 */
            .setBufferDurationsMs(15000, 60000, 1500, 3000)
            .build()
        val p = ExoPlayer.Builder(ctx)
            .setLoadControl(loadControl)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                    .build(),
                /* handleAudioFocus = true：自己申请 / 释放音频焦点，来电等打断交给系统 */
                true
            )
            .setHandleAudioBecomingNoisy(true)
            .build()
        /* 后台 / 锁屏继续联网读，别让系统把网络挂起 */
        p.setWakeMode(C.WAKE_MODE_NETWORK)
        p.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                Log.d(TAG, "isPlaying=" + playing)
                if (playing) {
                    markHealthy()
                    releaseTransitionWake()
                }
                persistNow()
                syncPersistTick()
                /* 重试等待中不把状态推成暂停：通知栏保持播放态，恢复后无缝接上 */
                if (!retryPending) onState?.invoke()
            }

            override fun onPlaybackStateChanged(state: Int) {
                when (state) {
                    Player.STATE_ENDED -> {
                        persistNow()
                        holdTransitionWake()
                        when (val plan = nav.planEnd()) {
                            is AudioNav.Plan.Play -> {
                                /* 等 ExoPlayer 这一轮回调跑完再换源，避免在监听器里重入 */
                                val endedId = trackId
                                val target = plan.target
                                handler.post {
                                    val pl = player
                                    if (pl == null || trackId != endedId || retryPending) return@post
                                    if (pl.playbackState == Player.STATE_ENDED && pl.playWhenReady) {
                                        applySwitch(target, "ended")
                                    } else if (pl.playbackState == Player.STATE_ENDED) {
                                        /* 播完时播放意图已变（例如刚被暂停）：仍把播完事件交给网页 */
                                        onEnded?.invoke()
                                    }
                                }
                            }
                            else -> onEnded?.invoke()
                        }
                    }
                    Player.STATE_READY -> {
                        markHealthy()
                        persistNow()
                        onState?.invoke()
                    }
                    else -> {
                        if (!retryPending) onState?.invoke()
                    }
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.w(TAG, "error " + error.errorCodeName + " " + (error.message ?: ""))
                /* 置脏：即使重试后 id/URL 相同也要重建数据源；也供 PlaybackService
                   在重试用尽后把播放指令交回网页重新取源 */
                hadError = true
                persistNow()
                val status = httpStatusOf(error)
                val delay = retry.nextDelayMs(error.errorCode, trackRadio, status)
                if (delay != null) {
                    /* 瞬时网络错误：先不报错，退避后重建数据源（重读会话 cookie）再试。
                       重试成功前网页/通知栏不知道出过错，避免一次抖动就把后台播放停掉 */
                    scheduleRetry(delay)
                    return
                }
                cancelRetry()
                releaseTransitionWake()
                onError?.invoke(
                    if (retry.isNetworkError(error.errorCode)) Msg.NET_FAIL else "播放失败，请稍后重试"
                )
                onState?.invoke()
            }
        })
        player = p
        current = this
        return p
    }

    /* 目标地址 → 可播地址。网页给的可能是：
     *   · 完整 http(s) 地址（已下载直链 / 网盘直链）：原样用
     *   · 站内相对路径（/api/media/…?libId=…，FM.fs.src 已经签好）：只补 origin，
     *     不要再拼一次 /api/media/，否则会变成 /api/media//api/media/…
     *   · 纯文件相对路径（桌面本地库那种）：按 /api/media/ 转义后拼上 */
    private fun resolveUrl(raw: String): String {
        if (raw.startsWith("http://") || raw.startsWith("https://")) return raw
        /* Activity 可能被系统回收（只剩前台服务），服务端地址以 prefs 为准 */
        val base = MainActivity.baseOf(ctx).ifEmpty { MainActivity.current?.serverBase().orEmpty() }
        if (base.isEmpty()) return ""
        if (raw.startsWith("/")) return base.trimEnd('/') + raw
        /* 纯相对路径：先试已下载（本机 127.0.0.1 小服务，带 Range） */
        val local = runCatching {
            Dl.init(ctx)
            if (Dl.isDownloaded(raw)) Dl.localUrl(raw) else ""
        }.getOrDefault("")
        if (local.isNotEmpty()) return local
        val enc = raw.split("/").joinToString("/") { Uri.encode(it) }
        val q = if (libId.isEmpty()) "" else "?libId=" + Uri.encode(libId)
        return base.trimEnd('/') + "/api/media/" + enc + q
    }

    /**
     * 载入并（可选）起播。
     * 同一集重复调用只做 seek / play，不重建管线 —— 避免恢复时白拉一次源。
     */
    fun load(id: String, rel: String, startMs: Long, autoplay: Boolean, speed: Float, radio: Boolean = false) {
        /* 用户/网页发起了新的载入：之前挂着的退避重试作废，重试计数也重新开始 */
        cancelRetry()
        retry.reset()
        holdTransitionWake()
        lastReq = LoadReq(id, rel, startMs, autoplay, speed, radio)
        val url = resolveUrl(rel)
        if (url.isEmpty()) {
            releaseTransitionWake()
            onError?.invoke("服务器地址为空")
            return
        }
        val p = ensure()
        /* 同一集 = id 与解析后地址都没变、已有媒体项、且上次没报错。
           三者缺一都要重建数据源：只比 id 会让过期签名地址的重试继续失败；
           hadError 保证报错后按同一地址重试也能重新 prepare。 */
        val same = id == trackId && url == lastUrl && p.mediaItemCount > 0 && !hadError &&
            p.playbackState != Player.STATE_ENDED
        val wasPlaying = isPlaying
        if (!same) {
            if (trackId.isNotEmpty()) persistNow()
            /* 新曲目在网页把起始位置 seek 过来之前不落盘：否则会先用 pos=0 的时间戳
               把这一集之前的进度盖掉。persistReady 同时挡住 prepare/pause 期间的
               同步监听器回调落盘（见 persistNow） */
            persistReady = false
            lastPersistAt = 0L
        }
        trackId = id
        trackRel = rel
        trackRadio = radio
        p.setPlaybackSpeed(if (speed > 0f) speed else 1f)
        if (!same) {
            /* 每次换源重建数据源：会话 Cookie 可能已经换过（服务端滑动续期），
               复用旧的 Factory 会带着过期 Cookie 去请求，401/403 就静默失败了 */
            val cookie = runCatching { CookieManager.getInstance().getCookie(url) }
                .getOrNull().orEmpty()
            val ds = OkHttpDataSource.Factory(client).setDefaultRequestProperties(
                if (cookie.isEmpty()) emptyMap() else mapOf("Cookie" to cookie)
            )
            p.setMediaSource(DefaultMediaSourceFactory(ds).createMediaSource(MediaItem.fromUri(url)))
            p.prepare()
            /* 记录本次真正使用的地址，并清掉错误态：重建后即视为「已恢复」 */
            lastUrl = url
            hadError = false
            if (startMs > 0) {
                p.seekTo(startMs)
                persistReady = true
            }
        } else if (startMs > 0) {
            p.seekTo(startMs)
            persistReady = true
        }
        /* 同一集已经在放、且这次只是重挂/接管（autoplay=false）：
           别 pause 活着的播放，否则页面重载接管原生播放会先停顿一下再起播 */
        if (autoplay) {
            p.playWhenReady = true
            p.play()
            persistReady = true
        } else if (!(same && wasPlaying)) {
            p.playWhenReady = false
            p.pause()
        }
        /* 同曲目重挂、显式给了 startMs 或直接起播时立刻落盘；
           新曲目等网页 seek/play 过来再写，避免 0 进度带新时间戳 */
        if (persistReady && (same || startMs > 0 || autoplay)) persistNow()
        syncPersistTick()
        refreshStateCache()
        onState?.invoke()
    }

    fun play() {
        persistReady = true
        /* 等待退避重试期间按了播放：别等定时器，立刻尝试重建数据源 */
        if (retryPending) {
            retryTask?.let { handler.removeCallbacks(it) }
            retryTask = null
            retryPending = false
            attemptRetry(true)
            return
        }
        val p = player
        /* 已报错停在 IDLE 的实例直接 play() 不会重新取源：按上次请求重建数据源（重读
           cookie / 重新 resolveUrl）再起播。PlaybackService 在 hasError 时把指令交回
           网页，网页最终也会走到这里，两条路都能恢复 */
        if (hadError && p != null && p.playbackState == Player.STATE_IDLE && lastReq != null) {
            retry.reset()
            attemptRetry(true)
            return
        }
        /* 播完停在 ENDED 时直接 play() 不会从头重播：先回开头 */
        if (p != null && p.playbackState == Player.STATE_ENDED) p.seekTo(0L)
        p?.play()
        persistNow()
        syncPersistTick()
        refreshStateCache()
        onState?.invoke()
    }

    fun pause() {
        /* 暂停是用户的明确意图：挂着的自动重试必须取消，否则几秒后又自己响起来 */
        cancelRetry()
        releaseTransitionWake()
        player?.pause()
        persistNow()
        syncPersistTick()
        refreshStateCache()
        onState?.invoke()
    }

    fun seekTo(ms: Long) {
        persistReady = true
        player?.seekTo(ms.coerceAtLeast(0L))
        persistNow()
        refreshStateCache()
        onState?.invoke()
    }

    fun setRate(r: Float) {
        val sp = if (r > 0f) r else 1f
        lastReq = lastReq?.copy(speed = sp)
        player?.setPlaybackSpeed(sp)
    }

    /* ── 原生直接切歌（蓝牙 / 通知栏上一首下一首、播完自动续下一首）──
       只在网页已经推好可播源（AudioNav）时接手；缺提示时返回 false，由调用方
       回退到发给网页队列（旧行为）。歌曲、通知栏、提示一起切换，再通知网页对齐下标。 */
    fun navigateNext(): Boolean {
        val plan = nav.planNext()
        if (plan !is AudioNav.Plan.Play) return false
        applySwitch(plan.target, "next")
        return true
    }

    fun navigatePrev(): Boolean {
        val restart = !trackRadio && trackId.isNotEmpty() && position > 5000L
        when (val plan = nav.planPrev(restart)) {
            is AudioNav.Plan.Restart -> {
                seekTo(0L)
                return true
            }
            is AudioNav.Plan.Play -> {
                applySwitch(plan.target, "prev")
                return true
            }
            else -> return false
        }
    }

    private fun applySwitch(target: AudioNav.Target, cause: String) {
        if (target.isEmpty()) return
        val svc = PlaybackService.current
        val old = svc?.descriptorOfCurrent(this)
        if (target.libId.isNotEmpty()) setLibId(target.libId)
        val sp = if (nav.speed > 0f) nav.speed else (lastReq?.speed ?: 1f)
        /* 换到新曲目后只保留「上一首 = 原曲目」，后一首 / 播完续播等网页收到通知后补推 */
        nav = AudioNav(speed = sp, prev = old, next = null, autoNext = null)
        svc?.updateTrack(target.title, target.sub, target.cover)
        /* 先通知网页对齐下标（页面在时能立刻更新队列并预取再下一首），再让 ExoPlayer 切源 */
        onSwitched?.invoke(cause, target)
        holdTransitionWake()
        val same = target.id == trackId && resolveUrl(target.rel) == lastUrl && !hadError
        if (same) {
            /* 同一条重播（单曲列表循环 / 首条上一首回绕）：回开头继续播 */
            setRate(sp)
            seekTo(0L)
            play()
        } else {
            load(target.id, target.rel, 0L, true, sp, false)
        }
        svc?.updateNav(true, cause == "prev")
    }

    private fun holdTransitionWake() {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val w = transitionWake ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xinghaifm:transition").also {
            runCatching { it.setReferenceCounted(false) }
            transitionWake = it
        }
        runCatching {
            if (w.isHeld) w.release()
            w.acquire(TRANSITION_WAKE_MS)
        }
    }

    private fun releaseTransitionWake() {
        runCatching { if (transitionWake?.isHeld == true) transitionWake?.release() }
        transitionWake = null
    }

    /* ── 瞬时错误重试 ── */
    private fun markHealthy() {
        hadError = false
        retry.reset()
        retryTask?.let { handler.removeCallbacks(it) }
        retryTask = null
        retryPending = false
        releaseRetryWake()
    }

    private fun cancelRetry() {
        retryTask?.let { handler.removeCallbacks(it) }
        retryTask = null
        retryPending = false
        releaseRetryWake()
    }

    private fun holdRetryWake() {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val w = retryWake ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xinghaifm:retry").also {
            runCatching { it.setReferenceCounted(false) }
            retryWake = it
        }
        runCatching {
            if (w.isHeld) w.release()
            w.acquire(RETRY_WAKE_MS)
        }
    }

    private fun releaseRetryWake() {
        runCatching { if (retryWake?.isHeld == true) retryWake?.release() }
        retryWake = null
    }

    private fun scheduleRetry(delayMs: Long) {
        retryTask?.let { handler.removeCallbacks(it) }
        retryPending = true
        holdRetryWake()
        val task = Runnable {
            retryTask = null
            retryPending = false
            attemptRetry()
        }
        retryTask = task
        handler.postDelayed(task, delayMs)
    }

    /* 重试时重建数据源：重新 resolveUrl + 重读 CookieManager（会话滑动续期后的新 cookie）。
       保持原播放位置与播放意图，成功进入 READY 才清掉 hadError。 */
    private fun attemptRetry(forcePlay: Boolean? = null) {
        val req = lastReq ?: return failRetry(Msg.NET_FAIL)
        val p = player ?: return failRetry(Msg.NET_FAIL)
        val url = resolveUrl(req.rel)
        if (url.isEmpty()) return failRetry(Msg.NET_FAIL)
        val pos = p.currentPosition.coerceAtLeast(0L).let { if (it > 0) it else req.startMs }
        val wantPlay = forcePlay ?: (p.playWhenReady || req.autoplay ||
            p.playbackState == Player.STATE_BUFFERING)
        runCatching {
            val cookie = runCatching { CookieManager.getInstance().getCookie(url) }
                .getOrNull().orEmpty()
            val ds = OkHttpDataSource.Factory(client).setDefaultRequestProperties(
                if (cookie.isEmpty()) emptyMap() else mapOf("Cookie" to cookie)
            )
            p.setPlaybackSpeed(if (req.speed > 0f) req.speed else 1f)
            p.setMediaSource(DefaultMediaSourceFactory(ds).createMediaSource(MediaItem.fromUri(url)))
            lastUrl = url
            p.playWhenReady = wantPlay
            p.prepare()
            if (pos > 0) {
                p.seekTo(pos)
                persistReady = true
            }
            if (wantPlay) p.play() else p.pause()
            refreshStateCache()
        }.onFailure { e ->
            Log.w(TAG, "retry start failed: " + (e.message ?: ""))
            /* 极少见的同步准备异常：按一次瞬时失败继续排下一次，次数耗尽再报错 */
            val delay = retry.nextDelayMs(PlaybackException.ERROR_CODE_IO_UNSPECIFIED, trackRadio)
            if (delay != null) scheduleRetry(delay) else failRetry(Msg.NET_FAIL)
        }
    }

    private fun failRetry(msg: String) {
        cancelRetry()
        releaseTransitionWake()
        onError?.invoke(msg)
        onState?.invoke()
    }

    private fun httpStatusOf(t: Throwable?): Int {
        var c = t
        var guard = 0
        while (c != null && guard++ < 8) {
            if (c is androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
                return c.responseCode
            }
            c = c.cause
        }
        return 0
    }

    fun stop() {
        cancelRetry()
        retry.reset()
        lastReq = null
        nav = AudioNav.EMPTY
        releaseTransitionWake()
        persistNow()
        /* player.stop() 会触发 onIsPlayingChanged(false)，那条回调若再落盘会把刚保存的
           位置冲成 0：先屏蔽掉，等 trackId 清干净再放开 */
        suppressPersist = true
        try {
            player?.stop()
        } finally {
            suppressPersist = false
        }
        trackId = ""
        trackRel = ""
        trackRadio = false
        lastUrl = ""
        hadError = false
        persistReady = false
        handler.removeCallbacks(persistTick)
        refreshStateCache()
        onState?.invoke()
    }

    /* 真正回收用：目前主流程不调它（退出后通知栏还要能接着播，见 MainActivity.onDestroy），
       保留给「彻底退出 / 进程内重建播放器」这条未来路径。
       进程被系统回收时 ExoPlayer 由系统释放。 */
    fun release() {
        cancelRetry()
        retry.reset()
        lastReq = null
        nav = AudioNav.EMPTY
        releaseTransitionWake()
        persistNow()
        /* 先停再 release：stop 让通知栏/MediaSession 状态落定，
           release 只是回收解码器，光靠它偶尔会让通知栏停在「正在播放」 */
        suppressPersist = true
        try {
            runCatching { player?.stop() }
            runCatching { player?.release() }
        } finally {
            suppressPersist = false
        }
        handler.removeCallbacks(persistTick)
        player = null
        trackId = ""
        trackRel = ""
        trackRadio = false
        lastUrl = ""
        hadError = false
        persistReady = false
        if (current === this) current = null
        refreshStateCache()
    }
}
