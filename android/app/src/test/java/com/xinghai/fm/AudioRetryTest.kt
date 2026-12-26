package com.xinghai.fm

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioRetryTest {

    @Test
    fun `网络中断与超时属于可重试错误`() {
        val r = AudioRetry()
        assertTrue(r.isTransient(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
        assertTrue(r.isTransient(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))
        assertTrue(r.isTransient(PlaybackException.ERROR_CODE_IO_UNSPECIFIED))
        assertTrue(r.isTransient(PlaybackException.ERROR_CODE_TIMEOUT))
    }

    @Test
    fun `HTTP 状态只重试 5xx 和 408 429`() {
        val r = AudioRetry()
        val bad = PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS
        assertTrue(r.isTransient(bad, 500))
        assertTrue(r.isTransient(bad, 503))
        assertTrue(r.isTransient(bad, 408))
        assertTrue(r.isTransient(bad, 429))
        assertFalse(r.isTransient(bad, 403))
        assertFalse(r.isTransient(bad, 404))
        assertFalse(r.isTransient(bad, 401))
    }

    @Test
    fun `确定性错误不重试`() {
        val r = AudioRetry()
        assertFalse(r.isTransient(PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND))
        assertFalse(r.isTransient(PlaybackException.ERROR_CODE_IO_NO_PERMISSION))
        assertFalse(r.isTransient(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED))
        assertFalse(r.isTransient(PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED))
        assertFalse(r.isTransient(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED))
        assertNull(r.nextDelayMs(PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND))
        assertEquals(0, r.attemptsMade)
    }

    @Test
    fun `普通曲目按退避序列重试到上限后放弃并重置计数`() {
        val r = AudioRetry()
        val code = PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
        assertEquals(1_000L, r.nextDelayMs(code))
        assertEquals(2_000L, r.nextDelayMs(code))
        assertEquals(4_000L, r.nextDelayMs(code))
        assertEquals(8_000L, r.nextDelayMs(code))
        assertEquals(4, r.attemptsMade)
        assertNull("次数耗尽返回 null 不再重试", r.nextDelayMs(code))
        assertEquals("耗尽后计数归零，下次重新获得完整重试机会", 0, r.attemptsMade)
        assertEquals(1_000L, r.nextDelayMs(code))
    }

    @Test
    fun `电台直播重试次数更少以尽快交给网页换线路`() {
        val r = AudioRetry()
        val code = PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
        assertEquals(1_000L, r.nextDelayMs(code, radio = true))
        assertEquals(2_000L, r.nextDelayMs(code, radio = true))
        assertNull(r.nextDelayMs(code, radio = true))
        assertEquals(0, r.attemptsMade)
    }

    @Test
    fun `reset 清掉已累计次数`() {
        val r = AudioRetry()
        val code = PlaybackException.ERROR_CODE_IO_UNSPECIFIED
        assertEquals(1_000L, r.nextDelayMs(code))
        assertEquals(2_000L, r.nextDelayMs(code))
        r.reset()
        assertEquals(0, r.attemptsMade)
        assertEquals(1_000L, r.nextDelayMs(code))
    }

    @Test
    fun `网络类错误给统一网络文案`() {
        val r = AudioRetry()
        assertTrue(r.isNetworkError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
        assertTrue(r.isNetworkError(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS))
        assertFalse(r.isNetworkError(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED))
    }
}
