/* ── Subtitles.kt · 字幕辅助与覆盖层渲染 ─────────────────────
 *  Subs：纯 Kotlin 逻辑（MIME / 语言偏好 / 字幕文本清理），可脱离 Android 跑 JVM 单测。
 *  SubtitleOverlay：不依赖 media3-ui 的轻量字幕层，自己按 Cue 文本绘制（描边 + 阴影），
 *  字号/颜色跟着播放器面板走；不消费触摸，不挡手势层。
 */
package com.xinghai.fm

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import androidx.media3.common.text.Cue
import org.json.JSONArray
import org.json.JSONObject

object Subs {
    const val MIME_SRT = "application/x-subrip"
    const val MIME_ASS = "text/x-ssa"
    const val MIME_VTT = "text/vtt"

    val SUB_EXT = setOf("srt", "ass", "ssa", "vtt")
    val SIZE_NAMES = arrayOf("小", "中", "大", "特大")
    val SIZE_SP = floatArrayOf(15f, 19f, 24f, 30f)
    val COLOR_NAMES = arrayOf("白", "黄", "青", "绿")
    val COLOR_VALUES = intArrayOf(0xFFFFFFFF.toInt(), 0xFFFFEB3B.toInt(), 0xFF4DD0E1.toInt(), 0xFF81C784.toInt())
    val LANG_MODES = arrayOf("zh", "en")
    val LANG_NAMES = arrayOf("中文优先", "英文优先")
    val VIDEO_EXT = setOf("mp4", "m4v", "mov", "webm", "ogv", "flv")

    data class Track(
        val id: String,
        val name: String,
        val ext: String,
        val lang: String,
        val label: String,
        val url: String,
        val source: String
    )

    fun extOf(name: String): String {
        val s = name.trim()
        val i = s.lastIndexOf('.')
        return if (i <= 0 || i == s.length - 1) "" else s.substring(i + 1).lowercase()
    }

    fun mimeOf(ext: String): String = when (ext.lowercase()) {
        "ass", "ssa" -> MIME_ASS
        "vtt" -> MIME_VTT
        else -> MIME_SRT
    }

    fun isVideoExt(ext: String): Boolean = VIDEO_EXT.contains(ext.lowercase())

    /* 中文优先 / 英文优先：两种模式都给中文兜底，只是先后不同 */
    fun prefsFor(mode: String): List<String> =
        if (mode == "en") listOf("en", "zh-Hans", "zh-Hant", "zh")
        else listOf("zh-Hans", "zh-Hant", "zh", "en")

    fun normLang(lang: String): String {
        val s = lang.trim().lowercase().replace('_', '-')
        if (s.isEmpty()) return ""
        return when (s) {
            "zh", "zho", "chi", "chinese" -> "zh"
            "chs", "sc", "gb", "hans", "zh-cn", "zh-sg", "zh-hans", "simplified" -> "zh-hans"
            "cht", "tc", "big5", "hant", "zh-tw", "zh-hk", "zh-mo", "zh-hant", "traditional" -> "zh-hant"
            "en", "eng", "english" -> "en"
            "ja", "jpn", "jp", "japanese" -> "ja"
            "ko", "kor", "kr", "korean" -> "ko"
            else -> s.substringBefore('-')
        }
    }

    /* 与 node 端 subs.js 的 langRank 同一套规则：先全表找精确命中，再找同语种 */
    fun rank(lang: String, prefs: List<String>): Int {
        val l = normLang(lang)
        if (l.isEmpty()) return 500
        for ((i, p) in prefs.withIndex()) if (normLang(p) == l) return i * 10
        for ((i, p) in prefs.withIndex()) {
            val np = normLang(p)
            if (np.isNotEmpty() && np.substringBefore('-') == l.substringBefore('-')) return i * 10 + 5
        }
        return 1000
    }

    fun sortByPrefs(tracks: List<Track>, prefs: List<String>): List<Track> =
        tracks.sortedWith(compareBy({ rank(it.lang, prefs) }, { if (it.lang.isEmpty()) 1 else 0 }))

    fun pickFirst(tracks: List<Track>, prefs: List<String>): Track? = sortByPrefs(tracks, prefs).firstOrNull()

    fun labelFor(lang: String): String = when (normLang(lang)) {
        "zh-hans" -> "简体中文"
        "zh-hant" -> "繁體中文"
        "zh" -> "中文"
        "en" -> "English"
        "ja" -> "日本語"
        "ko" -> "한국어"
        else -> if (lang.isBlank()) "未标注字幕" else lang
    }

    /* 字幕文件名里的语言标记只允许字母数字和连字符，避免拼进本地文件名时带路径 */
    fun safeLangTag(lang: String): String {
        val s = lang.trim().replace(Regex("[^A-Za-z0-9_-]"), "")
        return if (s.isEmpty()) "und" else s.take(20)
    }

