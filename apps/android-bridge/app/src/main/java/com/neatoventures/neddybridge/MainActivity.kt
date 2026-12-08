package com.neatoventures.neddybridge

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.graphics.drawable.RippleDrawable
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * The app's one screen: how the link is doing, and the two things Android needs from the person (Nearby devices, and
 * leaving the app alone in the background). There is nothing to pair: the Neddy app's Link this phone opens this app with a
 * one-time link (neddylink://claim), which signs it in to the person's account, and the watch is found by itself from then on.
 * Built in code, so there is no layout to keep in step.
 */
class MainActivity : Activity() {
    private lateinit var errorLine: TextView
    private lateinit var watchLine: TextView
    private lateinit var neddyLine: TextView
    private lateinit var statusCard: View
    private lateinit var howTo: View
    private lateinit var allow: Button
    private lateinit var oldPairing: View
    private lateinit var battery: Button
    private lateinit var batteryNote: View
    private lateinit var pause: Button
    private lateinit var signOut: Button
    private val teal = Color.rgb(15, 110, 120)
    private val danger = Color.rgb(179, 38, 30)
    /** A link opened before Nearby devices was allowed: used once the answer comes. */
    private var claimWaiting: Pair<String, String>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(28))
            // Android 15 draws apps edge to edge: keep the words clear of the status bar, the camera and the navigation bar.
            setOnApplyWindowInsetsListener { v, insets ->
                @Suppress("DEPRECATION")
                v.setPadding(dp(20) + insets.systemWindowInsetLeft, dp(20) + insets.systemWindowInsetTop, dp(20) + insets.systemWindowInsetRight, dp(28) + insets.systemWindowInsetBottom)
                insets
            }
        }
        column.addView(text("Neddy watch link", 26f, bold = true))
        column.addView(text("Lets your Neddy watch talk to Neddy through this phone’s internet, so it works without Wi-Fi. Keep the phone close (about 10 metres) with Bluetooth on.", 16f, muted = true), gap(8))
        errorLine = text("", 16f).apply { setTextColor(danger) }
        column.addView(errorLine, gap(16))
        watchLine = text("", 18f, bold = true)
        neddyLine = text("", 16f)
        statusCard = card(watchLine, neddyLine)
        column.addView(statusCard, gap(20))
        howTo = card(
            text("Link this phone to your Neddy account", 18f, bold = true),
            text("1. On this phone, open the Neddy app.\n2. Go to You › Account › Your devices and tap Link this phone, then Open the watch link app.\n3. This app opens and links itself, then asks for Nearby devices and to run in the background: say yes to both. No codes, and nothing to do on the watch.", 16f),
            text("Using Neddy on a computer? Tap Link a phone there and point this phone’s camera at the code it shows.", 14f, muted = true),
        )
        column.addView(howTo, gap(20))
        // Android kept the old Bluetooth pairing with the watch (from before December 2026): it has to be forgotten in Settings.
        oldPairing = card(
            text("Forget the old pairing", 18f, bold = true).apply { setTextColor(danger) },
            text("Android still remembers the watch from the old Bluetooth pairing, which can make a pairing box pop up. Tap below, tap the Neddy watch in the list (or its gear), then Forget or Unpair. Then come back here.", 16f),
            button("Open Bluetooth settings", primary = true) {
                runCatching { startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS)) }
            },
        )
        column.addView(oldPairing, gap(16))
        allow = button(if (Build.VERSION.SDK_INT >= 31) "Allow Nearby devices" else "Allow Location", primary = true) { askPermissions() }
        column.addView(allow, gap(16))
        battery = button("Let it run in the background") { askBattery() }
        column.addView(battery, gap(20))
        batteryNote = text("Some phones stop apps in the background to save battery, which would cut the watch off. This asks Android to leave the link running.", 14f, muted = true)
        column.addView(batteryNote, gap(8))
        pause = button("Turn the link off") { togglePause() }
        column.addView(pause, gap(20))
        signOut = button("Unlink this phone", danger = true) { confirmSignOut() }
        column.addView(signOut, gap(28))
        // On a tablet or turned sideways, the column stays a comfortable width in the middle.
        val holder = LinearLayout(this).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            addView(column, LinearLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(480)), LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        setContentView(ScrollView(this).apply { addView(holder) })
        handleLink(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleLink(intent)
    }

    /** neddylink://claim?c=<code>&s=<host>: sign in (Nearby devices is asked for first, so the watch can be found straight after). */
    private fun handleLink(intent: Intent?) {
        val uri = intent?.data ?: return
        if (uri.scheme != "neddylink" || uri.host != "claim") return
        val code = uri.getQueryParameter("c") ?: ""
        val host = uri.getQueryParameter("s") ?: ""
        setIntent(Intent(this, MainActivity::class.java)) // (a turn of the screen doesn't open the same link twice)
        if (hasPermissions()) startClaim(host, code)
        else {
            claimWaiting = host to code
            requestPermissions(needed().toTypedArray(), 1)
        }
    }

    private fun startClaim(host: String, code: String) {
        getSharedPreferences("link", MODE_PRIVATE).edit().putBoolean("on", true).apply()
        BridgeService.start(this, BridgeService.ACTION_CLAIM) {
            putExtra(BridgeService.EXTRA_HOST, host)
            putExtra(BridgeService.EXTRA_CODE, code)
        }
    }

    override fun onResume() {
        super.onResume()
        BridgeService.listener = { runOnUiThread { refresh() } }
        val prefs = getSharedPreferences("link", MODE_PRIVATE)
        if (Account(this).signedIn && prefs.getBoolean("on", true) && hasPermissions())
            BridgeService.start(this, BridgeService.ACTION_START)
        refresh()
    }

    override fun onPause() {
        BridgeService.listener = null
        super.onPause()
    }

    private fun refresh() {
        val s = BridgeService.status
        val prefs = getSharedPreferences("link", MODE_PRIVATE)
        val on = prefs.getBoolean("on", true)
        val signedIn = Account(this).signedIn
        errorLine.text = s.claimError
        errorLine.visibility = if (s.claimError.isBlank()) View.GONE else View.VISIBLE
        howTo.visibility = if (signedIn) View.GONE else View.VISIBLE
        oldPairing.visibility = if (s.oldPairing) View.VISIBLE else View.GONE
        val permitted = hasPermissions()
        allow.visibility = if (signedIn && !permitted) View.VISIBLE else View.GONE
        watchLine.text = when {
            !signedIn -> s.watch
            !permitted -> if (Build.VERSION.SDK_INT >= 31) "The app needs Nearby devices to find the watch." else "The app needs Location to find the watch (older Android uses it for Bluetooth). Keep Location turned on."
            !on -> "The link is off."
            else -> s.watch
        }
        neddyLine.text = if (signedIn && permitted && !on) "Turn it on to use the watch through this phone." else if (signedIn && permitted) s.neddy else ""
        neddyLine.visibility = if (neddyLine.text.isBlank()) View.GONE else View.VISIBLE
        statusCard.visibility = if (watchLine.text.isBlank()) View.GONE else View.VISIBLE
        watchLine.setTextColor(if (on && s.linked && s.online) teal else if ((on && s.problem) || (signedIn && !permitted)) danger else Color.rgb(30, 30, 30))
        pause.visibility = if (signedIn) View.VISIBLE else View.GONE
        pause.text = if (on) "Turn the link off" else "Turn the link on"
        signOut.visibility = if (signedIn) View.VISIBLE else View.GONE
        val power = getSystemService(PowerManager::class.java)
        val showBattery = signedIn && !power.isIgnoringBatteryOptimizations(packageName)
        battery.visibility = if (showBattery) View.VISIBLE else View.GONE
        batteryNote.visibility = battery.visibility
    }

    private fun togglePause() {
        val prefs = getSharedPreferences("link", MODE_PRIVATE)
        val on = !prefs.getBoolean("on", true)
        prefs.edit().putBoolean("on", on).apply()
        BridgeService.start(this, if (on) BridgeService.ACTION_START else BridgeService.ACTION_STOP)
        refresh()
    }

    // ---- Permissions: Nearby devices (Android 12+) or location (older), and notifications (Android 13+).
    private fun needed(): List<String> {
        val list = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= 31) {
            list += Manifest.permission.BLUETOOTH_SCAN
            list += Manifest.permission.BLUETOOTH_CONNECT
        } else {
            list += Manifest.permission.ACCESS_FINE_LOCATION
        }
        if (Build.VERSION.SDK_INT >= 33) list += Manifest.permission.POST_NOTIFICATIONS
        return list
    }

    private fun hasPermissions() = needed().all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun askPermissions() {
        if (hasPermissions()) return afterPermissions()
        requestPermissions(needed().toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        // The sign-in itself needs no permission: a link opened goes ahead whatever the answer, and the screen says what's missing.
        claimWaiting?.let { (host, code) -> startClaim(host, code) }
        claimWaiting = null
        val bluetooth = permissions.indices.filter { permissions[it] != Manifest.permission.POST_NOTIFICATIONS }
        if (bluetooth.all { results[it] == PackageManager.PERMISSION_GRANTED }) afterPermissions()
        else refresh()
    }

    private fun afterPermissions() {
        if (Account(this).signedIn) BridgeService.start(this, BridgeService.ACTION_START)
        refresh()
    }

    @Suppress("BatteryLife") // Keeping a watch connected all day is this app's whole job.
    private fun askBattery() {
        runCatching {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        }.onFailure { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
    }

    // ---- Small pieces of the layout.
    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun gap(top: Int) = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun text(words: String, size: Float, bold: Boolean = false, muted: Boolean = false) = TextView(this).apply {
        text = words
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(if (muted) Color.rgb(95, 99, 104) else Color.rgb(30, 30, 30))
        if (bold) typeface = Typeface.DEFAULT_BOLD
        setLineSpacing(0f, 1.15f)
    }

    private fun card(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(16), dp(16), dp(16))
        background = GradientDrawable().apply {
            cornerRadius = dp(16).toFloat()
            setColor(Color.rgb(240, 246, 246))
        }
        views.forEachIndexed { i, v -> addView(v, if (i == 0) gap(0) else gap(6)) }
    }

    // A danger button is quieter (text only, in red) and asks first.
    private fun button(label: String, primary: Boolean = false, danger: Boolean = false, onTap: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        minHeight = dp(52)
        gravity = Gravity.CENTER
        stateListAnimator = null
        val ink = if (danger) this@MainActivity.danger else teal
        setTextColor(if (primary) Color.WHITE else ink)
        val shape = GradientDrawable().apply {
            cornerRadius = dp(26).toFloat()
            when {
                primary -> setColor(teal)
                danger -> setColor(Color.TRANSPARENT)
                else -> {
                    setColor(Color.WHITE)
                    setStroke(dp(2), teal)
                }
            }
        }
        val mask = GradientDrawable().apply {
            cornerRadius = dp(26).toFloat()
            setColor(Color.WHITE)
        }
        // Pressed and focused show as a ripple, as everywhere else on Android.
        val press = if (primary) Color.argb(0x40, 255, 255, 255) else Color.argb(0x33, Color.red(ink), Color.green(ink), Color.blue(ink))
        background = RippleDrawable(ColorStateList.valueOf(press), shape, mask)
        setOnClickListener { onTap() }
    }

    private fun confirmSignOut() {
        AlertDialog.Builder(this)
            .setTitle("Unlink this phone?")
            .setMessage("The watch stops talking through this phone, and the phone is removed from your Neddy account. To use it again, tap Link this phone in the Neddy app (You › Account › Your devices).")
            .setPositiveButton("Unlink") { _, _ -> BridgeService.start(this, BridgeService.ACTION_SIGN_OUT) }
            .setNegativeButton("Keep it", null)
            .show()
    }
}
