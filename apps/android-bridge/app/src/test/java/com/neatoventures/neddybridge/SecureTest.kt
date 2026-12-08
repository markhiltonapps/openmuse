package com.neatoventures.neddybridge

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Holds the app's handshake and encryption to the watch's own bytes (secure_vectors.txt, from firmware/tools/secure_test.cpp). */
class SecureTest {
    private val v: Map<String, String> by lazy {
        javaClass.classLoader!!.getResource("secure_vectors.txt")!!.readText().lines().filter { it.isNotBlank() }
            .associate { it.substringBefore(' ') to it.substringAfter(' ') }
    }
    private fun key() = Secure.unhex(v.getValue("key"), 32)!!

    @Test
    fun makesTheSameHandshakeAsTheWatch() {
        assertEquals(v.getValue("id"), Secure.linkId(key()))
        val s = Secure(key())
        val (np, mac) = s.answer(v.getValue("nw"), Secure.unhex(v.getValue("np"), 16))!!
        assertEquals(v.getValue("np"), np)
        assertEquals(v.getValue("auth"), mac)
        assertTrue(s.check(v.getValue("ok")))
        assertTrue(s.ready)
    }

    @Test
    fun opensTheWatchsMessageAndSealsItsOwnTheSameWay() {
        val s = Secure(key())
        s.answer(v.getValue("nw"), Secure.unhex(v.getValue("np"), 16))
        s.check(v.getValue("ok"))
        val toApp = v.getValue("toapp").split(' ')
        val text = toApp.subList(1, toApp.size - 1).joinToString(" ")
        val sealed = Secure.unhex(toApp.last(), toApp.last().length / 2)!!
        val (inner, message) = s.open(sealed)!!
        assertEquals('T', inner)
        assertEquals(text, String(message, Charsets.UTF_8))
        assertNull("the same message twice is dropped", s.open(sealed))
        val toWatch = v.getValue("towatch").split(' ')
        val mine = s.seal('C', toWatch[1].toByteArray(Charsets.UTF_8))!!
        assertEquals(toWatch.last(), Secure.hex(mine))
    }

    @Test
    fun aWrongKeyOrAChangedByteFails() {
        val other = ByteArray(32)
        val s = Secure(other)
        s.answer(v.getValue("nw"), Secure.unhex(v.getValue("np"), 16))
        assertFalse("a watch with another key isn't believed", s.check(v.getValue("ok")))
        assertNull("nothing is sent before the handshake", s.seal('C', byteArrayOf(1)))
        val good = Secure(key())
        assertNull(good.answer("nothex"))
        good.answer(v.getValue("nw"), Secure.unhex(v.getValue("np"), 16))
        good.check(v.getValue("ok"))
        val hexMsg = v.getValue("toapp").substringAfterLast(' ')
        val sealed = Secure.unhex(hexMsg, hexMsg.length / 2)!!
        sealed[6] = (sealed[6].toInt() xor 1).toByte()
        assertNull(good.open(sealed))
        // A fresh answer makes a fresh number each time.
        val a = Secure(key()).answer(v.getValue("nw"))!!
        val b = Secure(key()).answer(v.getValue("nw"))!!
        assertNotNull(a)
        assertFalse(a.first == b.first)
        assertArrayEquals(Secure.unhex("00ff", 2), byteArrayOf(0, -1))
    }
}
