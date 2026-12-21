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

    @Test
    fun `字幕语言模式：中文 英文 中英双语`() {
        assertEquals(listOf("zh", "en", "both"), Subs.LANG_MODES.toList())
        assertEquals(listOf("中文", "英文", "中英双语"), Subs.LANG_NAMES.toList())
        assertEquals(listOf("zh-Hans", "zh-Hant", "zh", "en"), Subs.prefsFor("both"))
        assertEquals(listOf("en", "zh-Hans", "zh-Hant", "zh"), Subs.prefsFor("en"))
        assertEquals("zh", Subs.langFamily("zh-Hant"))
        assertEquals("en", Subs.langFamily("en-US"))
        assertEquals("", Subs.langFamily(""))
        assertTrue(Subs.isZh("zh-Hans"))
        assertFalse(Subs.isZh("en"))
        assertTrue(Subs.isEn("en"))
        assertFalse(Subs.isEn("zh-Hans"))
    }

    @Test
    fun `字幕解析：SRT VTT ASS 时间戳与文本清理`() {
        val srt = "1\n00:00:01,500 --> 00:00:02,000\n你好\n\n2\n00:00:03,000 --> 00:00:04,000\n再见\n"
        val sc = Subs.parseCues(srt, "srt")
        assertEquals(2, sc.size)
        assertEquals(1500L, sc[0].start)
        assertEquals(2000L, sc[0].end)
        assertEquals("你好", sc[0].text)

        val vtt = "WEBVTT\n\n00:01.000 --> 00:02.000 align:start\n<i>Hi</i>\n"
        val vc = Subs.parseCues(vtt, "vtt")
        assertEquals(1, vc.size)
        assertEquals(1000L, vc[0].start)
        assertEquals("Hi", vc[0].text)

        val ass = "[Script Info]\nScriptType: v4.00+\n\n[Events]\n" +
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
            "Dialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\an8}中文\\N第二行\n"
        val ac = Subs.parseCues(ass, "ass")
        assertEquals(1, ac.size)
        assertEquals(1500L, ac[0].start)
        assertEquals(3000L, ac[0].end)
        assertEquals("中文\n第二行", ac[0].text)
    }

    @Test
    fun `中英双语合并：同时间轴中文在上英文在下`() {
        val zh = "1\n00:00:01,000 --> 00:00:02,000\n你好\n\n2\n00:00:03,000 --> 00:00:04,000\n再见\n"
        val en = "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n"
        val merged = Subs.mergeBilingual(zh, "srt", en, "srt")
        val cues = Subs.parseCues(merged, "srt")
        assertEquals(2, cues.size)
        assertEquals("你好\nHello", cues[0].text)
        assertEquals("再见\nBye", cues[1].text)
        assertEquals(1000L, cues[0].start)
        assertEquals(2000L, cues[0].end)
    }

    @Test
    fun `中英双语合并：ASS 与 VTT 跨格式、对不上的条目保留`() {
        val zh = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
            "Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,中文一\n" +
            "Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,中文二\n"
        val en = "WEBVTT\n\n00:01.000 --> 00:02.500\nOne\n\n00:08.000 --> 00:09.000\nTwo\n"
        val merged = Subs.mergeBilingual(zh, "ass", en, "vtt")
        val cues = Subs.parseCues(merged, "srt")
        assertEquals(3, cues.size)
        assertEquals("中文一\nOne", cues[0].text)
        assertEquals("中文二", cues[1].text)
        assertEquals("Two", cues[2].text)
    }
}
