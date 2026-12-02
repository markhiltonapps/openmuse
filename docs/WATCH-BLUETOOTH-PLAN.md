# The watch talks to Neddy through the phone (Bluetooth bridge)

Status: **building** (owner, 2026-12-02). The owner, away from home on an Android phone, wants the watch to work
without any Wi-Fi or hotspot: the watch connects to the phone over Bluetooth and uses the phone's internet.

## Owner's decisions (2026-12-02)
- A **small Android bridge app**, not the whole Neddy app: it only links the watch to Neddy. A notification
  ("Neddy watch connected") shows while it runs. Everything else stays in the Neddy web app.
- Installed by **downloading an APK** while testing (no Google Play account or review).
- Android first. iPhone is not part of this (iOS allows much less in the background; a separate project later).

## How it works
```
watch ──Bluetooth LE──► phone (Neddy bridge app, foreground service) ──wss──► api /api/device/audio
```
- The phone is a pipe. It opens the same websocket the watch opens on Wi-Fi, with the **watch's own device token**
  (the watch hands it over the encrypted, bonded Bluetooth link). The server sees the watch exactly as on Wi-Fi,
  so calls, cards, settings, idle faces, Wi-Fi changes and minutes all work unchanged.
- **Which link (default, to confirm with the owner):** a saved Wi-Fi first; when none reaches Neddy, the phone.
  While on the phone link the watch's Wi-Fi radio is off (saves battery) and it looks for Wi-Fi now and then.
- **Pairing the watch with the phone:** the app's "Find my watch" scans for the watch's Bluetooth service;
  the watch shows a six-digit code and the phone asks the person to confirm it (Bluetooth passkey bonding),
  so only that phone can use the watch's token. A watch remembers one phone.

## The Bluetooth protocol (GATT)
- One service, two characteristics: **to phone** (notify) and **to watch** (write without response).
  MTU 517 and the 2M PHY are requested; frames larger than one packet are split with a 1-byte header.
- Frame types: `T` text (the websocket's JSON, unchanged), `A` audio, `C` control (token hand-over,
  link status, "server connected / lost").
- **Audio is IMA ADPCM, 16 kHz, 4 bits** (64 kbit/s each way instead of 256) in Bluetooth. The phone app
  turns it into the 16-bit PCM the server expects and back, so **the server doesn't change**. The codec is
  the one the watch already uses for recordings (same formula as ffmpeg's), with shared test vectors in C and Kotlin.
- Recordings made on the watch upload through the phone too (phase 2): the watch streams the file over the
  link and the app makes the HTTPS upload, answering "done" only when the server says so.

## The phone app (apps/android-bridge)
- Kotlin, minSdk 26, targetSdk 35; one screen (Find my watch, status, Disconnect) and a foreground service of
  type `connectedDevice` holding the Bluetooth link and the websocket (OkHttp), reconnecting both on its own.
- Permissions: Nearby devices (BLUETOOTH_SCAN / CONNECT), notifications; it asks to be left out of battery
  optimisation so Android doesn't stop it.
- Built here with the Android command-line tools and Gradle; a signed debug APK is published for download.

## Phases
1. Plan, protocol and shared codec tests (C and Kotlin). Android SDK set up here.
2. Watch firmware: the Bluetooth link next to the websocket (one "link" interface), pairing code screen,
   token hand-over, ADPCM both ways, choosing Wi-Fi or phone, the screen saying which link is in use.
3. Android app: scan, bond, foreground service, websocket pipe, ADPCM <-> PCM, reconnects, notification.
4. Help (a topic with pictures of the app and the watch's link screen), voice ("is my watch on my phone?"),
   reviews, then the owner tries it on his watch and phone.
5. Recordings through the phone.

## Honest limits (to say in Help)
- The phone has to be near (Bluetooth reaches roughly 10 metres), with Bluetooth on and the app running.
- Android only for now. Some phone makers stop background apps aggressively; the app asks to be exempt.
- It uses a little battery on both the watch and the phone while linked.
- None of it can be tried in this sandbox against real hardware: the codec and framing are tested on a computer,
  and the first real test is the owner's.
