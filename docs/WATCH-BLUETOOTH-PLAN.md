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

## Version 2: linked by the Neddy account, no Bluetooth pairing (2026-12-08)

**Why.** The owner's watch was linked to the phone, went out of range, and never came back: the phone kept showing a
pairing box but the watch showed no code. Version 1 bonded over Bluetooth with a passkey shown only on the watch's
hidden LINK A PHONE screen; outside it the watch turned pairing away (and hid for 10 minutes), and the app wiped its
own pairing after three turn-aways. Restarting the watch or turning Bluetooth off and on couldn't fix it. The owner
asked for it to be "idiot-proof and seamless" and chose: no codes, trust through the Neddy account, and a one-time
link from the Neddy app to sign the phone app in.

**How it works now.**
- **The key.** The server makes a 32-byte link key per watch (`apps/server/src/phone-links.ts`, owner collection
  `device-link-keys`) and sends it to the watch on its own signed-in websocket every time it connects:
  `{type:"link", key, phones}` (`phones`: how many phones are signed in; again whenever one is linked or removed).
  The watch keeps it in its memory ("lk", "lkp") and starts its Bluetooth for the phone only when it has a key and
  `phones > 0`.
- **The phone app signs in once.** In the Neddy app (You › Account › Your devices › Talk through your phone), **Link
  this phone** makes a one-time code (`POST /api/phone-links`: 15 minutes, used once, 10 an hour). On Android it opens
  `neddylink://claim?c=<code>&s=<host>` (an `intent://` link whose fallback is `watch-link.html#c=…&s=…`, the download
  page); on a computer it shows a QR code of that page. The app claims it (`POST /api/phone-link/claim` → a `phn_`
  credential, kept on the server only as a hash) and fetches the person's watches and keys
  (`GET /api/phone-link/watches`). A phone is removed with **Unlink** (`POST /api/phone-links/:id/remove`) or in the
  app; at most 5 phones, the oldest goes.
- **Bluetooth.** A new service (`…0021`, characteristics `…0022` to the phone, `…0023` to the watch) with no Bluetooth
  security at all, so no pairing box can ever appear. The watch clears any old bonds each time its Bluetooth starts;
  the app removes its old bond once after updating.
- **Handshake and encryption** (`firmware/neddy_device/neddy_secure.h`, `Secure.kt`, shared vectors from
  `firmware/tools/secure_test.cpp`):
  `hi {v:2, id: SHA-256(key)[0..6] hex, n: nw}` → `auth {n: np, m: HMAC(key,"neddy-link-app"|nw|np)}` →
  `ok {m: HMAC(key,"neddy-link-watch"|np|nw)}` or `no`. Session key `S = HMAC(key,"neddy-link-session"|nw|np)`;
  then every message is `E` = `[seq LE4][AES-256-GCM(S, [dir,0,0,0,seq LE4,0,0,0,0], [inner type][message])][tag16]`,
  seq strictly increasing per direction. The watch lets go of a connection that hasn't proved itself in 10 s, and
  says `no` then hangs up on a wrong key. The device token is still handed over only inside the encrypted link.
- **Self-healing.** The app never wipes anything. On `no` it fetches the keys again and retries (2 s, 30 s, 2 min,
  then every 10 min); a watch whose id isn't on the account is left alone for 10 minutes. It waits for the last
  watch by address (Android's background connect) and looks around for 20 s every 5 minutes for another; with none
  remembered it keeps a low-power filtered scan. A 401 when fetching keys means the phone was unlinked: it says so.

- **Unlinking.** Removing a phone (Unlink in the Neddy app, or Unlink this phone in the app, `POST /api/phone-link/unlink`)
  gives every watch of that person a new key. The key the watch still holds stays valid as `previousKey` (returned to
  phones as `previous`) until the watch confirms it saved the new one (`{type:"link.ok", id}` on its own connection),
  so an offline watch can still get back online through a phone that's still linked. Until then the unlinked phone can
  also still reach it.
- **When Bluetooth runs.** With a key and a phone known (the server's count, or a phone that has proved itself here), as
  soon as Neddy can't be reached over Wi-Fi; with only a key, after 5 minutes without Neddy (a phone may have been linked
  meanwhile). A watch whose Bluetooth memory went to the Wi-Fi setup restarts once at a quiet moment (no entrance).
- **Wrong account.** A phone only answers a hello whose id is one of its account's watches; a phone that has never linked
  says when a nearby watch isn't on its account.

**Limits.** The watch needs one Wi-Fi connection after its update to get its key. Not tried on a real watch and phone
yet.
