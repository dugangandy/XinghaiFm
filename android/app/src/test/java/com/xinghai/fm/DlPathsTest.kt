/* DlPathsTest · 下载路径 / 索引键 / 喜马拉雅流地址的纯逻辑
   跑法：cd android && ./gradlew :app:testDebugUnitTest */
package com.xinghai.fm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class DlPathsTest {

    @Test
    fun `trackId 只接受正整数数字串`() {
        assertTrue(DlPaths.isTrackId("1001"))
        assertTrue(DlPaths.isTrackId(" 1234567890123456789 "))
        assertFalse(DlPaths.isTrackId(""))
        assertFalse(DlPaths.isTrackId("0"))
        assertFalse(DlPaths.isTrackId("12a"))
        assertFalse(DlPaths.isTrackId("-1"))
        assertFalse(DlPaths.isTrackId("12345678901234567890"))
        assertFalse(DlPaths.isTrackId(null))
    }

    @Test
    fun `xmly rel 前缀与解析`() {
        assertEquals("xmly:1001", DlPaths.xmlyRel("1001"))
        assertEquals("xmly:1001", DlPaths.xmlyRel(" xmly:1001 "))
        assertTrue(DlPaths.isXmlyRel("xmly:1001"))
        assertFalse(DlPaths.isXmlyRel("1001"))
        assertFalse(DlPaths.isXmlyRel(null))
        assertEquals("1001", DlPaths.trackIdOf("xmly:1001"))
        assertEquals("/a/b.mp3", DlPaths.trackIdOf("/a/b.mp3"))
    }

    @Test
    fun `索引键：本地库 uid_竖线_rel，喜马拉雅 xmly_竖线_uid_竖线_trackId`() {
        assertEquals("u1|Movie/one.mp4", DlPaths.keyOf("u1", "Movie/one.mp4"))
        assertEquals("u1|/a/b.mp3", DlPaths.keyOf("u1", "/a/b.mp3"))
        assertEquals("xmly|u1|1001", DlPaths.keyOf("u1", "xmly:1001"))
        assertEquals("xmly|u2|42", DlPaths.keyOf("u2", "xmly:42"))
    }

    @Test
    fun `文件路径：本地库走 sha1 命名，喜马拉雅落 downloads_xmly_albumId_trackId_ext`() {
        val root = File("/data/files/downloads")
        val local = DlPaths.fileAt(root, "lib1", "专辑A", "Movie/one.mp4", "mp4")
        assertEquals(File(File(root, "lib1"), "专辑A"), local.parentFile)
        assertEquals(DlPaths.sha1("Movie/one.mp4") + ".mp4", local.name)

        val x1 = DlPaths.fileAt(root, "xmly", "88", "xmly:1001", "m4a", "xmly")
        assertEquals(File(File(root, "xmly"), "88"), x1.parentFile)
        assertEquals("1001.m4a", x1.name)
        /* 即使没显式传 src，rel 前缀也能识别出来 */
        val x2 = DlPaths.fileAt(root, "xmly", "88", "xmly:1001", "M4A")
        assertEquals(File(File(root, "xmly"), "88"), x2.parentFile)
        assertEquals("1001.m4a", x2.name)
        /* 缺省专辑/扩展名兜底 */
        val x3 = DlPaths.fileAt(root, "xmly", "", "xmly:7", "", "xmly")
        assertEquals(File(File(root, "xmly"), "0"), x3.parentFile)
        assertEquals("7.m4a", x3.name)
        /* 路径分隔符/怪字符被 safe 清洗，不会逃出目录 */
        val x4 = DlPaths.fileAt(root, "xmly", "../..", "xmly:1002", "mp3", "xmly")
        assertEquals(File(File(root, "xmly"), ".._.."), x4.parentFile)
        assertEquals("1002.mp3", x4.name)
    }

    @Test
    fun `流地址：带 trackId 与清洗后的 quality`() {
        assertEquals("/api/xmly/stream?trackId=1001&quality=m4a_64", DlPaths.xmlyStreamPath("1001", "m4a_64"))
        assertEquals("/api/xmly/stream?trackId=1001", DlPaths.xmlyStreamPath("1001", ""))
        assertEquals("/api/xmly/stream?trackId=1001", DlPaths.xmlyStreamPath("1001", null))
        assertEquals("/api/xmly/stream?trackId=1001&quality=auto", DlPaths.xmlyStreamPath("1001", " auto "))
        assertEquals("/api/xmly/stream?trackId=1001&quality=m4a64", DlPaths.xmlyStreamPath("1001", "../m4a&64"))
    }

    @Test
    fun `safe 清洗与截断`() {
        assertEquals("a_b", DlPaths.safe("a/b"))
        assertEquals("abc", DlPaths.safe("__abc__"))
        assertEquals("x", DlPaths.safe("///"))
        assertEquals(48, DlPaths.safe("a".repeat(80)).length)
        assertTrue(DlPaths.safe("第一章").isNotEmpty())
    }
}
