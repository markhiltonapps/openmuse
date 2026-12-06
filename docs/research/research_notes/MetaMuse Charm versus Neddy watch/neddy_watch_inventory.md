# Neddy's DIY watch: what it can and cannot do (code state, branch claude/deploy-openmuse-repo-oza7s9, HEAD d8d9fe5, 2026-12-02)

Scope note: this is an internal code review, not web research. Every source is a file in the repository at /home/user/openmuse. "Help" means the in-app Help guide (packages/domain/src/help.ts), which by project rule must match the code. Status overall: **early testing**. The device software "isn't released yet, so this is only for people helping us try it" ([help.ts "devices" topic, lines 346-366](/home/user/openmuse/packages/domain/src/help.ts)). Firmware is handed to the owner as a zip and installed over USB ([docs/neddy_device.zip](/home/user/openmuse/docs/neddy_device.zip); [help.ts watch-screens limits, line 427](/home/user/openmuse/packages/domain/src/help.ts)).

## Hardware and input: buttons, touch, push-to-talk, hands-free, wake word, microphones

### Takeaway
Two off-the-shelf Waveshare ESP32-S3 AMOLED boards (round 1.75C, rectangular 2.06), driven by two buttons and a touch screen. Talking is push-to-talk (hold a button or hold Neddy on screen) or a "hands-free" latch started by a double tap; there is no wake word and no always-on listening.

### Cited Findings
- Boards: Waveshare ESP32-S3-Touch-AMOLED-2.06 (rounded rectangle, 410 x 502) and ESP32-S3-Touch-AMOLED-1.75C (round, 466 x 466, aluminium case). Same chips on both: CO5300 display, AXP2101 power chip, QMI8658 motion chip, ES8311 speaker chip, ES7210 microphone chip; touch differs (CST9217 on 1.75C, FT3168 on 2.06) — [neddy_board.h lines 1-10, 24-87](/home/user/openmuse/firmware/neddy_device/neddy_board.h)
- Flash layout for the 32 MB board: 6 MB app partition, ~26 MB ("rec", 0x19F0000 bytes) for recordings — [partitions.csv](/home/user/openmuse/firmware/neddy_device/partitions.csv)
- Microphones go through the ES7210 (four inputs powered); the firmware reads 20 ms at a time and makes it mono by taking the louder of two channels — [neddy_device.ino lines 942-1010, 1344](/home/user/openmuse/firmware/neddy_device/neddy_device.ino)
- With battery saver on, the mic chip powers down after 15 s of no talking/recording and restarts in ~100 ms on a press, hands-free or recording — [neddy_device.ino lines 1014-1038](/home/user/openmuse/firmware/neddy_device/neddy_device.ino)
- Buttons (round watch, no labels on the case): small button (BOOT, ~4 o'clock) = hold to talk, a quick tap does nothing, double-click opens the menu; big button (PWR, ~1 o'clock) = menu/back, stops a recording, ~6 s hold powers the watch off. On-screen rim labels (TALK / MENU / BACK / STOP) point at the buttons — [help.ts watch-buttons, lines 571-588](/home/user/openmuse/packages/domain/src/help.ts); [neddy_board.h lines 25-32](/home/user/openmuse/firmware/neddy_device/neddy_board.h)
- Touch gestures: tap Neddy = he giggles; finger on Neddy = his eyes follow it; hold Neddy ~0.45 s = talk while held; double-tap Neddy = talk hands-free until the next touch; tap a card = dismiss; swipe = earlier/later cards — [neddy_ui.h lines 1159-1166](/home/user/openmuse/firmware/neddy_device/neddy_ui.h)
- "Double press" setting on the big button: start a recording (mode used last), talk hands-free, or nothing — [neddy_shell.h line 26](/home/user/openmuse/firmware/neddy_device/neddy_shell.h); [help.ts watch-screens line 416](/home/user/openmuse/packages/domain/src/help.ts)
- A talk turn is capped at MAX_TALK_SECONDS = 30 in the repo's settings.h — [settings.h line 37](/home/user/openmuse/firmware/neddy_device/settings.h); [neddy_device.ino line 3394](/home/user/openmuse/firmware/neddy_device/neddy_device.ino)
- The voice service describes the device to its model as "a small push-to-talk device with a speaker: they hold a button while they speak and let go to hear you" — [apps/voice/openmuse_voice/pipeline.py line 69](/home/user/openmuse/apps/voice/openmuse_voice/pipeline.py)
- Searching the firmware for "wake word", "vibra", "haptic" and "motor" found nothing; the only listening triggers are the button hold, the touch hold and the hands-free double tap — [neddy_device.ino](/home/user/openmuse/firmware/neddy_device/neddy_device.ino), [neddy_ui.h](/home/user/openmuse/firmware/neddy_device/neddy_ui.h) (grep, no matches)

