/* SubsTest · 字幕纯逻辑（MIME / 语言偏好 / 字幕文本清理），不依赖 Android 运行时。
   跑法：cd android && ./gradlew :app:testDebugUnitTest */
package com.xinghai.fm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SubsTest {

    @Test
    fun `MIME 按扩展名映射`() {
        assertEquals("application/x-subrip", Subs.mimeOf("srt"))
        assertEquals("text/x-ssa", Subs.mimeOf("ass"))
        assertEquals("text/x-ssa", Subs.mimeOf("SSA"))
        assertEquals("text/vtt", Subs.mimeOf("vtt"))
        assertEquals("application/x-subrip", Subs.mimeOf("unknown"))
        assertTrue(Subs.isVideoExt("mp4"))
        assertTrue(Subs.isVideoExt("WEBM"))
        assertFalse(Subs.isVideoExt("srt"))
    }

    @Test
    fun `语言偏好：简中优先时简中排最前，英文也排在繁中后面按偏好顺序`() {
        val zh = Subs.prefsFor("zh")
        assertEquals(listOf("zh-Hans", "zh-Hant", "zh", "en"), zh)
        assertEquals(0, Subs.rank("zh-Hans", zh))
        assertEquals(0, Subs.rank("chs", zh))
        assertEquals(0, Subs.rank("zh-CN", zh))
        assertEquals(10, Subs.rank("zh-Hant", zh))
        assertEquals(10, Subs.rank("zh-TW", listOf("zh-Hans", "zh-Hant")))
        assertEquals(20, Subs.rank("zh", zh))
        assertEquals(30, Subs.rank("en", zh))
        assertEquals(1000, Subs.rank("ja", zh))

        val en = Subs.prefsFor("en")
        assertEquals(0, Subs.rank("en", en))
        assertEquals(10, Subs.rank("zh-Hans", en))
    }

    @Test
    fun `按偏好排序并取第一条`() {
        val list = listOf(
            Subs.Track("a", "a.en.srt", "srt", "en", "English", "u1", "cache"),
            Subs.Track("b", "b.zh-Hant.srt", "srt", "zh-Hant", "繁體中文", "u2", "cache"),
            Subs.Track("c", "c.srt", "srt", "", "未标注字幕", "u3", "local"),
            Subs.Track("d", "d.zh-Hans.srt", "srt", "zh-Hans", "简体中文", "u4", "cache")
        )
        val sorted = Subs.sortByPrefs(list, Subs.prefsFor("zh"))
        assertEquals("d", sorted.first().id)
        assertEquals("b", sorted[1].id)
        assertEquals("a", sorted[2].id)
        assertEquals("c", sorted.last().id)
        assertEquals("d", Subs.pickFirst(list, Subs.prefsFor("zh"))?.id)
        assertEquals("a", Subs.pickFirst(list, Subs.prefsFor("en"))?.id)
    }

    @Test
    fun `字幕文本清理：ASS 覆盖指令、换行转义、HTML 标签`() {
        assertEquals("你好\n世界", Subs.cleanCueText("{\\an8}你好\\N世界"))
        assertEquals("hello\nworld", Subs.cleanCueText("<i>hello</i>\\Nworld"))
        assertEquals("ab", Subs.cleanCueText("{\\pos(1,2)}a{\\b1}b"))
        assertEquals("line", Subs.cleanCueText("  line  \r"))
    }

    @Test
    fun `语言标记不能带路径分隔符`() {
        assertEquals("zh-Hans", Subs.safeLangTag("zh-Hans"))
        assertEquals("zhHans", Subs.safeLangTag("zh/../Hans"))
        assertEquals("und", Subs.safeLangTag("   "))
        assertEquals("und", Subs.safeLangTag("..."))
    }

    @Test
    fun `搜索默认关键词优先片名，否则取文件名去扩展名`() {
        assertEquals("片名", Subs.searchHint("片名", "dir/a.mp4"))
        assertEquals("a", Subs.searchHint("", "dir/a.mp4"))
        assertEquals("Movie.2020", Subs.searchHint("  ", "x\\Movie.2020.mkv"))
        assertEquals("srt", Subs.extOf("a.srt"))
        assertEquals("", Subs.extOf("noext"))
    }
}