    /* 去掉 ASS 覆盖指令（{\an8}）与简单 HTML 标签，保留文本行 */
    fun cleanCueText(raw: String): String {
        var t = raw.replace("\r", "")
        t = t.replace(Regex("\\{\\\\[^}]*\\}"), "")
        t = t.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ")
        t = t.replace(Regex("</?[a-zA-Z][^>]*>"), "")
        t = t.replace(Regex("\\{[^}]*\\}"), "")
        return t.trim()
    }

    /* 搜索弹窗的默认关键词：优先片名，否则取文件名（去扩展名） */
    fun searchHint(title: String, rel: String): String {
        val t = title.trim()
        if (t.isNotEmpty()) return t
        val name = rel.substringAfterLast('/').substringAfterLast('\\')
        val ext = extOf(name)
        return if (ext.isNotEmpty()) name.substring(0, name.length - ext.length - 1) else name
    }
}

/* 服务端 /api/sub/list、/auto、/download 返回的字幕对象 → Subs.Track（相对地址补成绝对地址） */
fun subTrackOf(o: JSONObject, base: String): Subs.Track {
    val url = o.optString("url")
    val abs = if (url.startsWith("http://") || url.startsWith("https://")) url else base + url
    val lang = o.optString("lang")
    return Subs.Track(
        id = o.optString("id"),
        name = o.optString("name"),
        ext = o.optString("ext"),
        lang = lang,
        label = o.optString("label").ifEmpty { Subs.labelFor(lang) },
        url = abs,
        source = o.optString("source")
    )
}

fun parseSubTracks(arr: JSONArray?, base: String): List<Subs.Track> {
    if (arr == null) return emptyList()
    val out = ArrayList<Subs.Track>()
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        out.add(subTrackOf(o, base))
    }
    return out
}

/* 视频上方的字幕层：单个 View 自绘多行文本，居中贴底（留出控制栏高度）。
   注意：不能可点击/可聚焦，否则会把全屏手势层的触摸吃掉。 */
class SubtitleOverlay(ctx: Context) : View(ctx) {
    private var cues: List<Cue> = emptyList()
    private var textSizeSp = 19f
    private var textColor = 0xFFFFFFFF.toInt()
    private val density = resources.displayMetrics.density
    private val scaled = resources.displayMetrics.scaledDensity
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        style = Paint.Style.FILL
    }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        color = 0xE6000000.toInt()
    }

    init {
        isClickable = false
        isFocusable = false
        isLongClickable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun setStyle(sizeSp: Float, color: Int) {
        if (textSizeSp == sizeSp && textColor == color) return
        textSizeSp = sizeSp
        textColor = color
        invalidate()
    }

    fun setCues(list: List<Cue>) {
        if (list.isEmpty() && cues.isEmpty()) return
        cues = list
        invalidate()
    }

    fun clear() {
        if (cues.isEmpty()) return
        cues = emptyList()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width
        val h = height
        if (w <= 0 || h <= 0 || cues.isEmpty()) return
        val blocks = ArrayList<String>()
        for (c in cues) {
            val t = c.text?.toString() ?: continue
            if (t.isBlank()) continue
            val cleaned = Subs.cleanCueText(t)
            if (cleaned.isNotEmpty()) blocks.add(cleaned)
        }
        if (blocks.isEmpty()) return

        val sizePx = textSizeSp * scaled
        fill.textSize = sizePx
        stroke.textSize = sizePx
        stroke.strokeWidth = Math.max(3f * density, sizePx * 0.09f)
        val pad = 14f * density
        val maxW = w - pad * 2
        if (maxW <= 0) return

        /* 按宽度折行（中文逐字折，英文按单词尽量不切断——breakText 给的就是边界） */
        val lines = ArrayList<String>()
        for (block in blocks) {
            for (raw in block.split('\n')) {
                var s = raw.trim()
                while (s.isNotEmpty()) {
                    val n = Math.max(1, fill.breakText(s, true, maxW, null))
                    lines.add(s.substring(0, n))
                    s = s.substring(n).trimStart()
                }
            }
        }
        if (lines.isEmpty()) return

        val fm = fill.fontMetrics
        val lineH = fm.bottom - fm.top + 2f * density
        val totalH = lineH * lines.size
        val bottomInset = Math.max(58f * density, h * 0.10f)
        var baseline = h - bottomInset - pad - totalH - fm.top
        for (line in lines) {
            canvas.drawText(line, w / 2f, baseline, stroke)
            fill.color = textColor
            canvas.drawText(line, w / 2f, baseline, fill)
            baseline += lineH
        }
    }
}