### Inferences
- Talk audio goes to the server as ~32 bytes per ms (the on-screen counter divides bytes by 32), i.e. 16 kHz 16-bit mono PCM over Wi-Fi ([neddy_device.ino line 1334](/home/user/openmuse/firmware/neddy_device/neddy_device.ino)); over the phone link it is IMA ADPCM at 16 kHz, 64 kbit/s ([session notes 2026-12-02](/home/user/openmuse/docs/claude_working_session_20261202.txt)).
- The 30-second cap appears to apply to any talk turn, including hands-free, since the check uses the turn's start time; not confirmed on hardware.

### Gaps
- No code for a wake word, continuous listening or noise-cancelling beam-forming; the four mic inputs are powered but only two channels are used, louder-of-two.
- Whether the owner's own settings.h uses a different MAX_TALK_SECONDS is unknown (settings.h is the owner's file and is kept out of the zip).

## Output: screen, cards, speaker and voice, haptics, notifications

### Takeaway
A full-colour AMOLED with Neddy animated on it, an idle clock face, and a handful of card kinds the watch draws itself from facts the server sends (weather, score, fact, list, "looking it up", menu). Sound comes from one small speaker in Neddy's own voice, English only. No haptics. Proactive heads-ups do not reach the wrist; only the idle face's next meeting and weather are pushed.

