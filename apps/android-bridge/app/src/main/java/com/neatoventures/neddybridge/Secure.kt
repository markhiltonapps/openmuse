package com.neatoventures.neddybridge

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The link's handshake and encryption, the same as firmware/neddy_device/neddy_secure.h (both are tested against
 * app/src/test/resources/secure_vectors.txt, written by firmware/tools/secure_test.cpp).
 *
 * There is no Bluetooth pairing: the watch and this app share a key from the person's Neddy account. The watch says hello
 * with a random number (nw); the app answers with its own (np) and HMAC(key, "neddy-link-app" | nw | np); the watch proves
 * itself with HMAC(key, "neddy-link-watch" | np | nw). Both then encrypt with S = HMAC(key, "neddy-link-session" | nw | np):
 * 'E' messages are [seq, 4 bytes LE][AES-256-GCM of [inner type][message]][tag, 16 bytes], with the nonce
 * [direction, 0, 0, 0, seq LE, 0, 0, 0, 0] (1 = watch to app, 2 = app to watch) and seq going up by one each message.
 */
class Secure(private val key: ByteArray) {
    companion object {
        const val OVERHEAD = 21
        const val TO_APP: Byte = 1
        const val TO_WATCH: Byte = 2
        private val random = SecureRandom()

        fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 0xFF) }
        fun unhex(s: String, n: Int): ByteArray? {
            if (s.length != 2 * n || !s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
            return ByteArray(n) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
        }

        /** The id a watch says in its hello: the first 6 bytes of SHA-256(key), as hex. */
        fun linkId(key: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(key).copyOf(6))
    }

    init {
        require(key.size == 32) { "a link key is 32 bytes" }
    }

    private var nw = ByteArray(16)
    private var np = ByteArray(16)
    private var session: ByteArray? = null
    private var sendSeq = 0L
    private var recvSeq = 0L
    val ready get() = session != null

    private fun mac(label: String, a: ByteArray, b: ByteArray): ByteArray {
        val m = Mac.getInstance("HmacSHA256")
        m.init(SecretKeySpec(key, "HmacSHA256"))
        m.update(label.toByteArray(Charsets.US_ASCII))
        m.update(a)
        m.update(b)
        return m.doFinal()
    }

    /** The answer to the watch's hello, or null if its number isn't 16 bytes of hex. `fixed` is for the tests only. */
    fun answer(nwHex: String, fixed: ByteArray? = null): Pair<String, String>? {
        nw = unhex(nwHex, 16) ?: return null
        np = fixed ?: ByteArray(16).also { random.nextBytes(it) }
        session = null
        sendSeq = 0
        recvSeq = 0
        return hex(np) to hex(mac("neddy-link-app", nw, np))
    }

    /** The watch's "ok": true when it holds the key too; then messages are encrypted. */
    fun check(proofHex: String): Boolean {
        val proof = unhex(proofHex, 32) ?: return false
        if (!MessageDigest.isEqual(proof, mac("neddy-link-watch", np, nw))) return false
        session = mac("neddy-link-session", nw, np)
        return true
    }

    private fun nonce(direction: Byte, seq: Long) = ByteArray(12).also {
        it[0] = direction
        for (i in 0 until 4) it[4 + i] = (seq shr (8 * i)).toByte()
    }

    private fun cipher(mode: Int, direction: Byte, seq: Long) = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(mode, SecretKeySpec(session, "AES"), GCMParameterSpec(128, nonce(direction, seq)))
    }

    fun seal(inner: Char, message: ByteArray, direction: Byte = TO_WATCH): ByteArray? {
        if (session == null || sendSeq >= 0xFFFFFFFFL) return null
        val seq = ++sendSeq
        val plain = ByteArray(message.size + 1)
        plain[0] = inner.code.toByte()
        message.copyInto(plain, 1)
        val sealed = cipher(Cipher.ENCRYPT_MODE, direction, seq).doFinal(plain) // ciphertext then the 16-byte tag
        val out = ByteArray(4 + sealed.size)
        for (i in 0 until 4) out[i] = (seq shr (8 * i)).toByte()
        sealed.copyInto(out, 4)
        return out
    }

    /** One 'E' message from the watch, or null for anything that isn't a new, untouched message of this session. */
    fun open(message: ByteArray, direction: Byte = TO_APP): Pair<Char, ByteArray>? {
        if (session == null || message.size < OVERHEAD) return null
        var seq = 0L
        for (i in 0 until 4) seq = seq or ((message[i].toLong() and 0xFF) shl (8 * i))
        if (seq <= recvSeq) return null
        val plain = runCatching { cipher(Cipher.DECRYPT_MODE, direction, seq).doFinal(message, 4, message.size - 4) }.getOrNull() ?: return null
        recvSeq = seq
        return plain[0].toInt().toChar() to plain.copyOfRange(1, plain.size)
    }
}
