/* ── PlaybackService · 后台播放与锁屏控制 ──────────────
 * 音频仍在 WebView 里放，这里只做三件事：
 *   1) 前台服务让进程在后台活下去
 *   2) MediaSession 把播放状态交给系统（锁屏 / 耳机键 / 蓝牙）
 *   3) 收到控制指令就 evaluateJavascript 交给网页里的播放器
 */
package com.xinghai.fm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas

class PlaybackService : Service() {

    companion object {
        private const val CHANNEL = "fm-playback"
        private const val NOTI_ID = 4101
        private const val EXTRA_CMD = "cmd"
        /* 封面边长上限。位图要进 Bundle 再过 binder（1MB 事务上限），ARGB_8888 每像素 4 字节。
           TARGET_ART 通知本体那份（独立事务）；ART_META 元数据那份（两个键各存一份）。
           见 ArtBudgetTest：这两个数不能随便调大 */
        const val TARGET_ART = 256   // 通知本体那份封面边长上限（256px ≈ 262KB）
        const val ART_META = 192     // 元数据里那份封面边长上限（192px ≈ 147KB）
        private const val WAKE_MS = 3 * 60 * 1000L   // 单次唤醒最长 3 分钟（持续播放由 wakeRenew 续期）
        private const val WAKE_RENEW_MS = WAKE_MS / 2  // 播放中每隔一半租期续一次，别让锁过期

        /* 封面没拿到时的重试间隔（毫秒）与次数。
           一次瞬时失败不该把通知栏的封面永久锁死成应用图标 */
        private val ART_RETRY_DELAYS = longArrayOf(1_500L, 5_000L, 15_000L, 30_000L)
        private const val ART_RETRY_MAX = 4

        /* 元数据发失败后的重试冷却（毫秒）：refresh 每秒被进度更新叫一次，
           不冷却的话一次失败就是每秒一次 binder 事务 */
        private const val META_RETRY_GAP = 10_000L

        @Volatile
        var current: PlaybackService? = null
            private set

        fun start(ctx: Context) {
            val i = Intent(ctx, PlaybackService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, PlaybackService::class.java))
        }

        /* 界面已经拆掉时，通知栏按下的指令没处可发：先存这儿，
           等界面被拉起来、网页就绪（MainActivity.Bridge.ready）再补执行 */
        @Volatile
        private var pendingCmd: String? = null
        private var pendingAt = 0L

        private fun putPending(cmd: String) {
            pendingCmd = cmd
            pendingAt = SystemClock.elapsedRealtime()
        }

        /* 取一次就清空；超过 60 秒还没被消费（界面没起来）就作废，
           免得下次正常打开时莫名其妙自己开始播 */
        fun takePending(): String? {
            val c = pendingCmd ?: return null
            pendingCmd = null
            return if (SystemClock.elapsedRealtime() - pendingAt < 60000) c else null
        }

        /* 服务是异步建起来的：网页第一次 setTrack / setPlaying 时 current 还是 null，
           这些值直接丢的话，startForeground 那条通知只有空标题 + 应用图标，
           要等网页再推一次才补上（后台 WebView 被节流时可能很久）。
           先存到服务侧，onCreate 起前台通知前一次性应用，保证前台通知与后续更新一致。
           只在主线程读写（Bridge 的 runOnUiThread 与 onCreate 都在主线程） */
        private class PendingTrack(val title: String, val sub: String, val cover: String)

        @Volatile
        private var pendingTrack: PendingTrack? = null

        @Volatile
        private var pendingPlaying: Boolean? = null

        @Volatile
        private var pendingPrev: Boolean? = null

        @Volatile
        private var pendingNext: Boolean? = null

        fun rememberTrack(t: String, s: String, c: String) {
            /* 空标题 = 网页把曲目清掉了（stop）：别把空壳留成 pending */
            pendingTrack = if (t.isEmpty()) null else PendingTrack(t, s, c)
        }

        fun rememberPlaying(on: Boolean) {
            pendingPlaying = on
        }

        fun rememberNav(prev: Boolean, next: Boolean) {
            pendingPrev = prev
            pendingNext = next
        }

        /* 服务销毁时把没来得及消费的 pending 清掉：下次服务若只被 setPlaying 拉起，
           不能拿上一次会话残留的曲目 / 状态来发前台通知 */
        fun clearPendingState() {
            pendingTrack = null
            pendingPlaying = null
            pendingPrev = null
            pendingNext = null
        }

