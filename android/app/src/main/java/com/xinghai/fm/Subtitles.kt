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
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

object Subs {
    const val MIME_SRT = "application/x-subrip"
    const val MIME_ASS = "text/x-ssa"
    const val MIME_VTT = "text/vtt"

    val SUB_EXT = setOf("srt", "ass", "ssa", "vtt")
    val SIZE_NAMES = arrayOf("小", "中", "大", "特大")
    val SIZE_SP = floatArrayOf(15f, 19f, 24f, 30f)
    val COLOR_NAMES = arrayOf("白", "黄", "青", "绿")
    val COLOR_VALUES = intArrayOf(0xFFFFFFFF.toInt(), 0xFFFFEB3B.toInt(), 0xFF4DD0E1.toInt(), 0xFF81C784.toInt())
    val LANG_MODES = arrayOf("zh", "en", "both")
    val LANG_NAMES = arrayOf("中文", "英文", "中英双语")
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

    /* 中文 / 英文 / 中英双语：各模式都给另一种语言兜底，只是先后不同 */
    fun prefsFor(mode: String): List<String> = when (mode) {
        "en" -> listOf("en", "zh-Hans", "zh-Hant", "zh")
        else -> listOf("zh-Hans", "zh-Hant", "zh", "en")
    }

    fun langFamily(lang: String): String {
        val n = normLang(lang)
        return if (n.isEmpty()) "" else n.substringBefore('-')
    }

    fun isZh(lang: String): Boolean = langFamily(lang) == "zh"
    fun isEn(lang: String): Boolean = langFamily(lang) == "en"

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

    /* ── 字幕文本解析 / 中英双语合并（纯 JVM，供离线与在线字幕共用） ── */
    data class TimedCue(val start: Long, val end: Long, val text: String)

    private fun fracMs(frac: String): Long {
        val f = frac.filter(Char::isDigit)
        if (f.isEmpty()) return 0
        return when (f.length) {
            1 -> (f.toIntOrNull() ?: 0) * 100L
            2 -> (f.toIntOrNull() ?: 0) * 10L
            else -> f.take(3).toIntOrNull() ?: 0
        }.toLong()
    }

    /* 支持 HH:MM:SS,mmm / H:MM:SS.cc / MM:SS.mmm（SRT、VTT、ASS 时间戳） */
    fun parseTimeToken(raw: String): Long? {
        val s = raw.trim().replace(',', '.')
        if (s.isEmpty()) return null
        val parts = s.split(':')
        if (parts.size !in 2..3) return null
        val secParts = parts.last().split('.')
        val sec = secParts[0].toIntOrNull() ?: return null
        val ms = if (secParts.size > 1) fracMs(secParts[1]) else 0L
        val min = parts[parts.size - 2].toIntOrNull() ?: return null
        val hr = if (parts.size == 3) (parts[0].toIntOrNull() ?: return null) else 0
        return ((hr * 60L + min) * 60L + sec) * 1000L + ms
    }

    private fun parseBlockCues(text: String, isVtt: Boolean): List<TimedCue> {
        val norm = text.replace("\r\n", "\n").replace('\r', '\n').removePrefix("\uFEFF")
        val out = ArrayList<TimedCue>()
        for (block in norm.split(Regex("\n\\s*\n"))) {
            val lines = block.lines().map { it.trimEnd() }
            val ti = lines.indexOfFirst { it.contains("-->") }
            if (ti < 0) continue
            val timing = lines[ti]
            val arrow = timing.indexOf("-->")
            val left = timing.substring(0, arrow).trim()
            val right = timing.substring(arrow + 3).trim().split(Regex("\\s+")).firstOrNull() ?: continue
            val start = parseTimeToken(left) ?: continue
            val end = parseTimeToken(right) ?: continue
            if (end <= start) continue
            var body = cleanCueText(lines.drop(ti + 1).joinToString("\n") { it.trim() }.trim())
            if (isVtt) body = body.replace(Regex("<[^>]*>"), "").trim()
            if (body.isNotEmpty()) out.add(TimedCue(start, end, body))
        }
        return out.sortedBy { it.start }
    }

    private fun parseAssCues(text: String): List<TimedCue> {
        val norm = text.replace("\r\n", "\n").replace('\r', '\n').removePrefix("\uFEFF")
        var inEvents = false
        var fields: List<String> = emptyList()
        val out = ArrayList<TimedCue>()
        for (line in norm.lines()) {
            val s = line.trim()
            if (s.startsWith("[") && s.endsWith("]")) {
                inEvents = s.equals("[Events]", ignoreCase = true)
                continue
            }
            if (!inEvents) continue
            if (s.startsWith("Format:", ignoreCase = true)) {
                fields = s.substringAfter(':').split(',').map { it.trim().lowercase(Locale.ROOT) }
                continue
            }
            if (!s.startsWith("Dialogue:", ignoreCase = true)) continue
            val rest = s.substringAfter(':').trimStart()
            val parts = rest.split(',', limit = if (fields.isNotEmpty()) fields.size.coerceAtLeast(3) else 10)
            val startIdx = fields.indexOf("start").let { if (it >= 0) it else 1 }
            val endIdx = fields.indexOf("end").let { if (it >= 0) it else 2 }
            val textIdx = fields.indexOf("text").let { if (it >= 0) it else parts.size - 1 }
            if (startIdx >= parts.size || endIdx >= parts.size || textIdx >= parts.size) continue
            val start = parseTimeToken(parts[startIdx]) ?: continue
            val end = parseTimeToken(parts[endIdx]) ?: continue
            if (end <= start) continue
            val body = cleanCueText(parts[textIdx])
            if (body.isNotEmpty()) out.add(TimedCue(start, end, body))
        }
        return out.sortedBy { it.start }
    }

