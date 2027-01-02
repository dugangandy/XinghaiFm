package com.xinghai.fm

/**
 * 网页预推的相邻曲目提示。
 *
 * 熄屏 / 后台时 WebView 可能被节流、Activity 也可能被系统回收，下一首 / 上一首
 * 若每次都要绕回网页队列（取在线直链、重新走 load）就会卡住。网页在曲目 / 队列 /
 * 预取直链变化时把已解析好的前一首、后一首与播完后的目标推给原生，原生 ExoPlayer
 * 可以直接切歌并刷新通知栏，再通知网页把队列下标对齐。
 *
 * 纯 Kotlin 数据类，便于单测。
 */
data class AudioNav(
    /* 当前播放倍速：原生直接切歌时沿用 */
    val speed: Float = 1f,
    val prev: Target? = null,
    val next: Target? = null,
    /* 一首播完后原生要自动切到哪一首；null 表示交回网页处理（单曲循环、
       心动队尾续批、定时「本集播完」等需要网页逻辑的情况） */
    val autoNext: Target? = null
) {
    data class Target(
        val id: String,
        val rel: String,
        val title: String = "",
        val sub: String = "",
        val cover: String = "",
        val libId: String = ""
    ) {
        fun isEmpty(): Boolean = id.isEmpty() || rel.isEmpty()
    }

    sealed class Plan {
        data class Play(val target: Target) : Plan()
        object Restart : Plan()
        object Fallback : Plan()
    }

    fun planNext(): Plan = next?.takeIf { !it.isEmpty() }?.let { Plan.Play(it) } ?: Plan.Fallback

    /* 与网页 prev() 一致：播放超过 5 秒先回本条开头；之后才切上一首 */
    fun planPrev(restartWindow: Boolean): Plan {
        if (restartWindow) return Plan.Restart
        return prev?.takeIf { !it.isEmpty() }?.let { Plan.Play(it) } ?: Plan.Fallback
    }

    fun planEnd(): Plan = autoNext?.takeIf { !it.isEmpty() }?.let { Plan.Play(it) } ?: Plan.Fallback

    companion object {
        val EMPTY = AudioNav()
    }
}
