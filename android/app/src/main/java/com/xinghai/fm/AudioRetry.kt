package com.xinghai.fm

import androidx.media3.common.PlaybackException

/**
 * 原生播放器的瞬时错误重试策略（纯 Kotlin，方便 JVM 单测）。
 *
 * 为什么需要它：ExoPlayer 的 [PlaybackException] 一旦冒出来，之前是直接把
 * hadError 置脏并通知网页「播放失败」，一次几秒的网络抖动 / 服务端 5xx 就会让
 * 后台播放彻底停住。这里只对「等一会儿再取源就可能恢复」的错误做有限次退避重试，
 * 文件不存在、权限、格式不支持这类确定性错误不重试，避免把真正的失败拖慢。
 */
class AudioRetry(
    private val delaysMs: LongArray = DEFAULT_DELAYS,
    private val radioDelaysMs: LongArray = RADIO_DELAYS
) {
    private var attempts = 0

    /**
     * 这个错误值不值得自动重试。httpStatus 只在 BAD_HTTP_STATUS 时有用：
     * 4xx 里只重试 408（超时）/ 429（限流），其余 4xx（403 签名失效 / 404）交给网页刷新取源。
     */
    fun isTransient(errorCode: Int, httpStatus: Int = 0): Boolean = when (errorCode) {
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
        PlaybackException.ERROR_CODE_TIMEOUT,
        PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW -> true
        PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ->
            httpStatus == 0 || httpStatus == 408 || httpStatus == 429 || httpStatus >= 500
        else -> false
    }

    /** 是否属于网络类错误：决定给用户看的错误文案 */
    fun isNetworkError(errorCode: Int): Boolean = when (errorCode) {
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
        PlaybackException.ERROR_CODE_TIMEOUT,
        PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> true
        else -> false
    }

    /**
     * 若要重试，返回下一次延迟（毫秒）并累计次数；返回 null 表示不重试或次数耗尽
     * （同时清零计数，下次用户重新点播放 / 重新 load 从头获得完整重试机会）。
     */
    fun nextDelayMs(errorCode: Int, radio: Boolean = false, httpStatus: Int = 0): Long? {
        if (!isTransient(errorCode, httpStatus)) {
            reset()
            return null
        }
        val delays = if (radio) radioDelaysMs else delaysMs
        if (attempts >= delays.size) {
            reset()
            return null
        }
        return delays[attempts++]
    }

    fun reset() {
        attempts = 0
    }

    val attemptsMade: Int get() = attempts
    val maxAttempts: Int get() = delaysMs.size
    val maxRadioAttempts: Int get() = radioDelaysMs.size

    companion object {
        val DEFAULT_DELAYS = longArrayOf(1_000L, 2_000L, 4_000L, 8_000L)
        /* 电台直播的地址带时效 key，重试太久不如尽快交给网页换新线路重连 */
        val RADIO_DELAYS = longArrayOf(1_000L, 2_000L)
    }
}
