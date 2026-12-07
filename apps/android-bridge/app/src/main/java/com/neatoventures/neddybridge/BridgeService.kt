package com.neatoventures.neddybridge

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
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
import android.bluetooth.BluetoothAdapter
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.content.Intent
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
 * Holds the Bluetooth link to the watch and the websocket to Neddy, and copies between them (docs/WATCH-BLUETOOTH-PLAN.md).
 * The watch hands over its own device token on the encrypted (bonded) link, and this opens the same websocket the watch
 * opens on Wi-Fi, so the server sees the watch exactly as usual. Audio is ADPCM on Bluetooth and 16-bit PCM to the server.
 * Everything runs on one thread (`work`), so the Bluetooth, websocket and timer callbacks never race each other.
 */
@SuppressLint("MissingPermission") // The activity asks for Nearby devices before starting this; without it, calls fail and the status says so.
class BridgeService : Service() {
    companion object {
        val SERVICE: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000001")
        val TO_PHONE: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000002")
        val TO_WATCH: UUID = UUID.fromString("4e656464-7900-4c69-6e6b-000000000003")
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        const val ACTION_START = "start"
        const val ACTION_FIND = "find"
        const val ACTION_FORGET = "forget"
        const val ACTION_STOP = "stop"
        private const val CHANNEL = "link"
        private const val NOTE_ID = 1
        private const val MAX_QUEUE = 150 // packets waiting for the watch (about three seconds of sound); more and the oldest sound goes

        /** What the screen shows; set on the service's thread, read by the activity. */
        @Volatile var status: Status = Status()
        @Volatile var listener: (() -> Unit)? = null

        fun start(context: Context, action: String) {
            val intent = Intent(context, BridgeService::class.java).setAction(action)
            context.startForegroundService(intent)
        }
    }

    /** One line each for the watch and for Neddy, in words. */
    data class Status(
        val watch: String = "No watch set up yet.",
        val neddy: String = "",
        val watchName: String = "",
        val linked: Boolean = false,
        val online: Boolean = false,
        /** The watch line is a problem the person can fix (shown in red). */
        val problem: Boolean = false,
    )

    private val thread = HandlerThread("neddy-link").apply { start() }
    private val work = Handler(thread.looper)
    private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
    private val prefs by lazy { getSharedPreferences("link", MODE_PRIVATE) }

    private var gatt: BluetoothGatt? = null
    private var toWatch: BluetoothGattCharacteristic? = null
    private var room = 20 // bytes one packet may carry (MTU - 3); grows once the watch agrees a bigger MTU
    private val queue = ArrayDeque<ByteArray>()
    private var writing = false
    private val splitter = Link.Splitter()
    private val joiner = Link.Joiner()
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
    /** A watch found by Find my watch, saved only once the link really works (a wrong code or a cancel leaves nothing behind). */
    private var pending: Pair<String, String>? = null
    /** Linking just failed (wrong code): the disconnect that follows keeps that message and doesn't reconnect. */
    private var linkFailed = false
    /** Connections in a row that ended before the link worked (a watch that forgot this phone): after 3, stop knocking. */
    private var failedConnects = 0
    /** A 401 is only believed when a second try a minute later gets one too (a moment's trouble on the server isn't "removed"). */
    private var refusedOnce = false
    /** This connection got as far as connected (a drop before that is only Bluetooth being Bluetooth, not the watch turning us away). */
    private var reachedConnected = false
    /** The encrypted link was refused on a saved watch (a strike, whatever the disconnect's own status says). */
    private var securityFailed = false

