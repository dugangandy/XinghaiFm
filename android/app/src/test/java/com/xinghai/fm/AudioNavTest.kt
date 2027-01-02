package com.xinghai.fm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioNavTest {
    private val a = AudioNav.Target(id = "a", rel = "a.mp3", title = "A")
    private val b = AudioNav.Target(id = "b", rel = "b.mp3", title = "B")
    private val c = AudioNav.Target(id = "c", rel = "c.mp3", title = "C")

    @Test
    fun emptyNavFallsBackToWeb() {
        assertTrue(AudioNav.EMPTY.planNext() === AudioNav.Plan.Fallback)
        assertTrue(AudioNav.EMPTY.planEnd() === AudioNav.Plan.Fallback)
        assertTrue(AudioNav.EMPTY.planPrev(false) === AudioNav.Plan.Fallback)
        assertTrue(AudioNav.EMPTY.planPrev(true) === AudioNav.Plan.Restart)
    }

    @Test
    fun nextAndAutoNextUsePushedTargets() {
        val nav = AudioNav(speed = 1.5f, prev = a, next = b, autoNext = c)
        assertEquals(AudioNav.Plan.Play(b), nav.planNext())
        assertEquals(AudioNav.Plan.Play(c), nav.planEnd())
        assertEquals(1.5f, nav.speed)
    }

    @Test
    fun prevRestartsWithinFiveSecondsThenGoesBack() {
        val nav = AudioNav(prev = a)
        assertEquals(AudioNav.Plan.Play(a), nav.planPrev(false))
        assertEquals(AudioNav.Plan.Restart, nav.planPrev(true))
    }

    @Test
    fun missingTargetsFallBack() {
        val nav = AudioNav(prev = null, next = null, autoNext = null)
        assertEquals(AudioNav.Plan.Fallback, nav.planNext())
        assertEquals(AudioNav.Plan.Fallback, nav.planEnd())
        assertEquals(AudioNav.Plan.Fallback, nav.planPrev(false))
    }

    @Test
    fun blankTargetsAreIgnored() {
        val broken = AudioNav.Target(id = "", rel = "x.mp3")
        val broken2 = AudioNav.Target(id = "x", rel = "")
        assertTrue(broken.isEmpty())
        assertTrue(broken2.isEmpty())
        val nav = AudioNav(prev = broken, next = broken2, autoNext = broken)
        assertEquals(AudioNav.Plan.Fallback, nav.planPrev(false))
        assertEquals(AudioNav.Plan.Fallback, nav.planNext())
        assertEquals(AudioNav.Plan.Fallback, nav.planEnd())
        assertNull(nav.autoNext?.takeIf { !it.isEmpty() })
    }
}
