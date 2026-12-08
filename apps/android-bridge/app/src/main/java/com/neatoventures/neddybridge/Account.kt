package com.neatoventures.neddybridge

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * This phone's sign-in to the person's Neddy account (apps/server/src/phone-links.ts). The Neddy app makes a one-time link;
 * opening it here (claim) gives this phone its own credential, and with that the app fetches the person's watches and the
 * key each one uses for its link. Nothing about Bluetooth is remembered: the keys can always be fetched again, so nothing on
 * the phone can get out of step with the watch for good.
 */
class Account(context: Context) {
    data class Watch(val id: String, val name: String, val linkId: String, val key: ByteArray)

    /** What a request came to: done, refused for good (signed out), or only a moment's trouble (try again later). */
    enum class Result { OK, SIGNED_OUT, TROUBLE }

    private val prefs = context.getSharedPreferences("account", Context.MODE_PRIVATE)
    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()

    val signedIn get() = token.isNotBlank() && server.isNotBlank()
    val server: String get() = prefs.getString("server", "") ?: ""
    private val token: String get() = prefs.getString("token", "") ?: ""

    val watches: List<Watch>
        get() = runCatching {
            val list = JSONArray(prefs.getString("watches", "[]"))
            (0 until list.length()).mapNotNull { i ->
                val w = list.getJSONObject(i)
                val key = Secure.unhex(w.optString("key"), 32) ?: return@mapNotNull null
                Watch(w.optString("id"), w.optString("name"), Secure.linkId(key), key)
            }
        }.getOrDefault(emptyList())

    /**
     * The watch that says this id in its hello, with the key to answer it: its current key, or the one before it while a new key
     * hasn't reached the watch yet (a phone was unlinked while the watch was away; it can only get back online through a phone).
     */
    fun watchFor(linkId: String): Watch? = runCatching {
        val list = JSONArray(prefs.getString("watches", "[]"))
        (0 until list.length()).firstNotNullOfOrNull { i ->
            val w = list.getJSONObject(i)
            val prev = w.optJSONObject("previous")
            listOfNotNull(Secure.unhex(w.optString("key"), 32), prev?.let { Secure.unhex(it.optString("key"), 32) })
                .firstOrNull { Secure.linkId(it) == linkId }
                ?.let { Watch(w.optString("id"), w.optString("name"), linkId, it) }
        }
    }.getOrNull()

    companion object {
        /** Only a plain host name: the credential and the watch's token never go anywhere a link could point them. */
        val HOST = Regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")
        val CODE = Regex("^[A-Za-z0-9_-]{20,64}$")
    }

    /** Opens a one-time link from the Neddy app. Returns words to show when it didn't work. */
    fun claim(host: String, code: String, phoneName: String): String? {
        if (!HOST.matches(host) || !CODE.matches(code)) return "That link isn’t complete. In the Neddy app, tap Link this phone again."
        val body = JSONObject().put("code", code).put("name", phoneName.take(40)).toString().toRequestBody("application/json".toMediaType())
        val answer = runCatching { http.newCall(Request.Builder().url("https://$host/api/phone-link/claim").post(body).build()).execute() }
            .getOrElse { return "Couldn’t reach Neddy. Check this phone is online, then open the link again." }
        answer.use {
            val json = runCatching { JSONObject(it.body?.string() ?: "") }.getOrNull()
            if (!it.isSuccessful) return json?.optString("error")?.takeIf { e -> e.isNotBlank() } ?: "That link didn’t work. In the Neddy app, tap Link this phone again."
            val token = json?.optString("token") ?: ""
            if (!token.startsWith("phn_")) return "Something went wrong linking this phone. In the Neddy app, tap Link this phone again."
            prefs.edit().putString("server", host).putString("token", token).apply()
        }
        refresh()
        return null
    }

    /** Fetches the watches and their keys again (after linking, when a watch says no, and now and then). */
    fun refresh(): Result {
        if (!signedIn) return Result.SIGNED_OUT
        val request = Request.Builder().url("https://$server/api/phone-link/watches").header("Authorization", "Bearer $token").build()
        val answer = runCatching { http.newCall(request).execute() }.getOrElse { return Result.TROUBLE }
        answer.use {
            // A 401 means this phone was removed in the Neddy app (or the account is gone): sign out. Anything else is trouble.
            if (it.code == 401) {
                signOut()
                return Result.SIGNED_OUT
            }
            if (!it.isSuccessful) return Result.TROUBLE
            val list = runCatching { JSONObject(it.body?.string() ?: "").getJSONArray("watches") }.getOrNull() ?: return Result.TROUBLE
            prefs.edit().putString("watches", list.toString()).putLong("fetchedAt", System.currentTimeMillis()).apply()
        }
        return Result.OK
    }

    val fetchedAt get() = prefs.getLong("fetchedAt", 0)

    /** Unlinks this phone from the account (as Unlink in the Neddy app does), then forgets everything here. */
    fun unlink() {
        if (signedIn) runCatching {
            val request = Request.Builder().url("https://$server/api/phone-link/unlink").header("Authorization", "Bearer $token")
                .post(ByteArray(0).toRequestBody(null)).build()
            http.newCall(request).execute().close()
        }
        signOut()
    }

    fun signOut() {
        prefs.edit().clear().apply()
    }
}
