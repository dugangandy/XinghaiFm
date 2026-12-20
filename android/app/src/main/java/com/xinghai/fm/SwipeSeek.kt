/* ── SwipeSeek · 按住左右滑拖动进度的纯逻辑 ────────────────
 * 单独抽出来是为了把「触发阈值 / 方向锁定 / 灵敏度 / 目标钳制」写死并可单测，
 * 不依赖 Android，VideoPlayerActivity 只负责把触摸位移喂进来。
 *
 * 阈值：横向位移 ≥ max(系统 touchSlop, 12dp) 且 |dx| > 1.25 × |dy| 才进入进度手势。
 * 灵敏度：超过阈值的部分每 1dp 对应 1 秒；阈值内的位移只用于判定、不产生跳变。
 * 范围：目标位置始终钳在 [0, durationMs]。
 */
package com.xinghai.fm

import kotlin.math.abs
import kotlin.math.max

object SwipeSeek {
    /** 进入横滑手势的最小横向位移（dp）；实际阈值取它与系统 touchSlop 的较大值 */
    const val TRIGGER_DP = 12f
    /** 横向位移必须大于纵向位移的该倍数，避免斜滑误触或抢走上下滑的音量/亮度 */
    const val DIRECTION_RATIO = 1.25f
    /** 灵敏度：超过触发阈值后，每 1dp 横向位移对应 1 秒视频 */
    const val MS_PER_DP = 1000f

    enum class Axis { NONE, HORIZONTAL, VERTICAL }

    /** 横向手势的触发像素阈值：至少 12dp，且不小于系统 touchSlop */
    fun triggerPx(density: Float, touchSlopPx: Float): Float =
        max(TRIGGER_DP * density, touchSlopPx)

    /**
     * 根据从按下点起的位移判断锁定到哪个方向。
     * 两个方向都不满足（没动够 / 斜得太平均）时返回 NONE，继续等后续 MOVE。
     */
    fun decideAxis(dxPx: Float, dyPx: Float, density: Float, touchSlopPx: Float): Axis {
        val ax = abs(dxPx)
        val ay = abs(dyPx)
        val hTrigger = triggerPx(density, touchSlopPx)
        val vTrigger = max(touchSlopPx, 1f)
        return when {
            ax >= hTrigger && ax > ay * DIRECTION_RATIO -> Axis.HORIZONTAL
            ay >= vTrigger && ay > ax * DIRECTION_RATIO -> Axis.VERTICAL
            else -> Axis.NONE
        }
    }

    /**
     * 计算松手目标位置（毫秒）。
     * 阈值内的位移不计入进度，超过阈值后按 MS_PER_DP 线性映射，结果钳在 [0, durationMs]。
     */
    fun targetPosition(
        startMs: Long,
        durationMs: Long,
        dxPx: Float,
        density: Float,
        triggerPx: Float
    ): Long {
        if (durationMs <= 0L) return 0L
        val safeDensity = density.coerceAtLeast(0.01f)
        val start = startMs.coerceIn(0L, durationMs)
        val overPx = abs(dxPx) - triggerPx
        if (overPx <= 0f) return start
        val deltaMs = (overPx / safeDensity * MS_PER_DP).toLong()
        val signed = if (dxPx >= 0f) deltaMs else -deltaMs
        return (start + signed).coerceIn(0L, durationMs)
    }
}