    fun parseCues(text: String, ext: String): List<TimedCue> {
        val body = text.removePrefix("\uFEFF")
        val e = ext.lowercase(Locale.ROOT)
        return when {
            e == "ass" || e == "ssa" || body.contains("[Events]", ignoreCase = true) -> parseAssCues(body)
            else -> parseBlockCues(body, e == "vtt" || body.startsWith("WEBVTT", ignoreCase = true))
        }
    }

    private fun fmtSrtTime(ms: Long): String {
        val v = ms.coerceAtLeast(0L)
        val h = v / 3600000
        val m = (v % 3600000) / 60000
        val s = (v % 60000) / 1000
        val r = v % 1000
        return String.format(Locale.US, "%02d:%02d:%02d,%03d", h, m, s, r)
    }

    fun toSrt(cues: List<TimedCue>): String {
        val sb = StringBuilder()
        var idx = 1
        for (c in cues) {
            if (c.end <= c.start || c.text.isBlank()) continue
            sb.append(idx++).append('\n')
                .append(fmtSrtTime(c.start)).append(" --> ").append(fmtSrtTime(c.end)).append('\n')
                .append(c.text).append('\n').append('\n')
        }
        return sb.toString()
    }

    /* 按时间轴对齐：时间重叠或起点接近的中英两条合并成一块（中文在上、英文在下），
       对不上的各自单独显示。两条时间完全一致时就是标准的双语字幕格式。 */
    fun mergeCueLists(zh: List<TimedCue>, en: List<TimedCue>): List<TimedCue> {
        if (zh.isEmpty()) return en
        if (en.isEmpty()) return zh
        val out = ArrayList<TimedCue>()
        var i = 0
        var j = 0
        while (i < zh.size && j < en.size) {
            val a = zh[i]
            val b = en[j]
            val overlap = a.start <= b.end && b.start <= a.end
            val near = Math.abs(a.start - b.start) <= 500L && Math.abs(a.end - b.end) <= 1000L
            if (overlap || near) {
                out.add(TimedCue(minOf(a.start, b.start), maxOf(a.end, b.end), a.text + "\n" + b.text))
                i++
                j++
            } else if (a.end < b.start) {
                out.add(a)
                i++
            } else {
                out.add(b)
                j++
            }
        }
        while (i < zh.size) out.add(zh[i++])
        while (j < en.size) out.add(en[j++])
        return out.sortedBy { it.start }
    }

    fun mergeBilingual(zhText: String, zhExt: String, enText: String, enExt: String): String =
        toSrt(mergeCueLists(parseCues(zhText, zhExt), parseCues(enText, enExt)))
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

/* 视频上方的字幕层：单个 View 自绘多行文本，居中贴底（横屏贴近底部，竖屏留出控制栏高度）。
   注意：不能可点击/可聚焦，否则会把全屏手势层的触摸吃掉。
   字幕文本由 App 自己解析后按播放进度喂进来，不再挂 ExoPlayer 文本轨，换字幕无需重建视频源；
   折行结果会缓存，只有当前显示内容/字号/宽度变化时才重新排版。 */
class SubtitleOverlay(ctx: Context) : View(ctx) {
    private var cues: List<Subs.TimedCue> = emptyList()
    private var prefixMaxEnd: LongArray = LongArray(0)   // 前缀最大结束时间：倒扫定位重叠字幕时的剪枝依据
    private var activeIdx: IntArray = IntArray(0)       // 当前时间点命中的字幕下标（升序）
    private var scratchIdx: IntArray = IntArray(4)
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
    private var lines: List<Line> = emptyList()
    private var linesDirty = true
    private var cachedMaxW = -1f
    private var cachedLandscape = false
    private var lineH = 0f
    private var bottomLift = 0f           // 控件层显示时整体抬高，避免被底栏和底部渐变压住
    private var videoBottomInset = 0f     // 画面底部到窗口底部的黑边高度（横屏锚定画面底边用）

    /* 一行字幕：文本、本行字号（横屏长行会单独缩小）、下行高度（用于贴底对齐） */
    private data class Line(val text: String, val sizePx: Float, val descent: Float)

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
        linesDirty = true
        invalidate()
    }

    fun hasCues(): Boolean = cues.isNotEmpty()

