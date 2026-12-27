/* ── DlPaths · 下载路径与索引键的纯函数（不依赖 Android 运行时，便于单测） ──
 * 本地库：文件 downloads/<libId>/<album>/<sha1(rel)>.<ext>，索引键 uid|rel
 * 喜马拉雅：rel 形如 xmly:<trackId>，文件 downloads/xmly/<albumId>/<trackId>.<ext>，索引键 xmly|uid|trackId
 */
package com.xinghai.fm

import java.io.File
import java.security.MessageDigest

object DlPaths {
    const val XMLY = "xmly"
    const val XMLY_PREFIX = "xmly:"
    const val XMLY_LIB_NAME = "喜马拉雅"
    private val TRACK_RE = Regex("^[1-9][0-9]{0,18}$")

    fun isTrackId(v: String?): Boolean = v != null && TRACK_RE.matches(v.trim())

    fun xmlyRel(trackId: String): String = XMLY_PREFIX + trackId.trim().removePrefix(XMLY_PREFIX)

    fun isXmlyRel(rel: String?): Boolean = rel != null && rel.startsWith(XMLY_PREFIX)

    fun trackIdOf(rel: String): String =
        if (isXmlyRel(rel)) rel.substring(XMLY_PREFIX.length) else rel

    fun cleanQuality(v: String?): String =
        (v ?: "").trim().filter { it.isLetterOrDigit() || it == '_' || it == '-' }

    /* 壳内下载 / 播放反代地址（相对服务端 base）：只带 trackId 与受限字符集的 quality */
    fun xmlyStreamPath(trackId: String, quality: String?): String {
        val tid = trackId.trim()
        val q = cleanQuality(quality)
        return "/api/xmly/stream?trackId=" + tid + (if (q.isNotEmpty()) "&quality=" + q else "")
    }

    /* 索引键：本地库 uid|rel；喜马拉雅 xmly|uid|trackId（与本地 rel 命名空间隔离） */
    fun keyOf(uid: String, rel: String): String =
        if (isXmlyRel(rel)) XMLY + "|" + uid + "|" + trackIdOf(rel)
        else uid + "|" + rel

    /* 文件路径：见文件头注释 */
    fun fileAt(rootDir: File, libId: String, album: String, rel: String, ext: String, src: String = ""): File {
        if (src == XMLY || isXmlyRel(rel)) {
            val tid = trackIdOf(rel)
            val e = ext.ifEmpty { "m4a" }.lowercase()
            val dir = File(File(rootDir, XMLY), safe(album.ifEmpty { "0" }))
            return File(dir, safe(tid) + "." + e)
        }
        val dir = File(File(rootDir, safe(libId)), safe(album))
        return File(dir, sha1(rel) + "." + ext.ifEmpty { "bin" })
    }

    fun safe(v: String): String {
        val s = v.replace(Regex("[^\\p{L}\\p{N}._-]"), "_").trim('_')
        return if (s.isEmpty()) "x" else s.take(48)
    }

    fun sha1(v: String): String {
        val md = MessageDigest.getInstance("SHA-1")
        val bytes = md.digest(v.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder()
        for (b in bytes) sb.append(String.format("%02x", b))
        return sb.toString()
    }
}