    // Bluetooth turned off and on again: the old connection is gone, so a new one is made.
    private val bluetoothState = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1)) {
                BluetoothAdapter.STATE_OFF -> work.post {
                    gatt?.close()
                    gatt = null
                    lostWatch("Bluetooth is off. Turn it on and the link comes back by itself.", problem = true)
                }
                BluetoothAdapter.STATE_ON -> work.post { connectSaved() }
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
            ACTION_FIND -> work.post { find() }
            ACTION_FORGET -> work.post { forget() }
            ACTION_STOP -> work.post { stopAll() }
            else -> work.post { connectSaved() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopping = true
        runCatching { unregisterReceiver(bluetoothState) }
        work.post {
            socket?.close(1000, "app stopped")
            gatt?.close()
        }
        thread.quitSafely()
        super.onDestroy()
    }

    // ---- What the screen and the notification say.
    private fun show(next: Status) {
        status = next
        foreground(listOf(next.watch, next.neddy).filter { it.isNotBlank() }.joinToString(" "))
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

    // ---- Finding and connecting the watch.
    private fun adapter() = getSystemService(BluetoothManager::class.java)?.adapter

    private fun connectSaved() {
        val address = prefs.getString("watch", null)
        if (address == null) {
            show(Status(watch = "No watch set up yet. Tap Find my watch."))
            return
        }
        val adapter = adapter()
        if (adapter == null || !adapter.isEnabled) {
            show(status.copy(watch = "Bluetooth is off. Turn it on and the link comes back by itself.", linked = false, problem = true))
            work.postDelayed({ connectSaved() }, 15_000)
            return
        }
        if (gatt != null) return
        show(status.copy(watch = "Waiting for ${prefs.getString("name", "your watch")}. The watch connects to this phone when it has no Wi-Fi, so this is normal while it’s on Wi-Fi.", watchName = prefs.getString("name", "") ?: "", problem = false))
        // autoConnect: Android keeps trying in the background and connects when the watch comes into range.
        gatt = adapter.getRemoteDevice(address).connectGatt(this, true, callback, BluetoothDevice.TRANSPORT_LE)
    }

    private fun find() {
        val scanner = adapter()?.bluetoothLeScanner
        if (scanner == null) {
            show(Status(watch = "Bluetooth is off or not allowed. Turn it on and allow Nearby devices.", problem = true))
            return
        }
        if (scanning) return
        gatt?.close()
        gatt = null
        scanning = true
        show(Status(watch = "Looking for your watch. On the watch, go to Info › Phone and tap LINK A PHONE."))
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        scanner.startScan(listOf(filter), settings, scan)
        work.postDelayed({
            if (scanning) {
                scanning = false
                scanner.stopScan(scan)
                show(Status(watch = if (Build.VERSION.SDK_INT >= 31) "No watch found. Make sure the watch says “Link a phone” and is close by, then tap Find my watch again." else "No watch found. Make sure the watch says “Link a phone”, it’s close by and Location is on (older Android needs it to find Bluetooth devices), then tap Find my watch again.", problem = true))
            }
        }, 30_000)
    }

    private val scan = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            work.post {
                if (!scanning) return@post
                scanning = false
                adapter()?.bluetoothLeScanner?.stopScan(this)
                val device = result.device
                pending = device.address to (device.name ?: "Neddy watch")
                show(Status(watch = "Found ${device.name ?: "a watch"}. Type the code the watch shows when your phone asks.", watchName = device.name ?: ""))
                gatt = device.connectGatt(this@BridgeService, false, callback, BluetoothDevice.TRANSPORT_LE)
            }
        }

        override fun onScanFailed(errorCode: Int) {
            work.post {
                scanning = false
                show(Status(watch = "Couldn’t look for the watch (Bluetooth error $errorCode). Turn Bluetooth off and on, then try again.", problem = true))
            }
        }
    }

    private fun forget() {
        sendControl(JSONObject().put("c", "forget")) // the watch forgets this phone too (if it's in reach)
        socket?.close(1000, "forgotten")
        socket = null
        failedConnects = 0
        refusedOnce = false
        linkFailed = false
        pending = null
        // A moment for the "forget" packet to leave before the connection closes.
        work.postDelayed({ forgetNow() }, 500)
    }

    private fun forgetNow() {
        val device = gatt?.device ?: prefs.getString("watch", null)?.let { adapter()?.getRemoteDevice(it) }
        device?.let { d -> runCatching { d.javaClass.getMethod("removeBond").invoke(d) } }
        gatt?.close()
        gatt = null
        token = ""
        prefs.edit().clear().apply()
        show(Status(watch = "Watch forgotten. Tap Find my watch to set one up."))
    }

    private fun stopAll() {
        stopping = true
        socket?.close(1000, "stopped")
        gatt?.close()
        gatt = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, statusCode: Int, newState: Int) {
            work.post {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    reachedConnected = true
                    // Standing by costs little; the fast setting is only for while the phone carries Neddy's sound (openSocket).
                    g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED)
                    g.setPreferredPhy(BluetoothDevice.PHY_LE_2M_MASK, BluetoothDevice.PHY_LE_2M_MASK, BluetoothDevice.PHY_OPTION_NO_PREFERRED)
                    if (!g.requestMtu(517)) g.discoverServices()
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    val wasPairing = pending != null || linkFailed
                    val wasLinked = status.linked
                    // Only a security ending counts as the watch turning this phone away: 19 (the watch hung up), 5/15 (no
                    // encryption), 6/61 (keys missing). 8 (out of range), 133, 62 and 34 are ordinary Bluetooth trouble.
                    val turnedAway = (reachedConnected && statusCode in setOf(19, 5, 6, 15, 61)) || securityFailed
                    securityFailed = false
                    reachedConnected = false
                    g.close()
                    if (gatt == g) gatt = null
                    if (wasPairing && !wasLinked) {
                        pending = null
                        if (!linkFailed) show(status.copy(watch = "The watch and phone didn’t link. Open LINK A PHONE on the watch, then tap Find my watch.", linked = false, problem = true))
                        linkFailed = false
                        return@post
                    }
                    if (!wasLinked && turnedAway && ++failedConnects >= 3) {
                        // The watch keeps turning this phone away: it was reset or linked to another phone. Stop, and say how to fix it.
                        runCatching { g.device.javaClass.getMethod("removeBond").invoke(g.device) }
                        prefs.edit().clear().apply()
                        failedConnects = 0
                        show(Status(watch = "The watch keeps turning this phone away. It may have been reset or linked to another phone. On the watch, open Info › Phone › LINK A PHONE, then tap Find my watch.", problem = true))
                        return@post
                    }
                    lostWatch(if (watchAsleep) ASLEEP_WORDS else "The watch went out of reach or restarted. It connects again by itself when it’s close and has no Wi-Fi.")
                    // A fresh connection that Android keeps trying in the background until the watch is near again.
                    work.postDelayed({ if (!stopping && gatt == null && !scanning) connectSaved() }, 2_000)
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
                    show(status.copy(watch = "This watch’s software can’t link to a phone yet. Update the watch’s software, then try again.", linked = false, problem = true))
                    return@post
                }
                g.setCharacteristicNotification(toPhone, true)
                val cccd = toPhone.getDescriptor(CCCD)
                // The descriptor needs an encrypted link, so this write is what makes the phone ask for the watch's code.
                if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                else @Suppress("DEPRECATION") run {
                    cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    g.writeDescriptor(cccd)
                }
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, statusCode: Int) {
            work.post {
                if (statusCode != BluetoothGatt.GATT_SUCCESS) {
                    // A saved watch refusing the encrypted link (5, 15, 137) is a strike; 133 and other Bluetooth trouble isn't.
                    if (pending == null && statusCode in setOf(5, 15, 137)) securityFailed = true
                    linkFailed = pending != null
                    pending = null
                    show(status.copy(watch = if (linkFailed) "The watch and phone didn’t link (was the code right?). Open LINK A PHONE on the watch, then tap Find my watch." else "The watch didn’t accept this phone. Open LINK A PHONE on the watch, then tap Find my watch.", linked = false, problem = true))
                    g.disconnect()
                    return@post
                }
                failedConnects = 0
                pending?.let { (address, name) ->
                    prefs.edit().putString("watch", address).putString("name", name).apply()
                    pending = null
                }
                show(status.copy(watch = "Linked to ${status.watchName.ifBlank { "the watch" }}.", neddy = "Standing by: the watch talks through this phone when it has no Wi-Fi.", linked = true, problem = false))
                sendControl(JSONObject().put("c", "phone").put("app", "0.1.0"))
            }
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

    // The watch said it's going to sleep (its screen has been dark a minute; battery saver): its Bluetooth goes off until it's woken.
    private var watchAsleep = false
    private val ASLEEP_WORDS = "The watch is asleep to save its battery. Press its small button (BOOT on the 2.06) to wake it, and it connects to this phone again by itself."

    private fun lostWatch(words: String, problem: Boolean = false) {
        queue.clear()
        writing = false
        socket?.close(1000, "watch out of reach")
        socket = null
        token = ""
        show(status.copy(watch = words, neddy = "", linked = false, online = false, problem = problem))
    }

    // ---- From the watch.
    private fun fromWatch(packet: ByteArray) {
        val (type, message) = joiner.feed(packet) ?: return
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
                if (Regex("^[a-z0-9.-]{3,253}$").matches(host)) server = host
                val name = message.optString("name")
                if (name.isNotBlank()) {
                    prefs.edit().putString("name", name).apply()
                    show(status.copy(watchName = name))
                }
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

    // ---- To the watch: packets wait their turn (Android takes one Bluetooth write at a time).
    private fun sendToWatch(type: Char, message: ByteArray) {
        if (!status.linked) return
        val packets = splitter.split(type, message, room)
        if (type == 'A' && queue.size + packets.size > MAX_QUEUE) return // the watch is behind: skip this bit of sound rather than lag
        queue.addAll(packets)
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
            work.postDelayed({ if (socket == null && status.linked && token.isNotBlank()) openSocket() }, 60_000)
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
        if (stopping || !status.linked) return
        socketTries++
        val wait = minOf(30_000L, 1_000L shl minOf(socketTries, 5))
        show(status.copy(neddy = "Can’t reach Neddy (is the phone online?). Trying again in ${wait / 1000} s.", online = false))
        work.postDelayed({ if (socket == null && status.linked && token.isNotBlank()) openSocket() }, wait)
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
