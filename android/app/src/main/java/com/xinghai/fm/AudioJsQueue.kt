package com.xinghai.fm

/**
 * 进程级待发的原生音频事件队列。
 *
 * 为什么需要它：AudioPlayer 是进程单例，Activity 可能被系统回收 / 重建。
 * 如果直接把回调绑在某个 Activity 实例上，界面不在场时「播完了 → 下一首」
 * 的 JS 通知会静默丢失，音乐停在当前曲结尾；有连点 / 多条事件时也要保证
 * 先进先出，且不能无限堆积。这里只放字符串，纯 Kotlin 可单测。
 */
class AudioJsQueue(private val max: Int = 32) {
    private val items = ArrayDeque<String>()

    @Synchronized
    fun add(code: String) {
        if (items.size >= max) items.removeFirst()
        items.addLast(code)
    }

    @Synchronized
    fun drain(): List<String> {
        if (items.isEmpty()) return emptyList()
        val out = items.toList()
        items.clear()
        return out
    }

    @Synchronized
    fun clear() {
        items.clear()
    }

    @Synchronized
    fun size(): Int = items.size
}
