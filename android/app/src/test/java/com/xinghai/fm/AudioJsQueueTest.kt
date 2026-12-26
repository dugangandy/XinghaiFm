package com.xinghai.fm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioJsQueueTest {

    @Test
    fun `drain 按先进先出返回并清空`() {
        val q = AudioJsQueue()
        q.add("a")
        q.add("b")
        q.add("c")
        assertEquals(3, q.size())
        assertEquals(listOf("a", "b", "c"), q.drain())
        assertEquals(0, q.size())
        assertTrue(q.drain().isEmpty())
    }

    @Test
    fun `超过上限丢最旧的、保留最新窗口`() {
        val q = AudioJsQueue(max = 3)
        q.add("1")
        q.add("2")
        q.add("3")
        q.add("4")
        q.add("5")
        assertEquals(3, q.size())
        assertEquals(listOf("3", "4", "5"), q.drain())
    }

    @Test
    fun `clear 清空待发事件`() {
        val q = AudioJsQueue()
        q.add("x")
        q.add("y")
        q.clear()
        assertEquals(0, q.size())
        assertTrue(q.drain().isEmpty())
    }

    @Test
    fun `多线程并发写入不丢不重`() {
        val q = AudioJsQueue(max = 10000)
        val threads = 8
        val per = 200
        val ts = (0 until threads).map { t ->
            Thread {
                for (i in 0 until per) q.add("$t:$i")
            }
        }
        ts.forEach { it.start() }
        ts.forEach { it.join() }
        val all = q.drain()
        assertEquals(threads * per, all.size)
        assertEquals(all.size, all.toSet().size)
        assertEquals(0, q.size())
    }
}
