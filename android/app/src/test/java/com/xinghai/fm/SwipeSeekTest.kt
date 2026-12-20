/* ── SwipeSeekTest · 横滑进度的阈值 / 灵敏度 / 边界 ────────
 * 跑法：cd android && ./gradlew :app:testDebugUnitTest
 */
package com.xinghai.fm

import org.junit.Assert.assertEquals
import org.junit.Test

class SwipeSeekTest {

    @Test
    fun `横向位移未到阈值不触发进度手势`() {
        /* 3x 屏：12dp = 36px；35px 仍不动 */
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(35f, 0f, 3f, 24f))
        assertEquals(SwipeSeek.Axis.HORIZONTAL, SwipeSeek.decideAxis(36f, 0f, 3f, 24f))
    }

    @Test
    fun `触发阈值不会小于系统 touchSlop`() {
        assertEquals(36f, SwipeSeek.triggerPx(3f, 24f), 0.001f)
        /* 系统 slop 比 12dp 还大时，以系统为准 */
        assertEquals(120f, SwipeSeek.triggerPx(3f, 120f), 0.001f)
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(100f, 0f, 3f, 120f))
        assertEquals(SwipeSeek.Axis.HORIZONTAL, SwipeSeek.decideAxis(120f, 0f, 3f, 120f))
    }

    @Test
    fun `斜滑不够横向主导时不抢手势`() {
        /* 3x 屏：dx=36px 刚好到阈值，但 dy=30px 占比过大，不锁方向 */
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(36f, 30f, 3f, 24f))
        /* 横向继续拉开到 1.25 倍以上才锁定 */
        assertEquals(SwipeSeek.Axis.HORIZONTAL, SwipeSeek.decideAxis(40f, 30f, 3f, 24f))
    }

    @Test
    fun `纵向滑动仍走音量亮度`() {
        assertEquals(SwipeSeek.Axis.VERTICAL, SwipeSeek.decideAxis(5f, 24f, 3f, 24f))
        /* 纵横向接近时先不锁，避免误触 */
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(20f, 24f, 3f, 24f))
    }

    @Test
    fun `超过阈值的位移按每 dp 一秒换算`() {
        /* 3x 屏阈值 36px；再滑 30px = 10dp = +10s，阈值段本身不跳变 */
        val target = SwipeSeek.targetPosition(60_000L, 600_000L, 66f, 3f, 36f)
        assertEquals(70_000L, target)
        assertEquals(60_000L, SwipeSeek.targetPosition(60_000L, 600_000L, 36f, 3f, 36f))
        assertEquals(60_000L, SwipeSeek.targetPosition(60_000L, 600_000L, 20f, 3f, 36f))
    }

    @Test
    fun `向左滑是快退`() {
        val target = SwipeSeek.targetPosition(100_000L, 600_000L, -66f, 3f, 36f)
        assertEquals(90_000L, target)
    }

    @Test
    fun `目标位置钳制在视频范围内`() {
        assertEquals(0L, SwipeSeek.targetPosition(5_000L, 600_000L, -300f, 3f, 36f))
        assertEquals(600_000L, SwipeSeek.targetPosition(590_000L, 600_000L, 300f, 3f, 36f))
    }

    @Test
    fun `时长未知时不产生目标位置`() {
        assertEquals(0L, SwipeSeek.targetPosition(10_000L, 0L, 200f, 3f, 36f))
        assertEquals(0L, SwipeSeek.targetPosition(10_000L, -1L, 200f, 3f, 36f))
    }

    @Test
    fun `负方向位移与正方向对称`() {
        assertEquals(SwipeSeek.Axis.HORIZONTAL, SwipeSeek.decideAxis(-36f, 0f, 3f, 24f))
        assertEquals(SwipeSeek.Axis.VERTICAL, SwipeSeek.decideAxis(0f, -24f, 3f, 24f))
    }

    @Test
    fun `方向比例刚好等于边界时不锁定`() {
        /* |dx| == 1.25 × |dy| 不满足严格大于，横向纵向都不抢 */
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(100f, 80f, 3f, 24f))
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(80f, 100f, 3f, 24f))
    }

    @Test
    fun `不同屏幕密度按 dp 换算`() {
        /* 2x 屏：12dp = 24px（比系统 slop 16px 大）；再滑 20px = 10dp = +10s */
        assertEquals(SwipeSeek.Axis.NONE, SwipeSeek.decideAxis(23f, 0f, 2f, 16f))
        assertEquals(SwipeSeek.Axis.HORIZONTAL, SwipeSeek.decideAxis(24f, 0f, 2f, 16f))
        assertEquals(70_000L, SwipeSeek.targetPosition(60_000L, 600_000L, 44f, 2f, 24f))
    }

    @Test
    fun `起点越界先钳制再叠加位移`() {
        assertEquals(600_000L, SwipeSeek.targetPosition(700_000L, 600_000L, 36f, 3f, 36f))
        assertEquals(10_000L, SwipeSeek.targetPosition(-5_000L, 600_000L, 66f, 3f, 36f))
    }
}