### Cited Findings
- Screen: 466 x 466 round (1.75C) or 410 x 502 (2.06) AMOLED, CO5300 controller — [neddy_board.h](/home/user/openmuse/firmware/neddy_device/neddy_board.h)
- Card kinds sent by the server: weather (temperature + icon), score, fact, list, and a "lookup" on/off indicator; show_on_watch takes score, fact or list — [packages/domain/src/device-card.ts lines 21-71, 170-225, 232-258](/home/user/openmuse/packages/domain/src/device-card.ts)
- List cards hold at most 5 rows; a card stays up for 60 s (UI_CARD_MS 60000) — [neddy_ui.h lines 481, 1150-1155](/home/user/openmuse/firmware/neddy_device/neddy_ui.h)
- The agent is told on watch calls that a card is the default whenever an answer fits one (weather via get_weather for any place; score, price, number, time, count, distance, short list or schedule via show_on_watch), and that "Nothing else (long text, emails, buttons, documents, links) can show there" — [apps/server/src/voice-brain.ts lines 174-181](/home/user/openmuse/apps/server/src/voice-brain.ts)
- Weather card shows Neddy dressed for the weather (umbrella, woolly hat, fan from 95°F, sunglasses); storms and warnings keep the plain picture — [help.ts watch-screens line 425](/home/user/openmuse/packages/domain/src/help.ts)
- Menu ("launcher") is a card kind (UI_CARD_MENU): Neddy in the middle, battery above, seven icons: today's weather, watch faces, next meeting, Record, Settings, Info, screen off — [help.ts watch-screens line 413](/home/user/openmuse/packages/domain/src/help.ts); [CLAUDE.md "The watch's menu"](/home/user/openmuse/CLAUDE.md)
- Animated Neddy clips are JPEG frames in flash decoded one at a time; "Animation" setting (Saver keeps the picture still) — [CLAUDE.md "Scenes on the watch"](/home/user/openmuse/CLAUDE.md); [help.ts line 425](/home/user/openmuse/packages/domain/src/help.ts)
- Speaker: ES8311 with a clean volume curve (0-100, default 85; 100 is the loudest it plays clearly; older builds crackled above ~80) — [help.ts devices line 363](/home/user/openmuse/packages/domain/src/help.ts); [CLAUDE.md "A volume of 100 must be clean"](/home/user/openmuse/CLAUDE.md)
- Voice: the device talks on Neddy's own voice service and uses call minutes like a phone call — [help.ts devices line 361](/home/user/openmuse/packages/domain/src/help.ts); the voice rules on the device say "Keep every reply to a sentence or two. You make no murmurs on this device" — [pipeline.py line 69](/home/user/openmuse/apps/voice/openmuse_voice/pipeline.py)
- "The watch speaks English only" — [help.ts watch-screens line 427](/home/user/openmuse/packages/domain/src/help.ts)
- Idle push from server: UTC time + the person's offset, weather, next meeting and device settings, refreshed every 5 minutes — [apps/server/src/device-idle.ts lines 1-40](/home/user/openmuse/apps/server/src/device-idle.ts); [device-socket.ts lines 143, 174, 238, 262](/home/user/openmuse/apps/server/src/device-socket.ts); [CLAUDE.md "The watch keeps its own clock"](/home/user/openmuse/CLAUDE.md)
- Heads-ups go to the app chat (card above the chat box), the bell, and phone notifications; "On a call no card appears, so say it" — [apps/server/src/heads-ups.ts line 427](/home/user/openmuse/apps/server/src/heads-ups.ts). No reference to devices was found in heads-ups.ts or proactive.ts (grep), and device-socket.ts pushes only idle facts and call cards — [device-socket.ts](/home/user/openmuse/apps/server/src/device-socket.ts)
- While the watch sleeps "heads-ups and settings you say or type wait until you wake it" — [help.ts devices line 364](/home/user/openmuse/packages/domain/src/help.ts) (this wording implies some delivery; see Gaps)
- The Wear OS plan says approvals, cards and notifications "should reach a *device* through one path ... not only the web app" — a goal, not built — [docs/WEAR-OS-WATCH-PLAN.md "Keep in mind"](/home/user/openmuse/docs/WEAR-OS-WATCH-PLAN.md)

### Inferences
- The watch is "speak and hear", with a glanceable card only for short structured answers; anything long (emails, documents, links) is spoken or left to the phone.
- No vibration motor is driven by the firmware, so there are no silent wrist alerts.

### Gaps
- Help's phrase "heads-ups ... wait until you wake it" conflicts with the code: I found no code that sends a heads-up to the watch. The safest reading is that heads-ups do not reach the wrist today; worth checking with the owner.
- Whether either Waveshare board has a vibration motor at all isn't stated in the code.

## Capture: on-watch recording modes, storage, upload, offline

### Takeaway
The watch records on its own (no phone needed) in four modes: voice note, idea, meeting, dream. Audio is saved to flash as it is heard (8 kHz ADPCM, silence skipped, roughly 1.5-2 hours of room), uploaded over Wi-Fi when available, then transcribed and handled by the server per mode.