        /* 点通知 / 系统媒体控件之后回到哪儿（由 OpenActivity 转发，跑在前台不受后台启动限制）：
         *   视频播放页还在（含退到后台只听声音）→ 重排到前台，不碰 MainActivity
         *     （MainActivity 是 singleTask，拉它会把栈上的视频页清掉 = 播放器没了）
         *   视频页被系统回收了 → 按上次的会话（队列 + 位置 + 是否在播）直接把播放器拉回来，
         *     不绕网页走一圈，省掉先闪一下专辑列表
         *   没有会话（用户已经把视频关掉了）→ 老实回网页主页，别把关掉的视频又翻出来 */
        fun openUi(ctx: Context) {
            val vp = VideoPlayerActivity.current
            if (vp != null && !vp.isFinishing) {
                runCatching {
                    ctx.startActivity(
                        Intent(ctx, VideoPlayerActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                    )
                }
                return
            }
            val restore = VideoPlayerActivity.restoreIntent(ctx)
            if (restore != null && runCatching { ctx.startActivity(restore) }.isSuccess) return
            runCatching {
                ctx.startActivity(
                    Intent(ctx, MainActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                )
            }
        }
    }

    private var session: MediaSession? = null
    private var wake: PowerManager.WakeLock? = null
    /* 指令到达时的临时唤醒：只保留最新一条，避免每次命令都新开一把不释放的锁 */
    private var cmdWake: PowerManager.WakeLock? = null
    private var registered = false

    private var playing = false
    private var title = ""
    private var sub = ""
    private var coverUrl = ""
    /* 封面位图有两份用途，两个独立的 binder 事务（通知一份、元数据一份），不叠加：
       artBitmap   通知本体的 setLargeIcon（256px ≈ 262KB）
       metaBitmap 元数据里的封面（192px ≈ 147KB；两个键各存一份 ≈ 294KB）
       注意元数据那个事务里不能放大的位图：同一个键放两份 = 位图翻倍，
       再多放一个键就是三份，384px×3 会顶到 binder 的 1MB 事务上限
       （TransactionTooLargeException → setMetadata 抛异常 → 系统媒体控件拿不到封面）。 */
    private var artBitmap: Bitmap? = null
    private var metaBitmap: Bitmap? = null
    private var logoArt: Bitmap? = null
    private var metaKey = ""
    /* 元数据上次发送失败的时间（elapsedRealtime）：冷却期内不重试 */
    private var metaFailAt = 0L
    private val mainHandler = Handler(Looper.getMainLooper())
    private var hasPrev = false
    private var hasNext = false
    private var position = 0L
    private var duration = 0L
    /* 封面已重试几次（换封面时归零） */
    private var artRetry = 0
    /* 封面加载代次：每次换封面自增，迟到的下载 / 重试只认自己那一代。
       只比 URL 不够：A→B→A 时上一轮 A 的迟到结果会被误当成当前 A 的 */
    private var artGen = 0

    val isPlaying: Boolean get() = playing

    /* 通知栏上这条还有没有可接着播的内容。MainActivity.leave 据此决定返回键是
       退到后台还是真退出：界面一拆，通知栏的播放键就没有执行通道了（见 act） */
    val hasTrack: Boolean get() = title.isNotEmpty()

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && playing) {
                act("pause")
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        current = this
        createChannel()

        session = MediaSession(this, "xinghaifm").apply {
            setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = act("play")
                override fun onPause() = act("pause")
                override fun onStop() = act("pause")
                override fun onSkipToNext() = act("next")
                override fun onSkipToPrevious() = act("prev")
            })
            isActive = true
        }

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(noisy, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(noisy, filter)
        }
        registered = true

        /* 服务建好前网页已经推过的曲目 / 播放态先落地：前台通知一起手就是对的标题与状态，
           封面 URL 也在这时开始异步加载，加载完刷新成同一张图 */
        applyPendingState()
        startForegroundCompat()
        refresh()
        /* 服务是异步建起来的：网页第一次 setPlaying 时 current 还是 null，那条「正在播放」会丢掉，
           通知栏就会停在「播放」按钮、也不是常驻的。建好后让网页把当前状态重推一遍。 */
        MainActivity.current?.js("window.FM && FM.android && FM.android.syncMedia && FM.android.syncMedia(true)")
        /* 视频接管期间网页的推送被挡掉了（MainActivity.Bridge.videoOwnsNotice），
           服务重建后得由播放页把标题/状态重推一次，否则通知栏停在空标题 */
        VideoPlayerActivity.current?.publish()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra(EXTRA_CMD)?.let { act(it) }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        current = null
        clearPendingState()
        /* 服务被收掉前把原生进度落盘，别让后台播放的进度随服务一起丢 */
        runCatching { AudioPlayer.current?.persistNow() }
        if (registered) runCatching { unregisterReceiver(noisy) }
        releaseCmdWake()
        releaseWake()
        /* 取消还挂着的封面重试：它会让已销毁的 Service 被 Handler 一直吊着，
           而且重试打完只会去 refresh 一个已经关掉的 session（纯浪费一次网络请求） */
        mainHandler.removeCallbacksAndMessages(null)
        session?.isActive = false
        session?.release()
        session = null
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    /* ── 网页回传的状态 ── */
    fun updatePlaying(on: Boolean) {
        if (playing == on) {
            /* 播放中每次状态回推都确认一下长锁还在（被系统清掉 / 服务重建时补回） */
            if (on) ensureWake()
            refresh()
            return
        }
        playing = on
        if (on) acquireWake() else releaseWake()
        refresh()
    }

    /* 服务建好前网页推过来的状态（见 companion 的 pending*）：先落地再起前台通知，
       前台通知与后续的通知更新用同一份标题 / 封面（封面位图异步加载完成后刷新） */
    private fun applyPendingState() {
        pendingPlaying?.let { on ->
            pendingPlaying = null
            playing = on
            if (on) acquireWake() else releaseWake()
        }
        pendingPrev?.let { hasPrev = it; pendingPrev = null }
        pendingNext?.let { hasNext = it; pendingNext = null }
        pendingTrack?.let { pt ->
            pendingTrack = null
            applyTrack(pt.title, pt.sub, pt.cover)
        }
    }

    /* 写入曲目信息并加载封面。封面换了立刻清掉上一张的位图：
       新图下载 / 解码完成前先显示默认占位图（应用图标），
       不能切到新一集还挂着上一集的封面（下载失败时也不能一直错下去） */
    private fun applyTrack(t: String, s: String, cover: String) {
        title = t
        sub = s
        if (cover != coverUrl) {
            coverUrl = cover
            artRetry = 0      /* 换封面了：上一张的重试计数作废 */
            artGen++          /* 上一代还没回来的下载 / 重试全部作废 */
            artBitmap = null
            metaBitmap = null
            loadArtwork(cover, artGen)
        }
    }

    fun updateTrack(t: String, s: String, cover: String) {
        applyTrack(t, s, cover)
        refresh()
    }

    fun updateNav(prev: Boolean, next: Boolean) {
        hasPrev = prev
        hasNext = next
        refresh()
    }

    /* 当前正在播的曲目快照：原生切到下一首时把「上一首 = 原曲目」记进 AudioNav，
       这样连续按上一首也能退回来（页面不在场时也不丢）。 */
    fun descriptorOfCurrent(ap: AudioPlayer): AudioNav.Target? {
        if (ap.trackId.isEmpty() || ap.trackRel.isEmpty()) return null
        return AudioNav.Target(
            id = ap.trackId,
            rel = ap.trackRel,
            title = title,
            sub = sub,
            cover = coverUrl,
            libId = ap.currentLibId
        )
    }

    /* ── 网页回传的播放进度（毫秒）── */
    fun updateProgress(posMs: Long, durMs: Long) {
        position = posMs
        duration = durMs
        refresh(notify = false)
    }

    /* ── 把指令送回播放器 ── */
    private fun act(cmd: String) {
        /* 点通知本体 / 系统媒体控件：回到播放界面，和播放控制不是一回事 */
        if (cmd == "open") {
            openUi(this)
            return
        }
        /* 视频播放页在场（前台，或退到后台只听声音）：这条通知显示的就是这条视频，
           指令交给它执行，别再发给网页里已经暂停的音频播放器。
           划掉通知也要把视频一起停，不然就是「有声音、没入口」 */
        val vp = VideoPlayerActivity.current
        if (vp != null && !vp.isFinishing) {
            if (cmd == "dismiss") vp.dismissFromNotification() else vp.onMediaCommand(cmd)
            return
        }
        /* 用户把通知栏这条划掉了（暂停态才可划）：服务跟着收掉，别留个没有入口的前台服务。
           个别机型播放中也能划掉，那种先把声音停掉，否则又会变成「有声音没入口」 */
        if (cmd == "dismiss") {
            if (playing) {
                val host = MainActivity.current
                if (host != null) host.js("FM.android.mediaAction('pause')")
                else AudioPlayer.current?.pause()
            }
            stopSelf()
            return
        }
        /* 熄屏休眠（Dozing）下网络是断的：网页里的 <audio> 早已掉到 NO_SOURCE，
           点播放必须先有网络才能重新取源。指令一到就把 CPU 唤醒，别让这次恢复
           在断网状态里白跑（表现就是点了播放没声音、进度停在 0:00）。
           切集同样要唤醒：next/prev 仍要回网页排队列 / 取新源，没窗口就会卡住。 */
        if (cmd == "play" || cmd == "toggle" || cmd == "next" || cmd == "prev") wakeForCommand()
        val js = when (cmd) {
            "toggle" -> if (playing) "FM.android.mediaAction('pause')" else "FM.android.mediaAction('play')"
            "play", "pause", "next", "prev" -> "FM.android.mediaAction('$cmd')"
            else -> return
        }
        /* 音频已经交给原生 ExoPlayer：媒体按钮直接驱动它，不再绕回网页。
           绕回去的话，后台时网页的 play() 会被 WebView 节流卡死（症状就是
           「点了没声音、进度 0:00」）。next/prev 仍由网页队列决定，交给
           sendToWeb；没有界面时先存起来，别再静默丢掉。 */
        val ap = AudioPlayer.current
        if (ap != null && ap.trackId.isNotEmpty()) {
            /* 例外：原生源报过错（签名地址过期 / 休眠断网后重试）。此时 ap.play()
               只是唤醒失败的实例、不会重新取源，仍会没声音。交给网页播放器走一遍
               「重新签名取源 → load」，唤醒锁已在上面 wakeForCommand() 拿过，
               给 JS 一个执行窗口（网页仅在此错误恢复场景才被唤起）。 */
            val needsRecover = ap.hasError && (cmd == "play" || cmd == "toggle") && !ap.isPlaying
            if (needsRecover) {
                sendToWeb(cmd, js)
                return
            }
            when (cmd) {
                "toggle" -> if (ap.isPlaying) ap.pause() else ap.play()
                "play" -> ap.play()
                "pause" -> ap.pause()
                /* 网页已经预推了相邻曲目（含已解析好的在线直链）：原生直接切，
                   熄屏 / WebView 被节流时也能马上换歌；没提示才回退发给网页队列。
                   临时唤醒锁已在上面 wakeForCommand 拿过，切源准备期间 CPU 不会睡。 */
                "next" -> if (!ap.navigateNext()) sendToWeb(cmd, js)
                "prev" -> if (!ap.navigatePrev()) sendToWeb(cmd, js)
            }
            return
        }
        sendToWeb(cmd, js)
    }

    /* 把指令交给网页；界面不在（Activity 已被回收 / 只剩服务）时先存起来，
       尝试把界面拉起来，等 Bridge.ready 之后补发。pause 没有补发的意义，不存。 */
    private fun sendToWeb(cmd: String, js: String) {
        val host = MainActivity.current
        if (host != null) {
            host.js(js)
            return
        }
        if (cmd == "play" || cmd == "toggle" || cmd == "next" || cmd == "prev") {
            putPending(cmd)
            runCatching {
                startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        }
    }

    /* 从最近任务里划掉 = 真退出：连声音一起停，再收掉通知栏，别留后台还在出声。 */
    override fun onTaskRemoved(rootIntent: Intent?) {
        pendingCmd = null
        runCatching { AudioPlayer.current?.persistNow() }
        runCatching { AudioPlayer.current?.pause() }
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    /* ── 锁屏/通知封面：有封面用专辑图、无封面用 App logo ──
     * 网页传进来的是封面 URL（服务器模式下多半是站内相对路径 + 会话 cookie）。
     * 原生下载拿不到 WebView 的同源身份，所以这里要自己补绝对地址、带上 WebView 的 cookie；
     * 拉取失败或没有封面就回退到应用图标。
     * 图片统一走 Covers 的磁盘缓存：和网页里的 <img> 共用一份，切集不再重复下载。 */
    private fun loadArtwork(url: String, gen: Int) {
        if (url.isEmpty()) { artBitmap = null; metaBitmap = null; artRetry = 0; return }
        val full = absoluteCoverUrl(url)
        if (full.isEmpty()) { artBitmap = null; metaBitmap = null; artRetry = 0; return }
        /* cookie 只能发给自己的服务器。
           CookieManager.getCookie(url) 本来就按地址的域/路径取（第三方地址取不到我们的会话 cookie），
           这里直接用完整地址问一次即可：站内封面拿得到会话 cookie，
           台标那类远端图（ytmedia.radio.cn）自然拿不到。 */
        val cookie = runCatching { CookieManager.getInstance().getCookie(full) }.getOrNull().orEmpty()
        val want = url
        Thread {
            val bmp = runCatching {
                val f = Covers.get(this, full, cookie, retry = true) ?: return@runCatching null
                val b = decodeArtwork(f.readBytes(), TARGET_ART)
                /* 缓存文件解不出图（写坏 / 截断）：删掉这份缓存，下次重试走重新下载 */
                if (b == null) Covers.drop(this, full)
                b
            }.getOrNull()
            /* 回到主线程应用；期间可能已切了别的封面（代次变了），只应用仍是最新那一代 */
            mainHandler.post {
                if (gen != artGen) return@post
                if (bmp == null) {
                    /* 没拿到图：先退到应用图标，再排一次重试。
                       一次瞬时失败（切网、服务端刚起、CDN 抖动）不该把封面永久锁死成图标 */
                    artBitmap = null
                    metaBitmap = null
                    scheduleArtworkRetry(want, gen)
                } else {
                    artBitmap = bmp
                    metaBitmap = scaleArt(bmp, ART_META)
                    artRetry = 0
                }
                refresh()
            }
        }.apply { isDaemon = true }.start()
    }

    /* 封面没拿到时的重试：间隔逐次拉长，最多试几次。
       换封面（代次变了）会重置计数，迟到的那次重试直接作废 */
    private fun scheduleArtworkRetry(url: String, gen: Int) {
        if (gen != artGen || artRetry >= ART_RETRY_MAX) return
        artRetry++
        val delay = ART_RETRY_DELAYS[artRetry - 1]
        mainHandler.postDelayed({
            if (gen != artGen) return@postDelayed
            loadArtwork(url, gen)
        }, delay)
    }

    /* 网页给的是站内路径（/api/cover/…）时补上当前连的服务端。
       地址从 prefs 读（MainActivity.baseOf），不依赖还活着的 Activity：
       App 退到后台、界面被系统回收时通知栏那条还在，
       那时若拿不到 base，站内相对路径的封面就永远补不出来（只剩应用图标）。 */
    private fun absoluteCoverUrl(url: String): String {
        if (url.startsWith("http://") || url.startsWith("https://")) return url
        val base = MainActivity.baseOf(this).ifEmpty { MainActivity.current?.serverBase().orEmpty() }
        if (base.isEmpty()) return ""
        return base + if (url.startsWith("/")) url else "/" + url
    }

    /* 从缓存文件的字节解码出封面位图（缩到 maxDim 以内，别顶到 binder 上限） */
    private fun decodeArtwork(bytes: ByteArray, maxDim: Int = TARGET_ART): Bitmap? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) > maxDim) sample *= 2
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return scaleArt(bmp, maxDim)
    }

    /* 缩到边长上限以内。
       位图要进 Bundle 再过 binder（1MB 事务上限），ARGB_8888 每像素 4 字节：
       256px 的方图 ≈ 262KB，一个事务里放一份就稳。
       （同一张图放两个键 = 翻倍 = 524KB，加上通知本体那份就会顶到上限。） */
    private fun scaleArt(bmp: Bitmap, maxDim: Int): Bitmap {
        val dim = maxOf(bmp.width, bmp.height)
        if (dim <= maxDim) return bmp
        val sc = maxDim.toFloat() / dim
        return Bitmap.createScaledBitmap(
            bmp,
            (bmp.width * sc).toInt().coerceAtLeast(1),
            (bmp.height * sc).toInt().coerceAtLeast(1),
            true
        )
    }

    private fun logoBitmap(): Bitmap? {
        logoArt?.let { return it }
        val d = getDrawable(R.drawable.icon) ?: return null
        /* 用小一号的那份：这张图是「没有封面时的兜底」，会同时进元数据的两个键
           （两份 ≈ 294KB）。做成 256px 就是两份 ≈ 512KB，离 binder 的 1MB 上限太近，
           别的字段再多一点就顶爆了。192px 显示效果没差别（通知里也就 48dp 大小）。 */
        val bmp = Bitmap.createBitmap(ART_META, ART_META, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val iw = if (d.intrinsicWidth > 0) d.intrinsicWidth else ART_META
        val ih = if (d.intrinsicHeight > 0) d.intrinsicHeight else ART_META
        val scale = minOf(ART_META.toFloat() / iw, ART_META.toFloat() / ih)
        val w = (iw * scale).toInt()
        val h = (ih * scale).toInt()
        val left = (ART_META - w) / 2
        val top = (ART_META - h) / 2
        d.setBounds(left, top, left + w, top + h)
        d.draw(canvas)
        logoArt = bmp
        return bmp
    }

    /* ── 通知 ── */
    private fun createChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val mgr = getSystemService(NotificationManager::class.java) ?: return
        if (mgr.getNotificationChannel(CHANNEL) != null) return
        val ch = NotificationChannel(CHANNEL, "播放控制", NotificationManager.IMPORTANCE_LOW).apply {
            description = "锁屏与通知栏的播放控制"
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(ch)
    }

    private fun startForegroundCompat() {
        val n = build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTI_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTI_ID, n)
        }
    }

    private fun refresh(notify: Boolean = true) {
        val s = session ?: return
        /* 元数据含大位图，只在曲目/封面变化时重发；播放进度刷新不动它，避免频繁走 binder */
        val metaArt = metaBitmap ?: logoBitmap()
        val key = title + "\u0000" + sub + "\u0000" + duration + "\u0000" + System.identityHashCode(metaArt)
        if (key != metaKey) {
            val md = MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title.ifEmpty { "星海 FM" })
                .putString(MediaMetadata.METADATA_KEY_ARTIST, sub)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "星海 FM")
                .putLong(MediaMetadata.METADATA_KEY_DURATION, if (duration > 0) duration else 0L)
            /* 两个键都放，但位图要小：
               ALBUM_ART 是系统媒体控件（通知栏那块播放器小组件）读的键，
               ART 是蓝牙 / Android Auto 那类消费方读的键，两个都要有。
               同一张图放两个键 = 位图在 bundle 里存了两份，
               所以这里用小一号的那份（192px ≈ 147KB，两份 ≈ 294KB，仍在 binder 上限内）。
               通知本体那份（setLargeIcon，256px）是另一笔独立的事务，不叠加。 */
            if (metaArt != null) {
                md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, metaArt)
                md.putBitmap(MediaMetadata.METADATA_KEY_ART, metaArt)
            }
            /* 位图过大时 setMetadata 会抛（bitmap is too large），不能让整个通知因此发不出去。
               发了成功才记 metaKey：失败了下次 refresh 还会重试，
               不然一次失败就永远停在「媒体控件没有封面」的状态。
               但 refresh 每秒都会被进度更新叫到，失败时不能每秒都重试：
               记一下上次失败的时间，冷却期内直接跳过。 */
            val now = SystemClock.elapsedRealtime()
            if (now - metaFailAt > META_RETRY_GAP) {
                val ok = runCatching { s.setMetadata(md.build()) }.isSuccess
                if (ok) {
                    metaKey = key
                    metaFailAt = 0
                } else {
                    metaFailAt = now
                }
            }
        }
        val state = if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        val speed = if (playing) 1f else 0f
        s.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
                        (if (hasNext) PlaybackState.ACTION_SKIP_TO_NEXT else 0L) or
                        (if (hasPrev) PlaybackState.ACTION_SKIP_TO_PREVIOUS else 0L)
                )
                .setState(state, position, speed, SystemClock.elapsedRealtime())
                .build()
        )
        if (notify) runCatching {
            getSystemService(NotificationManager::class.java)?.notify(NOTI_ID, build())
        }
    }

    private fun build(): Notification {
        val open = openPending()
        /* 系统媒体控件（Android 11+ 通知栏那块 / 锁屏）点的是 sessionActivity，
           通知本体点的是 contentIntent，两个都给同一个去处 */
        session?.setSessionActivity(open)
        val style = Notification.MediaStyle().setMediaSession(session?.sessionToken).setShowActionsInCompactView(0, 1, 2)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            /* 封面：MediaStyle 模板把它放到 album_art 上（通知栏那块播放器小组件）。
               没有封面时退回应用图标，别留空 */
            .setLargeIcon(artBitmap ?: logoBitmap())
            .setContentTitle(title.ifEmpty { "星海 FM" })
            .setContentText(sub.ifEmpty { "点击回到播放界面" })
            .setContentIntent(open)
            .setOngoing(playing)
            /* 暂停态可以被划掉：划掉就等于「不要这个播放器了」，服务一起收 */
            .setDeleteIntent(cmd("dismiss", 4))
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "上一集", cmd("prev", 1))
            .addAction(
                if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                if (playing) "暂停" else "播放",
                cmd("toggle", 2)
            )
            .addAction(android.R.drawable.ic_media_next, "下一集", cmd("next", 3))
            .setStyle(style)
            .build()
    }

    /* 点通知 / 点系统媒体控件 → 都交给 OpenActivity 这个跳板决定去处。
       用 getActivity 而不是 getService：从服务里 startActivity 会被 10+ 的后台启动限制拦住
       （点了没反应），Activity 跳板是用户点起来的，转发起界面不受限制。
       另外 sessionActivity 也得设：Android 11+ 通知栏那块媒体控件点的是它，
       只设 contentIntent 的话，点「正在播放的这一条」会落到别处（比如 App 的启动页）。
       用 requestCode 5，别和下面几个播放控制（1~4）撞 */
    private fun openPending(): PendingIntent = PendingIntent.getActivity(
        this, 5, Intent(this, OpenActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    private fun cmd(c: String, code: Int): PendingIntent = PendingIntent.getService(
        this, code,
        Intent(this, PlaybackService::class.java).putExtra(EXTRA_CMD, c),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    /* ── 唤醒锁 ──
     * 音频焦点交给 WebView（Chromium 自己会申请）：这里再申请一次 AUDIOFOCUS_GAIN，
     * 系统会把 LOSS 发给同一个 App 里的媒体播放器，表现就是「刚出声就被自动暂停」。 */
    /* 熄屏休眠（Dozing）下 WebView 的 JS 与网络都会被系统挂起：实测后台一次
     * fetch 要 150 秒以上才回来，恢复播放因此卡在「点了没反应、进度 0:00」。
     * 播放指令到达时先拿住 CPU，让网页有窗口重新取源并把播放跑起来；
     * 播放态由 updatePlaying 维持这把锁，暂停后再释放。 */
    /* 播放中定时续租：WAKE_MS 是一次租期上限，只在 updatePlaying(true) 那一下申请的话
       播满 3 分钟锁就自动过期了（切歌 / 缓冲期间又没有别的东西兜底）。 */
    private val wakeRenew = object : Runnable {
        override fun run() {
            if (!playing) return
            armWake()
            mainHandler.postDelayed(this, WAKE_RENEW_MS)
        }
    }

    private fun armWake() {
        val w = wake ?: return
        runCatching { if (w.isHeld) w.release() }
        runCatching { w.acquire(WAKE_MS) }
    }

    private fun acquireWake() {
        if (wake == null) {
            wake = getSystemService(PowerManager::class.java)
                ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xinghaifm:playback")
            runCatching { wake?.setReferenceCounted(false) }
        }
        /* 真正的播放锁拿稳了，指令临时的唤醒就没用了，别再让它多挂 3 分钟 */
        releaseCmdWake()
        armWake()
        mainHandler.removeCallbacks(wakeRenew)
        mainHandler.postDelayed(wakeRenew, WAKE_RENEW_MS)
    }

    private fun ensureWake() {
        if (!playing) return
        if (wake?.isHeld != true) {
            acquireWake()
            return
        }
    }

    /* 指令到达时的临时唤醒：网页恢复 / 切集要跑取源 + 解码，给足时间。
       只保留最新一把，旧的先放掉，避免连点命令堆出一串不释放的锁。 */
    private fun wakeForCommand() {
        val pm = getSystemService(PowerManager::class.java) ?: return
        releaseCmdWake()
        runCatching {
            val w = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xinghaifm:cmd")
            w.setReferenceCounted(false)
            w.acquire(WAKE_MS)
            cmdWake = w
        }
    }

    private fun releaseCmdWake() {
        runCatching { if (cmdWake?.isHeld == true) cmdWake?.release() }
        cmdWake = null
    }

    private fun releaseWake() {
        mainHandler.removeCallbacks(wakeRenew)
        runCatching { if (wake?.isHeld == true) wake?.release() }
        wake = null
    }
}
