package com.xinghai.fm

import android.content.Context
import android.net.Uri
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

        /* 主线程访问；MainActivity 创建后立刻登记，供 audioState() / 媒体按钮判断 */
        @Volatile
        var current: AudioPlayer? = null
    }

    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    private var player: ExoPlayer? = null

    /* 网页侧回调：状态变了 / 播完了 / 出错，都从这里报回去 */
    var onState: (() -> Unit)? = null
    var onEnded: (() -> Unit)? = null
    var onError: ((String) -> Unit)? = null

    var trackId: String = ""
        private set
    var trackRel: String = ""
        private set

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
        libId = id
    }

    val isPlaying: Boolean
        get() = player?.let {
            it.isPlaying || (it.playWhenReady && it.playbackState == Player.STATE_BUFFERING)
        } == true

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
                onState?.invoke()
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) onEnded?.invoke() else onState?.invoke()
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.w(TAG, "error " + error.errorCodeName + " " + (error.message ?: ""))
                /* 置脏：下次 load() 即使 id/URL 相同也要重建数据源（过期签名地址、
                   网络恢复后重试都靠这个标记触发重新 prepare） */
                hadError = true
                val net = error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                    error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ||
                    error.errorCode == PlaybackException.ERROR_CODE_IO_UNSPECIFIED
                onError?.invoke(if (net) Msg.NET_FAIL else "播放失败，请稍后重试")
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
        val base = MainActivity.current?.serverBase().orEmpty()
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
    fun load(id: String, rel: String, startMs: Long, autoplay: Boolean, speed: Float) {
        val url = resolveUrl(rel)
        if (url.isEmpty()) {
            onError?.invoke("服务器地址为空")
            return
        }
        val p = ensure()
        /* 同一集 = id 与解析后地址都没变、已有媒体项、且上次没报错。
           三者缺一都要重建数据源：只比 id 会让过期签名地址的重试继续失败；
           hadError 保证报错后按同一地址重试也能重新 prepare。 */
        val same = id == trackId && url == lastUrl && p.mediaItemCount > 0 && !hadError
        trackId = id
        trackRel = rel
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
            if (startMs > 0) p.seekTo(startMs)
        } else if (startMs > 0) {
            p.seekTo(startMs)
        }
        p.playWhenReady = autoplay
        if (autoplay) p.play() else p.pause()
        onState?.invoke()
    }

    fun play() {
        player?.play()
        onState?.invoke()
    }

    fun pause() {
        player?.pause()
        onState?.invoke()
    }

    fun seekTo(ms: Long) {
        player?.seekTo(ms.coerceAtLeast(0L))
        onState?.invoke()
    }

    fun setRate(r: Float) {
        player?.setPlaybackSpeed(if (r > 0f) r else 1f)
    }

    fun stop() {
        player?.stop()
        trackId = ""
        trackRel = ""
        lastUrl = ""
        hadError = false
        onState?.invoke()
    }

    /* 真正回收用：目前主流程不调它（退出后通知栏还要能接着播，见 MainActivity.onDestroy），
       保留给「彻底退出 / 进程内重建播放器」这条未来路径。
       进程被系统回收时 ExoPlayer 由系统释放。 */
    fun release() {
        /* 先停再 release：stop 让通知栏/MediaSession 状态落定，
           release 只是回收解码器，光靠它偶尔会让通知栏停在「正在播放」 */
        runCatching { player?.stop() }
        runCatching { player?.release() }
        player = null
        trackId = ""
        trackRel = ""
        lastUrl = ""
        hadError = false
        if (current === this) current = null
    }
}
