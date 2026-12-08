package com.neatoventures.neddybridge

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.ParcelUuid
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Holds the Bluetooth link to the watch and the websocket to Neddy, and copies between them (docs/WATCH-BLUETOOTH-PLAN.md,
 * "Version 2"). There is no Bluetooth pairing: this phone is signed in to the person's Neddy account (Account), which gives
 * it each watch's link key; the watch and the app prove to each other they hold it, then encrypt everything (Secure). So the
 * watch is found again by itself whenever it's near, and nothing here ever needs wiping: a key that doesn't work is fetched
 * again. The watch hands over its own device token inside the encrypted link, and this opens the same websocket the watch
 * opens on Wi-Fi, so the server sees the watch exactly as usual. Audio is ADPCM on Bluetooth and 16-bit PCM to the server.
 * Everything runs on one thread (`work`), so the Bluetooth, websocket and timer callbacks never race each other.
 */
@SuppressLint("MissingPermission") // The activity asks for Nearby devices before starting this; without it, calls fail and the status says so.
class BridgeService : Service() {
    companion object {
        val SERVICE: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000021")
        val TO_PHONE: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000022")
        val TO_WATCH: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000023")
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        const val ACTION_START = "start"
        const val ACTION_CLAIM = "claim"
        const val ACTION_SIGN_OUT = "signout"
        const val ACTION_STOP = "stop"
        const val EXTRA_HOST = "host"
        const val EXTRA_CODE = "code"
        const val APP_VERSION = "0.2.0"
        private const val CHANNEL = "link"
        private const val NOTE_ID = 1
        private const val MAX_QUEUE = 150 // packets waiting for the watch (about three seconds of sound); more and the oldest sound goes

        /** What the screen shows; set on the service's thread, read by the activity. */
        @Volatile var status: Status = Status()
        @Volatile var listener: (() -> Unit)? = null

        fun start(context: Context, action: String, extras: Intent.() -> Unit = {}) {
            val intent = Intent(context, BridgeService::class.java).setAction(action).apply(extras)
            context.startForegroundService(intent)
        }
    }

    /** One line each for the watch and for Neddy, in words. */
    data class Status(
        val watch: String = "",
        val neddy: String = "",
        val watchName: String = "",
        val linked: Boolean = false,
        val online: Boolean = false,
        /** The watch line is a problem the person can fix (shown in red). */
        val problem: Boolean = false,
        /** Android still remembers the old Bluetooth pairing with the watch: the screen asks to forget it in Settings. */
        val oldPairing: Boolean = false,
        /** Words for a link that was just opened and didn't work (shown above everything until the next one). */
        val claimError: String = "",
    )

    private val thread = HandlerThread("neddy-link").apply { start() }
    private val work = Handler(thread.looper)
    private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
    private val prefs by lazy { getSharedPreferences("link", MODE_PRIVATE) }
    private val account by lazy { Account(this) }
    /** Talking to Neddy's server happens here, never on the Bluetooth thread (`work`); the answer comes back to `work`. */
    private val net = java.util.concurrent.Executors.newSingleThreadExecutor()
    private fun refreshThen(after: (Account.Result) -> Unit) {
        net.execute {
            val result = account.refresh()
            work.post { after(result) }
        }
    }
    private fun removedHere() {
        stopScan()
        gatt?.disconnect()
        show(Status(watch = REMOVED_WORDS, problem = true))
    }

    private var gatt: BluetoothGatt? = null
    private var toWatch: BluetoothGattCharacteristic? = null
    private var room = 20 // bytes one packet may carry (MTU - 3); grows once the watch agrees a bigger MTU
    private val queue = ArrayDeque<ByteArray>()
    private var writing = false
    private var splitter = Link.Splitter()
    private var joiner = Link.Joiner()
    private val encoder = LinkAdpcm.Encoder()
    private val pcmWaiting = ShortArray(LinkAdpcm.BLOCK_SAMPLES)
    private var pcmFilled = 0
    private var oddByte: Int = -1

    private var server = ""
    private var token = ""
    private var socket: WebSocket? = null
    private var socketTries = 0
    private var scanning = false
    private var stopping = false
    /** A 401 is only believed when a second try a minute later gets one too (a moment's trouble on the server isn't "removed"). */
    private var refusedOnce = false

