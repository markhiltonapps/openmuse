package com.neatoventures.neddybridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After the phone restarts, the link starts again by itself if a watch was set up. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val prefs = context.getSharedPreferences("link", Context.MODE_PRIVATE)
        if (prefs.getString("watch", null) != null && prefs.getBoolean("on", true))
            runCatching { BridgeService.start(context, BridgeService.ACTION_START) }
    }
}
