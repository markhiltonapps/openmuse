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
 * The app's one screen: how the link is doing, Find my watch, and the two things Android needs from the person
 * (Nearby devices, and leaving the app alone in the background). Built in code, so there is no layout to keep in step.
 */
class MainActivity : Activity() {
    private lateinit var watchLine: TextView
    private lateinit var neddyLine: TextView
    private lateinit var find: Button
    private lateinit var forget: Button
    private lateinit var battery: Button
    private lateinit var pause: Button
    private val teal = Color.rgb(15, 110, 120)
    private val danger = Color.rgb(179, 38, 30)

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
        watchLine = text("", 18f, bold = true)
        neddyLine = text("", 16f)
        column.addView(card(watchLine, neddyLine), gap(20))
        find = button("Find my watch", primary = true) { askThenFind() }
        column.addView(find, gap(16))
        column.addView(text("On the watch: press the big button (PWR on the 2.06), tap the i (Info), swipe up to Phone and tap LINK A PHONE. When your phone asks, type the six-digit code the watch shows.", 14f, muted = true), gap(8))
        battery = button("Let it run in the background") { askBattery() }
        column.addView(battery, gap(20))
        column.addView(text("Some phones stop apps in the background to save battery, which would cut the watch off. This asks Android to leave the link running.", 14f, muted = true), gap(8))
        pause = button("Turn the link off") { togglePause() }
        column.addView(pause, gap(20))
        forget = button("Forget this watch", danger = true) { confirmForget() }
        column.addView(forget, gap(28))
        // On a tablet or turned sideways, the column stays a comfortable width in the middle.
        val holder = LinearLayout(this).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            addView(column, LinearLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(480)), LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        setContentView(ScrollView(this).apply { addView(holder) })
    }

    override fun onResume() {
        super.onResume()
        BridgeService.listener = { runOnUiThread { refresh() } }
        val prefs = getSharedPreferences("link", MODE_PRIVATE)
        if (prefs.getString("watch", null) != null && prefs.getBoolean("on", true) && hasPermissions())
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
        watchLine.text = if (!on) "The link is off." else s.watch
        neddyLine.text = if (!on) "Turn it on to use the watch through this phone." else s.neddy
        neddyLine.visibility = if (neddyLine.text.isBlank()) View.GONE else View.VISIBLE
        watchLine.setTextColor(if (on && s.linked && s.online) teal else if (on && s.problem) danger else Color.rgb(30, 30, 30))
        val hasWatch = prefs.getString("watch", null) != null
        forget.visibility = if (hasWatch) View.VISIBLE else View.GONE
        pause.visibility = if (hasWatch) View.VISIBLE else View.GONE
        pause.text = if (on) "Turn the link off" else "Turn the link on"
        val power = getSystemService(PowerManager::class.java)
        battery.visibility = if (power.isIgnoringBatteryOptimizations(packageName)) View.GONE else View.VISIBLE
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

    private fun askThenFind() {
        if (hasPermissions()) return startFind()
        requestPermissions(needed().toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        val bluetooth = permissions.indices.filter { permissions[it] != Manifest.permission.POST_NOTIFICATIONS }
        if (bluetooth.all { results[it] == PackageManager.PERMISSION_GRANTED }) startFind()
        else {
            watchLine.text = if (Build.VERSION.SDK_INT >= 31)
                "The app needs Nearby devices to reach the watch. Allow it in Settings › Apps › Neddy watch link › Permissions."
            else
                "The app needs Location to find the watch (Android uses it for Bluetooth). Allow it in Settings › Apps › Neddy watch link › Permissions, and keep Location turned on."
            watchLine.setTextColor(danger)
        }
    }

    private fun startFind() {
        getSharedPreferences("link", MODE_PRIVATE).edit().putBoolean("on", true).apply()
        BridgeService.start(this, BridgeService.ACTION_FIND)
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

    private fun confirmForget() {
        AlertDialog.Builder(this)
            .setTitle("Forget this watch?")
            .setMessage("The watch can’t talk through this phone until you link it again (on the watch: Info, Phone, LINK A PHONE).")
            .setPositiveButton("Forget it") { _, _ -> BridgeService.start(this, BridgeService.ACTION_FORGET) }
            .setNegativeButton("Keep it", null)
            .show()
    }
}
