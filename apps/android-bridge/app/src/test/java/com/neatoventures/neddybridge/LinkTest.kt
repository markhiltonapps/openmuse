package com.neatoventures.neddybridge

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Holds the app's link code to the watch's own bytes (link_vectors.txt, written by firmware/tools/link_test.cpp). */
class LinkTest {
    private val vectors: Map<String, List<String>> by lazy {
        val text = javaClass.classLoader!!.getResource("link_vectors.txt")!!.readText()
        text.lines().filter { it.isNotBlank() && !it.startsWith("#") }
            .groupBy({ it.substringBefore(' ') }, { it.substringAfter(' ') })
    }

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }

    private fun shorts(bytes: ByteArray): ShortArray {
        val out = ShortArray(bytes.size / 2)
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(out)
        return out
    }

    @Test
    fun encodesTheSameBytesAsTheWatch() {
        val pcm = shorts(hex(vectors.getValue("pcm").single()))
        val want = hex(vectors.getValue("adpcm").single())
        val encoder = LinkAdpcm.Encoder()
        val got = ByteArray(want.size)
        var at = 0
        var offset = 0
        while (offset < pcm.size) {
            val block = encoder.block(pcm, offset)
            System.arraycopy(block, 0, got, at, block.size)
            at += block.size
            offset += LinkAdpcm.BLOCK_SAMPLES
        }
        assertArrayEquals(want, got)
    }

    @Test
    fun decodesTheSameSoundAsTheWatch() {
        val blocks = hex(vectors.getValue("adpcm").single())
        val want = shorts(hex(vectors.getValue("decoded").single()))
        val got = ShortArray(want.size)
        for (b in 0 until blocks.size / LinkAdpcm.BLOCK_BYTES) {
            val one = LinkAdpcm.decode(blocks.copyOfRange(b * LinkAdpcm.BLOCK_BYTES, (b + 1) * LinkAdpcm.BLOCK_BYTES))!!
            System.arraycopy(one, 0, got, b * LinkAdpcm.BLOCK_SAMPLES, one.size)
        }
        assertArrayEquals(want, got)
        assertNull(LinkAdpcm.decode(ByteArray(LinkAdpcm.BLOCK_BYTES - 1)))
    }

    @Test
    fun splitsMessagesLikeTheWatchAndJoinsThem() {
        val message = vectors.getValue("message").single().toByteArray(Charsets.UTF_8)
        val want = vectors.getValue("packet").map { hex(it) }
        // The watch's splitter started at count 62 for this message (so the count wraps).
        val splitter = Link.Splitter()
        repeat(62) { splitter.split('C', ByteArray(1), 40) }
        val got = splitter.split('T', message, 40)
        assertEquals(want.size, got.size)
        want.zip(got).forEach { (a, b) -> assertArrayEquals(a, b) }
        val joiner = Link.Joiner()
        val whole = got.mapNotNull { joiner.feed(it) }.single()
        assertEquals('T', whole.first)
        assertArrayEquals(message, whole.second)
    }

    @Test
    fun aLostPacketDropsOnlyItsOwnMessage() {
        val splitter = Link.Splitter()
        val first = splitter.split('T', ByteArray(500) { 'a'.code.toByte() }, 182)
        val second = splitter.split('C', ByteArray(30) { 'b'.code.toByte() }, 182)
        val joiner = Link.Joiner()
        val got = (first.filterIndexed { i, _ -> i != 1 } + second).mapNotNull { joiner.feed(it) }
        assertEquals(1, got.size)
        assertEquals('C', got[0].first)
        assertEquals(1, joiner.dropped)
    }
}