### Cited Findings
- Modes: swipe for Voice note, Idea, Meeting or Dream, hold the circle ~1 s to start; stop by holding red Stop or pressing the big button; a voice note is transcribed word for word, an idea is sorted into things to add (like a brain dump), a meeting is written up, a dream is kept with a short title; results land in ☰ › Files › Meetings — [help.ts watch-screens line 415](/home/user/openmuse/packages/domain/src/help.ts)
- Server maps watch modes note / idea / meeting / dream to kinds note / dump / meeting / dream (older watches default to meeting) — [apps/server/src/device-recordings.ts lines 188-199](/home/user/openmuse/apps/server/src/device-recordings.ts)
- Recording format: IMA ADPCM, 4 bits/sample at 8 kHz (~4 KB/s), written as it is heard; quiet slots are left out with positions kept; a half-second hang after speech — [firmware/neddy_device/neddy_rec.h lines 1-29](/home/user/openmuse/firmware/neddy_device/neddy_rec.h)
- Room: "the watch holds well over an hour"; one recording waits at a time, so a new one can't start until the last is sent — [help.ts watch-wifi line 548](/home/user/openmuse/packages/domain/src/help.ts); earlier plan "recording up to 2 hours" — [docs/claude_working_session_20261110.txt line 5](/home/user/openmuse/docs/claude_working_session_20261110.txt)
- Recording is only cleared from the watch when the server answers done:true; Wi-Fi is off while recording — [CLAUDE.md "Recording on the watch"](/home/user/openmuse/CLAUDE.md)
- Offline: with no Wi-Fi, Record still works and says "Saved on the watch"; it is sent by itself the next time the watch joins a Wi-Fi — [help.ts watch-wifi lines 541-542](/home/user/openmuse/packages/domain/src/help.ts)
- Recordings are not sent through the phone link; with Phone only on they wait until it is turned off — [help.ts watch-phone line 483](/home/user/openmuse/packages/domain/src/help.ts)
- A recording can be started by voice ("record this meeting on my watch"); while it records the watch's Wi-Fi is off, so you can't talk to Neddy until you stop — [help.ts watch-screens line 423](/home/user/openmuse/packages/domain/src/help.ts)
- Recordings count toward monthly recording hours — [help.ts watch-screens line 427](/home/user/openmuse/packages/domain/src/help.ts)
- If the battery runs flat, a recording made before the clock is set again shows the time it reached Neddy, not when it was made — [help.ts watch-wifi line 548](/home/user/openmuse/packages/domain/src/help.ts)

### Inferences
- 26 MB of recording flash at ~4 KB/s is about 1.8 hours of continuous sound before silence skipping, consistent with "well over an hour" (my arithmetic from [partitions.csv](/home/user/openmuse/firmware/neddy_device/partitions.csv) and [neddy_rec.h](/home/user/openmuse/firmware/neddy_device/neddy_rec.h)).
- 8 kHz recording is narrowband (telephone quality); transcription quality on a room meeting from a wrist is untested in the notes I read.

### Gaps
- No speaker-separation, live transcript, or on-watch playback is described for watch recordings in the code reviewed.
- Only one queued recording at a time ("Recordings queued two at a time" listed as not built — [docs/claude_working_session_20261128.txt "Not built"](/home/user/openmuse/docs/claude_working_session_20261128.txt)).

## Connectivity: Wi-Fi, the Android phone link, Phone only, iPhone

### Takeaway
Wi-Fi first (2.4 GHz only, up to five saved networks, added on the watch by QR code or typed into the app); when Wi-Fi fails, an Android-only companion app ("Neddy watch link") can carry the watch's conversation over Bluetooth using the phone's internet. iPhone has no phone link; it can only lend a hotspot. The Bluetooth link is built but not yet working on real hardware.

