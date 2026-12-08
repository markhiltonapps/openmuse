package com.neatoventures.neddybridge

import java.io.ByteArrayOutputStream

/**
 * The watch's Bluetooth link format, the same as firmware/neddy_device/neddy_link.h (both are tested against
 * app/src/test/resources/link_vectors.txt, written by firmware/tools/link_test.cpp).
 *
 * A message is split into packets that each fit one Bluetooth write: [header][data]. The header's bit 7 marks the
 * first packet, bit 6 the last, and bits 0-5 count up by one per packet. The first packet's data starts with the
 * message type and its length (low byte first). Types: 'T' text (the websocket's JSON), 'A' audio, 'C' control.
 */
object Link {
    const val FIRST = 0x80
    const val LAST = 0x40
    const val MAX_MESSAGE = 4128 // 4096 of JSON + the encryption's 21 bytes (neddy_link.h)

    /** Splits messages; keeps the packet count between messages, as the watch expects. */
    class Splitter {
        private var count = 0

        fun split(type: Char, message: ByteArray, room: Int): List<ByteArray> {
            require(message.size <= MAX_MESSAGE) { "message too long" }
            require(room in 8..512) { "bad packet size" }
            val packets = ArrayList<ByteArray>()
            var at = 0
            var first = true
            do {
                val head = if (first) 4 else 1
                val take = minOf(message.size - at, room - head)
                var h = count and 0x3F
                count = (count + 1) and 0x3F
                if (first) h = h or FIRST
                if (at + take >= message.size) h = h or LAST
                val packet = ByteArray(head + take)
                packet[0] = h.toByte()
                if (first) {
                    packet[1] = type.code.toByte()
                    packet[2] = (message.size and 0xFF).toByte()
                    packet[3] = (message.size shr 8).toByte()
                }
                System.arraycopy(message, at, packet, head, take)
                packets.add(packet)
                at += take
                first = false
            } while (at < message.size)
            return packets
        }
    }

    /** Puts packets back together; a lost or out-of-order packet drops only its own message. */
    class Joiner {
        private val buffer = ByteArrayOutputStream()
        private var collecting = false
        private var want = 0
        private var type = 0.toChar()
        private var next = 0
        var dropped = 0
            private set

        /** Returns (type, message) when a whole message has arrived, otherwise null. */
        fun feed(packet: ByteArray): Pair<Char, ByteArray>? {
            if (packet.isEmpty()) return null
            val h = packet[0].toInt() and 0xFF
            val count = h and 0x3F
            var start: Int
            if (h and FIRST != 0) {
                if (collecting) dropped++
                if (packet.size < 4) {
                    collecting = false
                    return null
                }
                type = (packet[1].toInt() and 0xFF).toChar()
                want = (packet[2].toInt() and 0xFF) or ((packet[3].toInt() and 0xFF) shl 8)
                if (want > MAX_MESSAGE) {
                    collecting = false
                    dropped++
                    return null
                }
                buffer.reset()
                collecting = true
                start = 4
            } else {
                if (!collecting) return null
                if (count != next) {
                    collecting = false
                    dropped++
                    return null
                }
                start = 1
            }
            next = (count + 1) and 0x3F
            val length = packet.size - start
            if (buffer.size() + length > want) {
                collecting = false
                dropped++
                return null
            }
            buffer.write(packet, start, length)
            if (h and LAST != 0) {
                collecting = false
                if (buffer.size() != want) {
                    dropped++
                    return null
                }
                return type to buffer.toByteArray()
            }
            return null
        }
    }
}

/**
 * IMA ADPCM at 16 kHz, one 20 ms block (320 samples, 164 bytes) at a time, exactly as neddy_link.h does it. Each block
 * starts with the state before it, so a lost block never spoils the next.
 */
object LinkAdpcm {
    const val BLOCK_SAMPLES = 320
    const val BLOCK_BYTES = 4 + BLOCK_SAMPLES / 2

    private val STEPS = intArrayOf(
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
        157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552,
        1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
        12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
    )
    private val INDEX = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8)

    /** The encoder's state, carried from block to block. */
    class Encoder {
        private var pred = 0
        private var index = 0

        fun block(pcm: ShortArray, offset: Int = 0): ByteArray {
            val out = ByteArray(BLOCK_BYTES)
            out[0] = (pred and 0xFF).toByte()
            out[1] = ((pred shr 8) and 0xFF).toByte()
            out[2] = index.toByte()
            out[3] = 0
            var i = 0
            while (i < BLOCK_SAMPLES) {
                val lo = sample(pcm[offset + i].toInt())
                val hi = sample(pcm[offset + i + 1].toInt())
                out[4 + i / 2] = (lo or (hi shl 4)).toByte()
                i += 2
            }
            return out
        }

        private fun sample(value: Int): Int {
            val step0 = STEPS[index]
            var step = step0
            var diff = value - pred
            var code = 0
            if (diff < 0) {
                code = 8
                diff = -diff
            }
            if (diff >= step) {
                code = code or 4
                diff -= step
            }
            step = step shr 1
            if (diff >= step) {
                code = code or 2
                diff -= step
            }
            step = step shr 1
            if (diff >= step) code = code or 1
            val vpdiff = ((2 * (code and 7) + 1) * step0) shr 3
            pred = (if (code and 8 != 0) pred - vpdiff else pred + vpdiff).coerceIn(-32768, 32767)
            index = (index + INDEX[code and 7]).coerceIn(0, 88)
            return code
        }
    }

    /** Decodes one block, or returns null for one that can't be a block. */
    fun decode(block: ByteArray): ShortArray? {
        if (block.size != BLOCK_BYTES || (block[2].toInt() and 0xFF) > 88) return null
        var pred = ((block[0].toInt() and 0xFF) or (block[1].toInt() shl 8)).toShort().toInt()
        var index = block[2].toInt() and 0xFF
        val out = ShortArray(BLOCK_SAMPLES)
        for (i in 0 until BLOCK_SAMPLES / 2) {
            val byte = block[4 + i].toInt() and 0xFF
            for (half in 0..1) {
                val code = if (half == 0) byte and 0x0F else byte shr 4
                val step = STEPS[index]
                val vpdiff = ((2 * (code and 7) + 1) * step) shr 3
                pred = (if (code and 8 != 0) pred - vpdiff else pred + vpdiff).coerceIn(-32768, 32767)
                index = (index + INDEX[code and 7]).coerceIn(0, 88)
                out[2 * i + half] = pred.toShort()
            }
        }
        return out
    }
}