    /* 控件显示/隐藏时调整字幕的贴底高度（横屏用） */
    fun setBottomLift(px: Float) {
        if (bottomLift == px) return
        bottomLift = px
        invalidate()
    }

    /* 画面底部到窗口底部的黑边高度：横屏字幕锚定画面底边，不落进上下黑边 */
    fun setVideoBottomInset(px: Float) {
        if (videoBottomInset == px) return
        videoBottomInset = px
        invalidate()
    }

    /* 整轨替换（解析好的时间轴列表，按 start 升序） */
    fun setTimedCues(list: List<Subs.TimedCue>) {
        if (list.isEmpty() && cues.isEmpty()) return
        cues = list
        val pm = LongArray(list.size)
        var m = 0L
        for (i in list.indices) {
            if (list[i].end > m) m = list[i].end
            pm[i] = m
        }
        prefixMaxEnd = pm
        activeIdx = IntArray(0)
        lines = emptyList()
        linesDirty = true
        invalidate()
    }

    fun clear() {
        if (cues.isEmpty() && activeIdx.isEmpty()) return
        cues = emptyList()
        prefixMaxEnd = LongArray(0)
        activeIdx = IntArray(0)
        lines = emptyList()
        linesDirty = true
        invalidate()
    }

    /* 播放进度驱动：只在「当前该显示哪几条」变化时才重绘 */
    fun updatePosition(ms: Long) {
        if (cues.isEmpty()) {
            if (activeIdx.isNotEmpty()) clear()
            return
        }
        var lo = 0
        var hi = cues.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (cues[mid].start <= ms) lo = mid + 1 else hi = mid
        }
        var count = 0
        var i = lo - 1
        while (i >= 0 && prefixMaxEnd[i] > ms) {
            if (cues[i].end > ms) {
                if (count == scratchIdx.size) scratchIdx = scratchIdx.copyOf(count * 2)
                scratchIdx[count++] = i
            }
            i--
        }
        /* 倒序扫描得到的是从晚到早，反转后与 activeIdx 比较 */
        var same = count == activeIdx.size
        if (same) {
            for (k in 0 until count) {
                if (scratchIdx[count - 1 - k] != activeIdx[k]) { same = false; break }
            }
        }
        if (same) return
        activeIdx = IntArray(count) { scratchIdx[count - 1 - it] }
        linesDirty = true
        invalidate()
    }

    private fun buildLines(maxW: Float, landscape: Boolean) {
        val raws = ArrayList<String>()
        for (idx in activeIdx) {
            val block = cues[idx].text
            if (block.isEmpty()) continue
            for (raw in block.split('\n')) {
                val s = raw.trim()
                if (s.isNotEmpty()) raws.add(s)
            }
        }
        val basePx = textSizeSp * scaled
        /* 横屏尽量一行完整显示：逐行等比缩小（不低于 12sp 与基础字号 55% 的较大值），仍放不下才折行 */
        val minPx = Math.max(12f * scaled, basePx * 0.55f)
        val out = ArrayList<Line>(raws.size * 2)
        for (raw in raws) {
            fill.textSize = basePx
            var sizePx = basePx
            if (landscape) {
                val textW = fill.measureText(raw)
                if (textW > maxW) sizePx = Math.max(minPx, basePx * maxW / textW)
            }
            fill.textSize = sizePx
            var s = raw
            while (s.isNotEmpty()) {
                val n = Math.max(1, fill.breakText(s, true, maxW, null))
                out.add(Line(s.substring(0, n), sizePx, fill.fontMetrics.descent))
                s = s.substring(n).trimStart()
            }
        }
        fill.textSize = basePx
        val fm = fill.fontMetrics
        lineH = fm.bottom - fm.top + 2f * density
        lines = out
        cachedMaxW = maxW
        cachedLandscape = landscape
        linesDirty = false
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width
        val h = height
        if (w <= 0 || h <= 0 || activeIdx.isEmpty()) return
        val pad = 10f * density
        val maxW = w - pad * 2
        if (maxW <= 0) return
        val landscape = w > h
        if (linesDirty || maxW != cachedMaxW || landscape != cachedLandscape) buildLines(maxW, landscape)
        if (lines.isEmpty()) return

        /* 字块底边位置：横屏贴近画面底边（与参考截图对齐），竖屏仍留在底栏控件上方 */
        val inset = if (landscape) videoBottomInset else 0f
        val lift = if (landscape) bottomLift else 0f
        val bottomGap = if (landscape) Math.max(6f * density, h * 0.02f)
                        else Math.max(50f * density, h * 0.07f) + pad
        val bottomY = h - inset - bottomGap - lift
        val last = lines[lines.size - 1]
        var baseline = bottomY - last.descent - lineH * (lines.size - 1)
        fill.color = textColor
        for (line in lines) {
            fill.textSize = line.sizePx
            stroke.textSize = line.sizePx
            stroke.strokeWidth = Math.max(1.2f * density, line.sizePx * 0.09f)
            canvas.drawText(line.text, w / 2f, baseline, stroke)
            canvas.drawText(line.text, w / 2f, baseline, fill)
            baseline += lineH
        }
    }
}