### Cited Findings
- Up to five saved Wi-Fi networks; joins whichever it sees; 2.4 GHz only; captive-portal (hotel/airport/café sign-in) and 5 GHz-only networks don't work; after ~45 s on a Wi-Fi that can't reach Neddy it tries another — [help.ts watch-wifi lines 530-548](/home/user/openmuse/packages/domain/src/help.ts)
- Add a Wi-Fi from the app (You › Account › Your devices) while the watch is online; names/passwords travel as hex; the server keeps only names, in memory; password can't be checked until the watch finds that network — [help.ts watch-wifi-add lines 503-519](/home/user/openmuse/packages/domain/src/help.ts); [docs/claude_working_session_20261202.txt lines 11-36](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- On-watch Wi-Fi setup: the watch shows a QR code for a temporary Wi-Fi of its own, or (Android Chrome) Web Bluetooth setup — [CLAUDE.md "Wi-Fi setup on the watch", "Bluetooth Wi-Fi setup on the watch"](/home/user/openmuse/CLAUDE.md)
- Phone link: Android app "Neddy watch link" (Kotlin, minSdk 26, targetSdk 35, version 0.1.0), installed from a downloaded APK (not on Google Play); a foreground service holds the Bluetooth link and Neddy's websocket, opened with the watch's own token handed over only on the encrypted, bonded link; six-digit pairing code on the watch; one remembered phone — [apps/android-bridge/app/build.gradle.kts lines 12-15](/home/user/openmuse/apps/android-bridge/app/build.gradle.kts); [docs/claude_working_session_20261202.txt lines 85-111](/home/user/openmuse/docs/claude_working_session_20261202.txt); [help.ts watch-phone lines 468-483](/home/user/openmuse/packages/domain/src/help.ts)
- The watch hands over to the phone after ~15 s without Neddy over Wi-Fi (Help: "within about a minute"); it looks for saved Wi-Fi every few minutes and switches back — [docs/claude_working_session_20261202.txt line 105](/home/user/openmuse/docs/claude_working_session_20261202.txt); [help.ts watch-phone lines 478, 482](/home/user/openmuse/packages/domain/src/help.ts)
- Phone only setting (Settings, last page): Wi-Fi off, talk only through the linked Android phone; needs a linked phone; recordings wait — [help.ts watch-phone lines 479, 483](/home/user/openmuse/packages/domain/src/help.ts); [docs/claude_working_session_20261202.txt lines 207-232](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Limits: "Android only for now", phone within ~10 m, Bluetooth on, app running; "It's new and hasn't been tried on a real watch and phone yet" — [help.ts watch-phone line 483](/home/user/openmuse/packages/domain/src/help.ts)
- On the owner's first try, LINK A PHONE showed "Restart first" even after a restart (Bluetooth failed to start, likely internal RAM); a fix freed 68 KB but "Not known until the owner's watch runs it: whether 68 KB is enough" — [docs/claude_working_session_20261202.txt lines 172-205](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Why no iPhone link: Safari has no Web Bluetooth (setup page) and the bridge app exists only for Android — [CLAUDE.md "Bluetooth Wi-Fi setup on the watch"](/home/user/openmuse/CLAUDE.md); iPhone hotspot needs Maximize Compatibility; "Adding an iPhone's own hotspot hasn't been tried on a real iPhone yet" — [help.ts watch-wifi lines 538, 548](/home/user/openmuse/packages/domain/src/help.ts)
- No cellular radio on either board (only Wi-Fi/Bluetooth on the ESP32-S3; no LTE pins in [neddy_board.h](/home/user/openmuse/firmware/neddy_device/neddy_board.h))
- One conversation at a time: starting a call on the phone ends the device's conversation; up to five devices per person — [help.ts devices line 366](/home/user/openmuse/packages/domain/src/help.ts)

### Inferences
- Away from known Wi-Fi, an iPhone user's only option is a 2.4 GHz-compatible hotspot saved ahead of time; an Android user can additionally use the Bluetooth bridge once it works.

### Gaps
- Phone-link audio quality and lag, memory headroom with a linked phone, and auto-restart after a phone reboot are all listed as "Board checks for the owner's first build (can't be done here)" — [docs/claude_working_session_20261202.txt lines 142-150](/home/user/openmuse/docs/claude_working_session_20261202.txt)

## Settings, voice actions, watch faces, raise-to-wake, auto-rotate, battery

### Takeaway
Almost every watch setting can be changed on the watch, in the chat, or by voice through manage_devices. Four watch faces, raise-to-wake (opt-in), auto-rotate (round watch, owner-verified), and an aggressive battery saver with Wi-Fi-off sleep. Real battery life has not been measured.

### Cited Findings
- On-watch Settings pages: Brightness, Volume, Dim after, Screen off after, Color, Battery saver, Raise to wake, Auto-rotate (round), Animation, Double press, Phone only. Info pages: battery, software version, recording room, free memory, board, Wi-Fi, Phone, Restart — [help.ts watch-screens lines 416-417](/home/user/openmuse/packages/domain/src/help.ts)
- By voice/chat (manage_devices): idle wait, dim and dim_after_seconds, raise_to_wake, auto_rotate, battery_saver, sleep_when_idle, battery report, volume 0-100, brightness 10-100, color, screen_off_after_seconds, double_press, watch face; actions: record (note/idea/meeting/dream), screen_off, add_wifi; also list/forget Wi-Fi, phone_only — [voice-brain.ts line 181](/home/user/openmuse/apps/server/src/voice-brain.ts); [docs/claude_working_session_20261202.txt lines 28-31, 220-223](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Voice actions run only after Neddy's answer has finished playing, and only while the watch is connected — [help.ts watch-screens line 423](/home/user/openmuse/packages/domain/src/help.ts); [CLAUDE.md "Watch buttons and actions by voice"](/home/user/openmuse/CLAUDE.md)
- Pairing: six-digit code typed in the app or said aloud ("Pair my device. The code is 4 8 2 9 1 3."); rename/remove by voice — [help.ts devices lines 354-357, 368-372](/home/user/openmuse/packages/domain/src/help.ts)
- Watch faces: Info (time, weather, next meeting), Analog, Neon, Neddy (his arms are the hands); swipe-and-tap picker — [help.ts watch-screens lines 418-419](/home/user/openmuse/packages/domain/src/help.ts); [firmware/neddy_device/neddy_clockface.h](/home/user/openmuse/firmware/neddy_device/neddy_clockface.h)
- Raise to wake: off by default; brightens a dimmed screen when you raise/pick up the watch; "can't tell which way up the watch is, so a knock on a watch lying face down also brightens it" — [help.ts devices line 362](/home/user/openmuse/packages/domain/src/help.ts). It "did nothing on the owner's board" on 2026-11-11 — [CLAUDE.md "A sensor feature ships with its own readout"](/home/user/openmuse/CLAUDE.md); the 1.75C motion chip's axes were "Not yet checked on a real 1.75C when written" — [neddy_board.h lines 9-10](/home/user/openmuse/firmware/neddy_device/neddy_board.h)
- Auto-rotate (round only): flips upright/upside down only; owner checked it on the real watch — [help.ts watch-buttons lines 582-587](/home/user/openmuse/packages/domain/src/help.ts); [docs/claude_working_session_20261128.txt line 118](/home/user/openmuse/docs/claude_working_session_20261128.txt)
- Battery saver (on by default): Wi-Fi sleeps between messages, slower CPU, idle face dims after 15 s, screen dark 45 s later, mic chip off after 15 s. "Sleeping when idle": after a minute dark on battery, Wi-Fi off and light sleep, "which is what makes a battery last through the day"; waking to talk takes ~2-4 s; heads-ups/settings can't reach a sleeping watch — [help.ts devices line 364](/home/user/openmuse/packages/domain/src/help.ts); [neddy_device.ino line 220](/home/user/openmuse/firmware/neddy_device/neddy_device.ino)
- Battery report (percent, charging, Wi-Fi strength, uptime) sent ~30 s after connecting and every 5 minutes; Neddy reads it on request — [docs/claude_working_session_20261112.txt line 67](/home/user/openmuse/docs/claude_working_session_20261112.txt); [help.ts devices line 364](/home/user/openmuse/packages/domain/src/help.ts)
- Battery life not measured: "Hours on Wi-Fi-free use haven't been measured for battery" — [docs/claude_working_session_20261202.txt line 232](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Software updates: "There's no Check for updates button yet: new watch software still goes on with a USB cable" — [help.ts watch-screens line 427](/home/user/openmuse/packages/domain/src/help.ts)

### Inferences
- "Lasts through the day" is a design target in Help, not a measured figure.

### Gaps
- Battery capacity (mAh) and real-world hours: not in the code or notes I read.
- Whether raise-to-wake now works on the owner's watch after the 2026-11-11 readout build: not stated in the notes reviewed.

## What the assistant can do from the watch vs. only the phone/web app

### Takeaway
A watch press is a voice call: a fast voice model answers simple things and hands everything else to the full Neddy chat agent, so in principle every tool (calendar, mail, reminders, directions, web, bookings, jobs) is reachable by voice. What the watch cannot do is show rich results or take approvals: approvals, emails, documents and links stay on the phone/web app.

### Cited Findings
- The voice model's hand_off sends a request "to the person's own agent, which can look things up (their calendar, email, files, jobs, people, the web, how to use this app) and do things for them (reminders, notes, emails, bookings, jobs, approvals)" — [apps/voice/openmuse_voice/pipeline.py lines 76-91](/home/user/openmuse/apps/voice/openmuse_voice/pipeline.py)
- Device hand-offs run the chat agent with forwardedProps { voiceLookup, deviceCall } and DEVICE_SCREEN instructions — [voice-brain.ts lines 457-499](/home/user/openmuse/apps/server/src/voice-brain.ts)
- "It does what a call does: looks things up, sets reminders, reads things back. Anything that needs your OK shows its Approve card on your phone or in the app" — [help.ts devices line 361](/home/user/openmuse/packages/domain/src/help.ts)
- Only weather and show_on_watch cards draw on the watch; long text, emails, buttons, documents and links never show there — [voice-brain.ts lines 159-181](/home/user/openmuse/apps/server/src/voice-brain.ts)
- Things like typing a Wi-Fi password are app-only ("never said out loud"); everything else on the watch has a voice action — [CLAUDE.md "Adding Wi-Fi to the watch from the app"](/home/user/openmuse/CLAUDE.md)
- The watch has no keyboard and no chat history view; the Wear OS app idea (latest messages, type/dictate, approvals on the wrist, like MetaMuse's) is "idea, not started" — [docs/WEAR-OS-WATCH-PLAN.md lines 1-4, "First version"](/home/user/openmuse/docs/WEAR-OS-WATCH-PLAN.md)

### Inferences
- Tool coverage from the wrist equals Neddy's chat tools (89 tools per CLAUDE.md), but anything needing a tap (approvals, money, sign-in codes) or a long read sends the person to the phone.

### Gaps
- Whether approve_by_voice works on a watch call: grep found no device-specific handling in device-socket.ts or pipeline.py; Help says approvals go to the phone/app.

## Built but untested on real hardware, and explicit gaps

### Takeaway
The core loop (hold to talk, cards, recording, faces, auto-rotate) has run on the owner's watch; most December work (Bluetooth phone link, Phone only, adding Wi-Fi from the app) has not.

### Cited Findings
- Not tried on the real watch/phone: the whole Bluetooth phone link and Android app ("Nothing here has run on a real watch or phone"); its 1.75C build now compiles with the real core, the 2.06 build wasn't compiled here (needs Waveshare's pin_config.h) — [docs/claude_working_session_20261202.txt lines 121-124, 152-170](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Not tried: add Wi-Fi from the app (owner needs to install the build), Phone only — [docs/claude_working_session_20261202.txt lines 72-78, 229](/home/user/openmuse/docs/claude_working_session_20261202.txt)
- Not checked on the real watch: join timings, an iPhone hotspot end to end, time surviving a restart, napping while away; Neddy face draw time and the face picker's touch timings — [docs/claude_working_session_20261128.txt lines 99-105, 181-184](/home/user/openmuse/docs/claude_working_session_20261128.txt)
- Not built: forgetting a Wi-Fi from the watch itself, two queued recordings, OTA updates, a Wear OS/Apple Watch app — [docs/claude_working_session_20261128.txt](/home/user/openmuse/docs/claude_working_session_20261128.txt); [help.ts line 427](/home/user/openmuse/packages/domain/src/help.ts); [docs/WEAR-OS-WATCH-PLAN.md](/home/user/openmuse/docs/WEAR-OS-WATCH-PLAN.md)
- Verified by the owner: auto-rotate ([session 2026-11-28 line 118](/home/user/openmuse/docs/claude_working_session_20261128.txt)); earlier hardware lessons (mic through ES7210, serial-print freezes, AMOLED even windows, volume clipping) come from the real board — [CLAUDE.md watch lessons](/home/user/openmuse/CLAUDE.md)

### Inferences
- For a fair comparison with a shipping product, the Neddy watch is a working prototype for Wi-Fi use; travel use (phone link) is unproven.

### Gaps
- Price, size, weight, water resistance and battery hours of the Waveshare boards are not in the codebase.