    /** This connection's handshake and encryption, once the watch has said hello and is one of this account's. */
    private var secure: Secure? = null
    private var connectedWatch: Account.Watch? = null
    private var linked = false
    /** "no" from the watch in a row (keys fetched again after each): after a few, the screen says what to check. */
    private var refusals = 0
    /** Watches nearby that aren't on this account (someone else's), left alone for a while. */
    private val notMine = HashMap<String, Long>()

    // Bluetooth turned off and on again: the old connection is gone, so a new one is made.
    private val bluetoothState = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1)) {
                BluetoothAdapter.STATE_OFF -> work.post {
                    stopScan()
                    gatt?.close()
                    gatt = null
                    lostWatch("Bluetooth is off. Turn it on and the link comes back by itself.", problem = true)
                }
                BluetoothAdapter.STATE_ON -> work.post { connect() }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        registerReceiver(bluetoothState, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        foreground("Starting…")
        when (intent?.action ?: ACTION_START) {
            ACTION_CLAIM -> {
                val host = intent?.getStringExtra(EXTRA_HOST) ?: ""
                val code = intent?.getStringExtra(EXTRA_CODE) ?: ""
                work.post { claim(host, code) }
            }
            ACTION_SIGN_OUT -> work.post { signOut() }
            ACTION_STOP -> work.post { stopAll() }
            else -> work.post { stopping = false; connect() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopping = true
        runCatching { unregisterReceiver(bluetoothState) }
        work.post {
            stopScan()
            socket?.close(1000, "app stopped")
            gatt?.close()
        }
        thread.quitSafely()
        net.shutdown()
        super.onDestroy()
    }

    // ---- What the screen and the notification say.
    private fun show(next: Status) {
        status = next
        foreground(listOf(next.watch, next.neddy).filter { it.isNotBlank() }.joinToString(" ").ifBlank { "Neddy watch link" })
        listener?.invoke()
    }

    private fun foreground(text: String) {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Watch link", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val note: Notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_link)
            .setContentTitle(if (status.linked && status.online) "Neddy watch connected" else "Neddy watch link")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        else startForeground(NOTE_ID, note)
    }

    private fun waitingWords(name: String) =
        "Waiting for ${name.ifBlank { "your watch" }}. It connects to this phone by itself when it has no Wi-Fi, so this is normal while it’s on Wi-Fi."

    // ---- Signing in (a link from the Neddy app) and out.
    private fun claim(host: String, code: String) {
        show(status.copy(watch = "Linking this phone to your Neddy account…", claimError = "", problem = false))
        // The phone's own name (as in its Settings), so a Samsung shows as "Sam’s Galaxy", not "SM-S918B".
        val phoneName = runCatching { android.provider.Settings.Global.getString(contentResolver, android.provider.Settings.Global.DEVICE_NAME) }.getOrNull()
        net.execute {
            val error = account.claim(host, code, phoneName?.takeIf { it.isNotBlank() } ?: Build.MODEL ?: "Android phone")
            work.post { claimed(error) }
        }
    }

    private fun claimed(error: String?) {
        if (error != null) {
            show(status.copy(watch = if (account.signedIn) status.watch else "", claimError = error, problem = !account.signedIn))
            if (account.signedIn) connect()
            return
        }
        prefs.edit().putBoolean("on", true).apply()
        refusals = 0
        gatt?.close()
        gatt = null
        connect()
    }

    private fun signOut() {
        sendControl(JSONObject().put("c", "forget")) // ends this connection on the watch; nothing is paired, so nothing else to undo
        work.postDelayed({
            stopScan()
            socket?.close(1000, "signed out")
            socket = null
            gatt?.close()
            gatt = null
            linked = false
            secure = null
            token = ""
            net.execute { account.unlink() }
            prefs.edit().remove("addr").remove("name").apply()
            show(Status())
        }, 300)
    }

    // ---- Finding and connecting the watch. Nothing to set up: any watch on this person's account that's near and has no
    // Wi-Fi is found. The last one that linked is tried first by its address (Android keeps trying in the background); a
    // look around every few minutes finds a different one (a new watch, or another of theirs).
    private fun adapter() = getSystemService(BluetoothManager::class.java)?.adapter

    /** Once, after updating from the version that paired over Bluetooth: forget those pairings, or Android shows a pairing box. */
    private fun forgetOldPairing() {
        if (prefs.getBoolean("v2", false)) return
        val old = prefs.getString("watch", null)
        val devices = runCatching { adapter()?.bondedDevices?.toList() }.getOrNull() ?: emptyList()
        val mine = devices.filter { d -> d.address == old || (runCatching { d.name }.getOrNull() ?: "").startsWith("Neddy") }
        for (d in mine) runCatching { d.javaClass.getMethod("removeBond").invoke(d) }
        // Android may refuse that without saying so, and a pairing it still remembers brings back the pairing box. Look again in a
        // moment (forgetting takes a little while): if it's still there, the screen says how to forget it in Settings.
        work.postDelayed({
            val still = mine.any { d -> runCatching { d.bondState == BluetoothDevice.BOND_BONDED }.getOrDefault(false) }
            if (still) show(status.copy(oldPairing = true))
            else {
                prefs.edit().remove("watch").remove("name").putBoolean("v2", true).apply()
                if (status.oldPairing) show(status.copy(oldPairing = false))
            }
        }, 3_000)
    }

    private fun connect() {
        if (stopping) return
        forgetOldPairing()
        if (!account.signedIn) {
            show(Status(claimError = status.claimError))
            return
        }
        // Keys now and then (a watch added to the account, a phone removed in the app), and when there are none yet.
        if (!refreshedOnStart || account.watches.isEmpty() || System.currentTimeMillis() - account.fetchedAt > 12 * 3_600_000L) {
            if (refreshing) return
            refreshing = true
            refreshThen { result ->
                refreshing = false
                refreshedOnStart = true
                if (result == Account.Result.SIGNED_OUT) removedHere() else if (account.watches.isNotEmpty() || result == Account.Result.OK) connect()
                else work.postDelayed({ connect() }, 60_000) // no keys yet and Neddy can't be reached: try again in a minute
            }
            return
        }
        if (account.watches.isEmpty()) {
            show(status.copy(watch = "There’s no watch on your Neddy account yet. Pair the watch with Neddy first (it shows a code to type in the Neddy app).", linked = false, problem = true))
            work.postDelayed({ if (gatt == null) connect() }, 10 * 60_000L)
            return
        }
        val adapter = adapter()
        if (adapter == null || !adapter.isEnabled) {
            show(status.copy(watch = "Bluetooth is off. Turn it on and the link comes back by itself.", linked = false, problem = true))
            work.postDelayed({ connect() }, 15_000)
            return
        }
        if (gatt != null) return
        val name = prefs.getString("name", null) ?: account.watches.first().name
        if (refusals < 3) show(status.copy(watch = waitingWords(name), watchName = name, linked = false, problem = false))
        val address = prefs.getString("addr", null)
        if (address != null) {
            // autoConnect: Android keeps trying in the background and connects when the watch comes into range.
            gatt = adapter.getRemoteDevice(address).connectGatt(this, true, callback, BluetoothDevice.TRANSPORT_LE)
            scheduleLook()
        } else startScan()
    }

    private var refreshing = false
    private var refreshedOnStart = false

    /** A short look around every 5 minutes while nothing is connected, for a watch that isn't the one remembered. */
    private val look = Runnable { if (!linked && !stopping && account.signedIn) startScan(20_000) }
    private fun scheduleLook() {
        work.removeCallbacks(look)
        work.postDelayed(look, 5 * 60_000L)
    }

    private fun startScan(forMs: Long = 0) {
        val scanner = adapter()?.bluetoothLeScanner ?: return
        if (scanning) return
        scanning = true
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build()
        // Low power: the filter runs in the Bluetooth chip, so looking all the time costs little.
        val settings = ScanSettings.Builder().setScanMode(if (forMs > 0) ScanSettings.SCAN_MODE_BALANCED else ScanSettings.SCAN_MODE_LOW_POWER).build()
        runCatching { scanner.startScan(listOf(filter), settings, scan) }.onFailure { scanning = false }
        if (forMs > 0) work.postDelayed({ if (scanning) { stopScan(); scheduleLook() } }, forMs)
    }

    private fun stopScan() {
        if (!scanning) return
        scanning = false
        runCatching { adapter()?.bluetoothLeScanner?.stopScan(scan) }
    }

    private val scan = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            work.post {
                if (!scanning || linked) return@post
                val device = result.device
                val ignoredUntil = notMine[device.address] ?: 0
                if (System.currentTimeMillis() < ignoredUntil) return@post
                // The remembered watch is already being waited for by its address; a different one is tried directly.
                if (gatt?.device?.address == device.address) return@post
                stopScan()
                gatt?.close()
                gatt = device.connectGatt(this@BridgeService, false, callback, BluetoothDevice.TRANSPORT_LE)
            }
        }

        override fun onScanFailed(errorCode: Int) {
            work.post {
                scanning = false
                work.postDelayed({ if (!linked) connectAgain() }, 30_000)
            }
        }
    }

    private fun stopAll() {
        stopping = true
        stopScan()
        socket?.close(1000, "stopped")
        gatt?.close()
        gatt = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** After a connection ends: wait for the remembered watch again (or look around), after `delay`. */
    private fun connectAgain(delay: Long = 2_000) {
        work.postDelayed({ if (!stopping && gatt == null && !scanning) connect() }, delay)
    }

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, statusCode: Int, newState: Int) {
            work.post {
                if (g != gatt) {
                    g.close()
                    return@post
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    // A fresh link: no handshake yet, nothing carried over from the last connection.
                    linked = false
                    secure = null
                    connectedWatch = null
                    splitter = Link.Splitter()
                    joiner = Link.Joiner()
                    queue.clear()
                    writing = false
                    // Standing by costs little; the fast setting is only for while the phone carries Neddy's sound (openSocket).
                    g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)
                    g.setPreferredPhy(BluetoothDevice.PHY_LE_2M_MASK, BluetoothDevice.PHY_LE_2M_MASK, BluetoothDevice.PHY_OPTION_NO_PREFERRED)
                    if (!g.requestMtu(517)) g.discoverServices()
                    // The watch says hello at once; one that doesn't (old software, something else) is let go.
                    work.postDelayed(helloLate, 12_000)
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    work.removeCallbacks(helloLate)
                    g.close()
                    gatt = null
                    val wasLinked = linked
                    linked = false
                    secure = null
                    if (wasLinked || status.linked)
                        lostWatch(if (watchAsleep) ASLEEP_WORDS else "The watch went out of reach or restarted. It connects again by itself when it’s close and has no Wi-Fi.")
                    connectAgain(nextWait)
                    nextWait = 2_000
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, statusCode: Int) {
            work.post {
                room = (mtu - 3).coerceIn(20, 512)
                g.discoverServices()
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, statusCode: Int) {
            work.post {
                val service = g.getService(SERVICE)
                val toPhone = service?.getCharacteristic(TO_PHONE)
                toWatch = service?.getCharacteristic(TO_WATCH)
                if (toPhone == null || toWatch == null) {
                    g.disconnect()
                    return@post
                }
                g.setCharacteristicNotification(toPhone, true)
                val cccd = toPhone.getDescriptor(CCCD)
                if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                else @Suppress("DEPRECATION") run {
                    cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    g.writeDescriptor(cccd)
                }
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, statusCode: Int) {
            work.post { if (statusCode != BluetoothGatt.GATT_SUCCESS) g.disconnect() } // (no security here: only ordinary Bluetooth trouble)
        }

        @Deprecated("Android 12 and older")
        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            @Suppress("DEPRECATION") val value = characteristic.value ?: return
            work.post { fromWatch(value.copyOf()) }
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
            work.post { fromWatch(value) }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, statusCode: Int) {
            work.post {
                writing = false
                pump()
            }
        }
    }

    private val helloLate = Runnable { if (!linked) gatt?.disconnect() }
    /** How long to wait before the next try once this connection ends (longer after the watch said no). */
    private var nextWait = 2_000L

    // The watch said it's going to sleep (its screen has been dark a minute; battery saver): its Bluetooth goes off until it's woken.
    private var watchAsleep = false
    private val REMOVED_WORDS = "This phone was removed from your Neddy account. To use it again, open the Neddy app: You › Account › Your devices › Link this phone."
    private val ASLEEP_WORDS = "The watch is asleep to save its battery. Press its small button (BOOT on the 2.06) to wake it, and it connects to this phone again by itself."

    private fun lostWatch(words: String, problem: Boolean = false) {
        queue.clear()
        writing = false
        socket?.close(1000, "watch out of reach")
        socket = null
        token = ""
        show(status.copy(watch = words, neddy = "", linked = false, online = false, problem = problem))
    }

    // ---- The handshake (Secure): the watch's hello, this phone's proof, the watch's ok.
    private fun handshake(message: JSONObject) {
        val g = gatt ?: return
        when (message.optString("c")) {
            "hi" -> {
                val id = message.optString("id")
                val nw = message.optString("n")
                val known = account.watchFor(id)
                if (known != null) {
                    answer(g, known, nw)
                    // A quick check on each new connection (at most once a minute): a phone unlinked in the Neddy app finds out at once.
                    if (System.currentTimeMillis() - account.fetchedAt > 60_000)
                        refreshThen { result -> if (result == Account.Result.SIGNED_OUT) removedHere() }
                    return
                }
                if (id.isBlank()) return notOurs(g, "") // a watch that hasn't had its key from Neddy yet
                // Not a watch this phone knows: fetch the account's watches (one added, or a key that changed) and look again.
                refreshThen { result ->
                    if (g != gatt) return@refreshThen
                    if (result == Account.Result.SIGNED_OUT) return@refreshThen removedHere()
                    val watch = account.watchFor(id)
                    if (watch != null) answer(g, watch, nw) else notOurs(g, message.optString("name"))
                }
            }
            "ok" -> {
                val s = secure ?: return
                if (!s.check(message.optString("m"))) return refused(g)
                work.removeCallbacks(helloLate)
                linked = true
                refusals = 0
                val watch = connectedWatch
                val name = watch?.name?.ifBlank { null } ?: "your watch"
                prefs.edit().putString("addr", g.device.address).putString("name", name).apply()
                work.removeCallbacks(look)
                show(status.copy(watch = "Linked to $name.", neddy = "Standing by: the watch talks through this phone when it has no Wi-Fi.", watchName = name, linked = true, problem = false, claimError = ""))
                sendControl(JSONObject().put("c", "phone").put("app", APP_VERSION))
            }
            "no" -> refused(g)
        }
    }

    private fun answer(g: BluetoothGatt, watch: Account.Watch, nw: String) {
        val s = Secure(watch.key)
        val (np, mac) = s.answer(nw) ?: run { g.disconnect(); return }
        secure = s
        connectedWatch = watch
        sendRaw('C', JSONObject().put("c", "auth").put("n", np).put("m", mac).toString().toByteArray(Charsets.UTF_8))
    }

    /**
     * A watch that isn't on this phone's account (someone else's, or theirs on another account): left alone for 10 minutes. A phone
     * that has never linked says so, since it's most likely their own watch on another account.
     */
    private fun notOurs(g: BluetoothGatt, name: String) {
        notMine[g.device.address] = System.currentTimeMillis() + 10 * 60_000L
        if (prefs.getString("addr", null) == g.device.address) prefs.edit().remove("addr").apply()
        if (prefs.getString("name", null) == null && name.isNotBlank())
            show(status.copy(watch = "A Neddy watch nearby (“$name”) isn’t on the Neddy account this phone is linked to. If it’s yours, link this phone from the Neddy account that watch is paired with.", linked = false, problem = true))
        g.disconnect()
    }

    /** The watch didn't accept this phone's key (or this phone didn't accept the watch's): fetch the keys again and retry. */
    private fun refused(g: BluetoothGatt) {
        refusals++
        refreshThen { result -> if (result == Account.Result.SIGNED_OUT) removedHere() }
        if (refusals >= 3)
            show(status.copy(watch = "The watch didn’t recognise this phone. Connect the watch to Wi-Fi once so Neddy can tell it about this phone, and check the watch and this phone use the same Neddy account. This phone keeps trying.", linked = false, problem = true))
        nextWait = when {
            refusals <= 1 -> 2_000L
            refusals == 2 -> 30_000L
            refusals == 3 -> 2 * 60_000L
            else -> 10 * 60_000L
        }
        g.disconnect()
    }

    // ---- From the watch.
    private fun fromWatch(packet: ByteArray) {
        val (type, message) = joiner.feed(packet) ?: return
        when {
            type == 'C' && !linked -> runCatching { JSONObject(String(message, Charsets.UTF_8)) }.getOrNull()?.let { handshake(it) }
            type == 'E' && linked -> secure?.open(message)?.let { (inner, body) -> fromWatchOpened(inner, body) }
        }
    }

    private fun fromWatchOpened(type: Char, message: ByteArray) {
        when (type) {
            'C' -> runCatching { JSONObject(String(message, Charsets.UTF_8)) }.getOrNull()?.let { control(it) }
            'T' -> socket?.send(String(message, Charsets.UTF_8))
            'A' -> LinkAdpcm.decode(message)?.let { pcm ->
                val bytes = ByteBuffer.allocate(pcm.size * 2).order(ByteOrder.LITTLE_ENDIAN)
                bytes.asShortBuffer().put(pcm)
                socket?.send(bytes.array().toByteString())
            }
        }
    }

    private fun control(message: JSONObject) {
        when (message.optString("c")) {
            "hello" -> {
                val host = message.optString("server")
                // Only a plain host name: the token is never sent anywhere a watch message could point it.
                if (Account.HOST.matches(host)) server = host
            }
            "token" -> {
                watchAsleep = false
                token = message.optString("t")
                if (token.isNotBlank() && server.isNotBlank()) openSocket()
            }
            "bye" -> {
                // The watch is back on Wi-Fi (or, with "why":"asleep", going to sleep with its screen dark): it talks to Neddy itself
                // now. Forget the token, so no retry takes the connection back.
                watchAsleep = message.optString("why") == "asleep"
                token = ""
                socketTries = 0
                gatt?.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)
                socket?.close(1000, "watch on wifi")
                socket = null
                show(status.copy(neddy = if (watchAsleep) ASLEEP_WORDS else "The watch is on Wi-Fi. It switches to this phone when there’s none.", online = false))
            }
        }
    }

    // ---- To the watch: packets wait their turn (Android takes one Bluetooth write at a time). Everything is encrypted; only
    // the handshake goes as it is (sendRaw).
    private fun sendToWatch(type: Char, message: ByteArray) {
        if (!linked) return
        val sealed = secure?.seal(type, message) ?: return
        if (sealed.size > Link.MAX_MESSAGE) return // (nothing Neddy sends is this long; a split would refuse it)
        val packets = splitter.split('E', sealed, room)
        if (type == 'A' && queue.size + packets.size > MAX_QUEUE) return // the watch is behind: skip this bit of sound rather than lag
        queue.addAll(packets)
        pump()
    }

    private fun sendRaw(type: Char, message: ByteArray) {
        queue.addAll(splitter.split(type, message, room))
        pump()
    }

    private fun sendControl(json: JSONObject) = sendToWatch('C', json.toString().toByteArray(Charsets.UTF_8))

    private fun pump() {
        if (writing) return
        val g = gatt ?: return
        val characteristic = toWatch ?: return
        val packet = queue.poll() ?: return
        writing = true
        val ok = if (Build.VERSION.SDK_INT >= 33) {
            g.writeCharacteristic(characteristic, packet, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) == BluetoothStatusCodes.SUCCESS
        } else {
            @Suppress("DEPRECATION")
            characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
            @Suppress("DEPRECATION")
            characteristic.value = packet
            @Suppress("DEPRECATION")
            g.writeCharacteristic(characteristic)
        }
        if (!ok) {
            // Busy: try this packet again in a moment.
            writing = false
            queue.addFirst(packet)
            work.postDelayed({ pump() }, 5)
        }
    }

    // ---- Neddy's websocket, opened with the watch's own token.
    private fun openSocket() {
        socket?.close(1000, "reopening")
        show(status.copy(neddy = "Connecting to Neddy…"))
        gatt?.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
        val request = Request.Builder()
            .url("wss://$server/api/device/audio")
            .header("Authorization", "Bearer $token")
            .build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                work.post {
                    if (webSocket != socket) {
                        webSocket.close(1000, "stale") // opened after the watch took over: let go at once
                        return@post
                    }
                    socketTries = 0
                    refusedOnce = false
                    show(status.copy(neddy = "Connected to Neddy.", online = true, problem = false))
                    sendControl(JSONObject().put("c", "server").put("up", true))
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                work.post { if (webSocket == socket) sendToWatch('T', text.toByteArray(Charsets.UTF_8)) }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                work.post { if (webSocket == socket) audioToWatch(bytes.toByteArray()) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                work.post { if (webSocket == socket) socketLost(response?.code) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                work.post { if (webSocket == socket) socketLost(null, code) }
            }
        })
    }

    private fun socketLost(httpCode: Int?, closeCode: Int? = null) {
        socket = null
        gatt?.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)
        if (closeCode == 4000) {
            // The server replaced this connection with the watch's own (it's back on Wi-Fi): stand by, don't take it back.
            token = ""
            sendControl(JSONObject().put("c", "server").put("up", false))
            show(status.copy(neddy = "The watch is on Wi-Fi. It switches to this phone when there’s none.", online = false))
            return
        }
        if ((httpCode == 401 && !refusedOnce) && closeCode != 4403) {
            // Maybe only a moment's trouble on the server: try once more in a minute before believing it.
            refusedOnce = true
            sendControl(JSONObject().put("c", "server").put("up", false))
            show(status.copy(neddy = "Neddy didn’t answer properly. Trying again in a minute.", online = false))
            work.postDelayed({ if (socket == null && linked && token.isNotBlank()) openSocket() }, 60_000)
            return
        }
        if (httpCode == 401 || closeCode == 4403) {
            refusedOnce = false
            // Neddy doesn't know this watch any more (removed in the app): say so on both, and don't keep knocking.
            token = ""
            sendControl(JSONObject().put("c", "server").put("up", false).put("refused", true))
            show(status.copy(neddy = "Neddy doesn’t know this watch any more. The watch shows how to pair it again.", online = false, problem = true))
            return
        }
        sendControl(JSONObject().put("c", "server").put("up", false))
        refusedOnce = false
        if (stopping || !linked) return
        socketTries++
        val wait = minOf(30_000L, 1_000L shl minOf(socketTries, 5))
        show(status.copy(neddy = "Can’t reach Neddy (is the phone online?). Trying again in ${wait / 1000} s.", online = false))
        work.postDelayed({ if (socket == null && linked && token.isNotBlank()) openSocket() }, wait)
    }

    // Neddy's voice arrives as 16-bit sound in pieces of any size; it goes to the watch in 20 ms blocks.
    private val flush = Runnable {
        if (pcmFilled > 0) {
            java.util.Arrays.fill(pcmWaiting, pcmFilled, LinkAdpcm.BLOCK_SAMPLES, 0)
            pcmFilled = LinkAdpcm.BLOCK_SAMPLES
            sendBlock()
        }
    }

    private fun audioToWatch(bytes: ByteArray) {
        work.removeCallbacks(flush)
        var i = 0
        if (oddByte >= 0 && bytes.isNotEmpty()) {
            addSample(((bytes[0].toInt() and 0xFF) shl 8 or oddByte).toShort())
            oddByte = -1
            i = 1
        }
        while (i + 1 < bytes.size) {
            addSample(((bytes[i].toInt() and 0xFF) or (bytes[i + 1].toInt() shl 8)).toShort())
            i += 2
        }
        if (i < bytes.size) oddByte = bytes[i].toInt() and 0xFF
        work.postDelayed(flush, 120) // the end of an answer: send what's left, padded with silence
    }

    private fun addSample(sample: Short) {
        pcmWaiting[pcmFilled++] = sample
        if (pcmFilled == LinkAdpcm.BLOCK_SAMPLES) sendBlock()
    }

    private fun sendBlock() {
        sendToWatch('A', encoder.block(pcmWaiting))
        pcmFilled = 0
    }
}
