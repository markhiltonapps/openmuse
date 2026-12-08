package com.neatoventures.neddybridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After the phone restarts, or this app is updated, the link starts again by itself if this phone is signed in to a Neddy account. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val prefs = context.getSharedPreferences("link", Context.MODE_PRIVATE)
        if (Account(context).signedIn && prefs.getBoolean("on", true))
            runCatching { BridgeService.start(context, BridgeService.ACTION_START) }
    }
}
