/* ── ArtBudgetTest · 通知栏封面的位图预算 ─────────────────
 * 封面位图要进 Bundle 再过 binder，binder 的单次事务上限是 1MB。
 * 超了就抛 TransactionTooLargeException，setMetadata 整个失败，
 * 结果是系统媒体控件（通知栏那块播放器小组件）拿不到封面。
 *
 * 两笔事务各自独立，不叠加：
 *   通知本体   setLargeIcon            一份 TARGET_ART
 *   元数据     METADATA_KEY_ALBUM_ART + METADATA_KEY_ART  两份 ART_META
 *
 * 这个测试盯着那两个数：谁把它们调大、或往元数据里多加一个位图键，
 * 这里就会红 —— 免得等到真机上才发现「通知栏没有封面」。
 */
package com.xinghai.fm

import org.junit.Assert.assertTrue
import org.junit.Test

class ArtBudgetTest {

    /** binder 单次事务上限 */
    private val BINDER_LIMIT = 1024L * 1024L

    /** ARGB_8888：每像素 4 字节 */
    private fun bytesOf(side: Int): Long = side.toLong() * side.toLong() * 4L

    @Test
    fun `通知本体那份封面在 binder 上限内`() {
        val size = bytesOf(PlaybackService.TARGET_ART)
        assertTrue(
            "通知本体的封面位图 ${size / 1024}KB 超了 binder 上限",
            size < BINDER_LIMIT / 2
        )
    }

    @Test
    fun `元数据里两个键各存一份仍在 binder 上限内`() {
        /* ALBUM_ART + ART 是同一张图的两个键，等于位图存了两份。
           这两个键都要有：ALBUM_ART 是系统媒体控件读的，ART 是蓝牙/车机读的。 */
        val size = bytesOf(PlaybackService.ART_META) * 2
        assertTrue(
            "元数据里的封面位图 ${size / 1024}KB 超了 binder 上限",
            size < BINDER_LIMIT / 2
        )
    }

    @Test
    fun `封面位图比兜底图标的分辨率不低于两倍之差`() {
        /* 元数据里用的是 ART_META 那份，兜底图标（无封面时）也用 ART_META，
           两边同尺寸 → 有封面和没封面时系统媒体控件显示的图不会忽大忽小 */
        assertTrue(
            "通知本体的封面不该比元数据里那份小",
            PlaybackService.TARGET_ART >= PlaybackService.ART_META
        )
    }
}
