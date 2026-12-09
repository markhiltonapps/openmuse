// Neddy on a Waveshare watch board: the ESP32-S3-Touch-AMOLED-2.06 (a rectangle) or the ESP32-S3-Touch-AMOLED-1.75C (round).
// Pick the board in settings.h (NEDDY_BOARD); its pins are in neddy_board.h. Version 0.2 (early testing).
//
// What it does: joins your Wi-Fi, shows a six-digit code so you can pair it with your Neddy account,
// then lets you hold the BOOT button to talk to Neddy and hear her answer.
//
// Needs (all in the setup guide): Arduino IDE, "esp32 by Espressif Systems" 3.3.11, Waveshare's
// libraries (Arduino_GFX etc.), and the library "WebSockets" by Markus Sattler (Library Manager).
//
// Audio setup, pins and the display come from Waveshare's own examples (01_HelloWorld, 08_ES8311).
//
// Recording (menu > Record): the sound is kept in the watch's own flash, in a partition called "rec" (neddy_rec.h). That partition comes
// from partitions.csv in this sketch folder, which needs Arduino's Tools > Flash Size > 32MB and Tools > Partition Scheme > Custom. (The table
// itself always comes from partitions.csv, but the IDE checks the program's size against the scheme chosen in the menu: Huge APP allows only
// 3 MB and Neddy's animated scenes make it about 4.4 MB, so it stopped with "Sketch too big". Custom allows the 8 MB that partitions.csv gives since 2026-12-09, when gadgets added a Lua engine.)
// Without it the Record tile says "Not available" and everything else works as before.

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <LittleFS.h>                 // the gadgets' own small partition ("gadgets" in partitions.csv)
#include <Wire.h>
#include <ESP_I2S.h>
#include <WebSocketsClient.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLESecurity.h>
#if defined(CONFIG_NIMBLE_ENABLED)
#include <host/ble_hs.h>                 // NimBLE (the esp32 core's default Bluetooth for the S3 in 3.3.x): bonds live in its own store
#else
#include <BLE2902.h>
#endif
#include "freertos/FreeRTOS.h"
#include "freertos/stream_buffer.h"
#include "freertos/message_buffer.h"
#include "Arduino_GFX_Library.h"
#include "settings.h"
// A partition scheme too small for the program (scenes included, about 4.4 MB) stops the build here with the fix, instead of "Sketch too big" later.
#if defined(ARDUINO_PARTITION_huge_app) || defined(ARDUINO_PARTITION_default) || defined(ARDUINO_PARTITION_default_ffat) || \
    defined(ARDUINO_PARTITION_default_8MB) || defined(ARDUINO_PARTITION_minimal) || defined(ARDUINO_PARTITION_no_fs) || \
    defined(ARDUINO_PARTITION_no_ota) || defined(ARDUINO_PARTITION_noota_3g) || defined(ARDUINO_PARTITION_noota_ffat) || \
    defined(ARDUINO_PARTITION_noota_3gffat) || defined(ARDUINO_PARTITION_min_spiffs) || defined(ARDUINO_PARTITION_ffat) || \
    defined(ARDUINO_PARTITION_app3M_fat9M_16MB) || defined(ARDUINO_PARTITION_esp_sr_16) || defined(ARDUINO_PARTITION_rainmaker) || \
    defined(ARDUINO_PARTITION_rainmaker_4MB_no_ota) || defined(ARDUINO_PARTITION_rainmaker_8MB) || defined(ARDUINO_PARTITION_zigbee_zczr) || \
    defined(ARDUINO_PARTITION_zigbee_zczr_8MB)
#error "In Arduino choose Tools > Partition Scheme > Custom (and keep Tools > Flash Size > 32MB), then Upload again. The scheme chosen now is too small for Neddy."
#endif
#include "neddy_board.h"
#if NEDDY_BOARD != 175
#include "pin_config.h"                // the 2.06's own pins, from Waveshare's library
#endif
#include "esp_check.h"
#include "esp_system.h"
#include "esp_heap_caps.h"
#include "esp_sleep.h"
#include "neddy_alarm.h"
#include "driver/rtc_io.h"
#include "driver/gpio.h"
#include "esp_timer.h"
#include <time.h>
#include <sys/time.h>                  // the system clock (kept through a restart, so the face and Record have the time without Wi-Fi)
#include "soc/usb_serial_jtag_reg.h"
#include "es8311.h"

// Messages out of the USB cable are OFF by default. With no computer reading them, every message waits about
// two seconds before giving up, which froze the board for 2 to 8 seconds around each button press. Set to 1
// only while the Serial Monitor is open.
#ifndef DEBUG_SERIAL
#define DEBUG_SERIAL 0
#endif
#if DEBUG_SERIAL
#define LOGLN(x) Serial.println(x)
#define LOGF(...) Serial.printf(__VA_ARGS__)
#else
#define LOGLN(x) do { } while (0)
#define LOGF(...) do { } while (0)
#endif

// 1 = play Neddy's voice through the speaker. 0 = words on screen only (the speaker stays silent and its
// amplifier off). It is ON from 2026-11-12, for boards with a working speaker. The first prototype's speaker
// wire is broken, and on it, after an answer was played, the microphone stopped delivering sound: put
// `#define PLAY_ANSWERS 0` in settings.h for such a board (settings.h is read first, so it wins).
#ifndef PLAY_ANSWERS
#define PLAY_ANSWERS 1
#endif

// ---------------------------------------------------------------- screen
Arduino_DataBus *bus = new Arduino_ESP32QSPI(
  PIN_LCD_CS, PIN_LCD_SCLK, PIN_LCD_D0, PIN_LCD_D1, PIN_LCD_D2, PIN_LCD_D3);
Arduino_GFX *gfx = new Arduino_CO5300(bus, PIN_LCD_RESET, 0 /* rotation */, BOARD_W, BOARD_H,
                                      LCD_COL_OFFSET /* col_offset1 */, 0, 0, 0);

// ---------------------------------------------------------------- the screen (the drawing is in neddy_ui.h)
#include "neddy_ui.h"
#include "neddy_link.h"
#include "neddy_secure.h"   // the phone link's handshake and encryption (no Bluetooth pairing)
#include "neddy_scene.h"     // Neddy's animated scenes (recording, weather): JPEG frames in flash, decoded one at a time
#include "neddy_moment.h"    // his bigger moments (the start-up entrance, the knock): their frames and how they are drawn
#include "neddy_gadget.h"    // gadgets: small Lua programs the watch keeps and runs (src/lua is Lua 5.4)
#include "neddy_sfx.h"       // the whoosh and the glass "tink", made on the watch
#include "neddy_setup_page.h"
#include "neddy_raise.h"
#include "neddy_audio.h"               // the volume curve, bass cut and limiter for the small speaker
#include "neddy_wifi.h"                // the saved Wi-Fi networks and which one to try

// 1 = Neddy moves all the time (breathing, floating, glancing). 0 = still, except his eyes (and blinking).
#ifndef NEDDY_MOTION
#define NEDDY_MOTION 1
#endif

// Where the Wi-Fi comes from. Saved on the watch (from the QR setup) comes first. When nothing is saved, the watch uses WIFI_NAME and WIFI_PASSWORD from
// settings.h IF they have been edited (they aren't the placeholder text), which is handy while building it. Left as the placeholders, a new watch shows
// the QR code setup instead (this is how it ships). Add   #define NEDDY_FORCE_QR_SETUP 1   to settings.h to test the QR setup on a watch whose settings.h has a real Wi-Fi.
#ifndef NEDDY_USE_SETTINGS_WIFI
#define NEDDY_USE_SETTINGS_WIFI 1
#endif
#ifndef NEDDY_FORCE_QR_SETUP
#define NEDDY_FORCE_QR_SETUP 0
#endif

// Wi-Fi setup by Bluetooth: the QR code opens this page in the phone's browser (Chrome on Android), which sends the Wi-Fi to the watch over Bluetooth.
// (The page is apps/mobile/public/watch-setup.html on the web app. Tapping the setup screen switches to the temporary-Wi-Fi setup, which also works on iPhones.)
#ifndef NEDDY_SETUP_URL
#define NEDDY_SETUP_URL "https://neddy.neatoventures.com/watch-setup.html"
#endif
#ifndef NEDDY_BLE_FIRST
#define NEDDY_BLE_FIRST 1
#endif
#define NEDDY_BLE_SERVICE "111f83b7-253c-4cfd-b6b6-fd7bbea9386e"
#define NEDDY_BLE_NETWORKS "050b61c0-03c6-4c9f-b99e-36ed8f21a8bf"
#define NEDDY_BLE_CREDENTIALS "0a64e3d3-8962-4e04-b0d4-fb91697267a0"
#define NEDDY_BLE_STATUS "8a419340-a280-4e28-b58d-509c475bbcfa"

// 1 = show the small lines of numbers (Wi-Fi, microphone, timings) at the bottom of the screen.
#ifndef NEDDY_DIAG
#define NEDDY_DIAG 0
#endif

// 1 = show a line of idle-face numbers at the bottom (test builds only: f = frames drawn last second, r = ms to draw one; it is small and hard to read, so it is off now).
#ifndef NEDDY_IDLE_DEBUG
#define NEDDY_IDLE_DEBUG 0
#endif

// 1 = while raise-to-wake is on, show what the motion chip reads on the first line at the bottom ("imu6B x y z m10 r2/1": the three axes and the overall size
// in tenths of a g, raises seen, times the screen was brightened) and read the chip all the time, so a raise is counted even on a bright screen.
// This is ON while raise-to-wake is being tried out on the real board; set it to 0 once it works.
// The line shows on the normal screen only (not on the clock face), so while testing say "turn off the idle screen on my watch" first.
#ifndef NEDDY_RAISE_DEBUG
#define NEDDY_RAISE_DEBUG 0
#endif

// 1 = while auto-rotate is being tried out, show what the motion chip reads on the first line at the bottom ("rot1 r+9 d-1 f+2": the turn,
// then gravity toward the screen's right, down and through the glass, in tenths of a g). Upright, d should read about +9 or +10; held with the
// big button pointing at the floor, r should be positive. If not, change NEDDY_ROT_* in settings.h (see the motion chip notes below).
#ifndef NEDDY_ROTATE_DEBUG
#define NEDDY_ROTATE_DEBUG 0                     // (off: the owner checked auto-rotate on the real watch, 2026-11-30)
#endif

static void outBlit(int x, int y, int w, int h, uint16_t *px) { gfx->draw16bitRGBBitmap(x, y, px, w, h); }
static void outFill(int x, int y, int w, int h, uint16_t colour) { gfx->fillRect(x, y, w, h, colour); }
static bool uiActive = false;   // true while Neddy's own screen (neddy_ui.h) owns the display
static bool fingerDown = false;   // a finger is on the glass now (auto-rotate never turns the picture under it)
static void uiMarksOff();
static void clearScreen() { uiMarksOff(); gfx->fillScreen(0); }   // (a screen drawn outside the UI: the button marks go until the UI is back)

enum Mode { M_BOOT, M_WIFI, M_PAIR, M_LINK, M_READY, M_LISTEN, M_THINK, M_SPEAK, M_PROBLEM };
static Mode mode = M_BOOT;

static Preferences prefs;
static String deviceToken;
static String deviceName = "Neddy";
static String serverUrl;  // https://host
static String wifiSsid, wifiPass;   // the Wi-Fi being joined or in use (one of the saved ones)
// The saved Wi-Fi networks (up to five: home, a phone's hotspot, the office; neddy_wifi.h). The watch joins whichever one it can see, strongest first.
// With none in range it carries on without Wi-Fi (the menu, the clock and Record still work) and looks again now and then: 20 s, 40, 80, 160, then
// every 5 minutes, with the radio off in between. A press of the talk button makes it look at once.
static WifiList wifiList;
static bool wifiAway = false;          // it looked and found no saved Wi-Fi it could join: carrying on without one
static bool wifiEverJoined = false;    // joined a Wi-Fi since this start (until then the "Joining Wi-Fi" screen shows while it looks)
static bool wifiFromSettings = false;  // the network in settings.h, used when nothing has been saved by the setup
enum { WJ_IDLE, WJ_SCAN, WJ_TRY };     // the look for a Wi-Fi (wifiTurn): resting, scanning, trying one
static int wj = WJ_IDLE, wjLooks = 0;  // wjLooks: looks that found nothing, since starting (a recording made without Wi-Fi waits for one)
static unsigned long wjNext = 0;       // when the next look may start
static bool recAutoArmed = false;      // Wi-Fi came back with a recording waiting: it is sent once the link is up
static bool wifiAddAsked = false;      // "Add Wi-Fi" (the menu or by voice): the watch restarted to open the Wi-Fi setup
static void wifiAddStart();
static void wifiSaveList();
static void wifiAppMessage(const String &kind, const String &text);

static WebSocketsClient ws;
static bool wsUp = false;
// Everything to Neddy goes through these two: the websocket on Wi-Fi, or the Bluetooth link to the phone app (see "Phone link" below).
static void netText(const char *text);
static void gadOnList(const String &text);       // (gadgets, below startSocket)
static void gadOnPart(const String &text);
static int gadSoundN = 0;                          // a gadget sound still being fed to the speaker (0: none)
static void netAudio(const int16_t *mono, size_t frames);
static void phoneTurn();
static bool onPhone = false;   // talking to Neddy through the phone right now (see "Phone link")
// Settings > Phone only: Wi-Fi stays off and the linked phone carries the link (saved on the watch as "ponly", so it holds
// through a restart; the server keeps a copy for voice). Turned off by itself if the phone is forgotten.
static bool phoneOnly = false;
static void phoneOnlySet(bool on, bool fromServer);
static void phoneOnlyApply(bool on);
// A change made on the watch that the server hasn't said back yet (saved, so a restart keeps it): it is sent again on every
// connection, and the server's older value is ignored until a push agrees (or that value would switch the link back).
static bool phoneOnlyUnconfirmed = false;
static unsigned long phoneOnlySentAt = 0;   // when the watch last sent its own value: a disagreeing push older than ~30 s after it is a newer choice
static int phoneOnlyWant = -1;              // a value from the server (voice), applied once Neddy's answer has finished playing
static bool phoneNoNet = false;                  // the app says the phone can't reach Neddy (no internet)
static bool phoneRefused = false;                // Neddy refused the token (the watch was removed): no more hand-overs until a restart or a new link
static bool phoneRunning = false;    // the Bluetooth service for the phone is up and advertising
static bool phoneKnown = false;      // a phone is linked: the watch has its link key, and the server says a phone is signed in for it or one has linked here
static bool phoneEverLinked = false; // a phone has proved itself here at least once ("lkok"): linked, even if the server's count hasn't arrived
// The link key from the person's Neddy account ("lk" in the watch's memory) and how many phones are signed in to use it ("lkp"); the
// server sends both each time the watch connects, and again when a phone is linked or removed in the app (docs/WATCH-BLUETOOTH-PLAN.md).
static LinkSecure phoneSec = {};
static int linkPhones = 0;
static bool quietStart = false;          // this start is the quiet restart for Bluetooth: no entrance (it may be in a pocket)
static bool phoneRekey = false;          // the key changed: the phone connected now is let go, to shake hands with the new one
static uint32_t phoneTurnedAway = 0;    // phones that didn't hold the key since the start (Info > Phone says so)
static volatile bool phoneConnected = false;
// Battery saver (the person's setting, also the default): the Wi-Fi radio sleeps between messages and the processor runs at 160 MHz instead of 240.
// Neddy's first word may come a moment later. The server says it with the idle facts ("bs"); the watch also tells the server how it is doing (statusLoop).
#ifndef NEDDY_BATTERY_SAVER
#define NEDDY_BATTERY_SAVER 1
#endif
static bool batterySaver = NEDDY_BATTERY_SAVER != 0;
static int statPct = -1, statMv = 0, wsConnects = 0;
static bool statCharging = false, statUsb = false;
static bool statRead = false;                     // the power chip has been read once (until then, plugged in or not is unknown)
static bool statFull = false;                     // the power chip says charging is done (its gauge can stop at 99%)
// All-day sleep (the "sleep when idle" setting, on with the battery saver): once the screen has been dark for a minute on battery, the watch turns its Wi-Fi
// off and sleeps in naps: 100 ms ones while raise-to-wake watches the motion chip, half-second ones otherwise (a press of either button or a
// touch wakes it at once; the power chip's key note is read between naps). The touch chip scans slowly and the speaker chip waits in its
// standby meanwhile; after 20 minutes dark it goes into deep rest (deepRestOn below). A press that needs Neddy
// (BOOT, a touch-and-hold, a recording to send) turns Wi-Fi back on; it takes a few seconds to join. Neddy can't reach the watch while it sleeps.
#define NEDDY_NAP 1
#define NAP_WIFI_OFF_AFTER_MS 60000UL
#define NAP_TICK_US 100000
#define NAP_TICK_LONG_US 500000           // when raise-to-wake isn't watching: a button or a touch wakes it at once anyway, so it looks around less often
static bool napEnabled = NEDDY_NAP != 0;
static bool napWifiOff = false;
static unsigned long napDarkSince = 0;
static int napSleeps = 0, napWakes = 0;
// Deep rest (on with the all-day sleep, the person's "deep rest" setting): after 20 minutes with the screen dark on battery, every chip
// that can sleep does (screen, touch, motion, speaker, microphone) and the processor goes into deep sleep (about 10 uA instead of the
// nap's milliamps). Only a press of the small button (BOOT) or the big one (PWR, where its own pin sees it) wakes it: the watch starts
// again quietly (no entrance), keeps the time from the chip's own clock and joins Wi-Fi in a few seconds. A touch or a raise doesn't.
#define DEEP_REST_AFTER_MS (20UL * 60UL * 1000UL)
static bool deepRestOn = true;            // "dr" in the idle facts; kept in prefs ("drest") for a start without Wi-Fi
static RTC_DATA_ATTR uint32_t restCount = 0, restSecs = 0, restAt = 0;   // deep rests since the battery went in, their total length, and when the last began (UTC seconds)
static RTC_DATA_ATTR uint32_t restLastSecs = 0;   // how long the last deep rest lasted (seconds)
static RTC_DATA_ATTR char restLastWhy = 0;        // what ended it: 's' small button, 'b' big button, 't' its timer (an alarm), '?' something else
static bool wokeFromRest = false;         // this start is a wake from deep rest
static bool restButtonHeld = false;       // the small button that woke it is still down: not a press to talk until it is let go
static bool wokeForAlarm = false;         // this start is deep rest's own timer, for an alarm about to ring
// The watch's clock against Neddy's: the worst gap seen when Neddy's time arrived (after a nap or deep rest it shows how far the chip's
// own clock wandered while asleep), reported with the status so it can be measured on the real watch.
static int clockSkewWorst = 0;
static AlList alarmList = {};             // the alarms this watch rings (neddy_alarm.h; kept in prefs "alarms")
static void alarmsFromServer(const String &text);
static void clockChipSet(uint32_t utc);
// Sleep details found in other people's work on this same board: (1) the USB serial peripheral keeps light sleep from ever starting unless its pad is switched off
// first (only done when no USB cable is attached); (2) an I2S port that is switched on blocks light sleep too, so it is stopped while asleep and started again on waking;
// (3) the display chip is put into its own sleep (NEDDY_PANEL_SLEEP 1; set it to 0 if the screen ever stays black after waking).
#define NEDDY_PANEL_SLEEP 1
static bool napHw = false;                                // the I2S port is stopped and the processor slowed
static unsigned long long napAsleepUs = 0, napSinceUs = 0;   // how long it really slept since Wi-Fi went off (reported so a failed sleep can be seen)
static int napRefused = 0, lastNapPct = -1, lastNapRefused = 0;
// Settings changed on the watch while Wi-Fi was off: sent to Neddy once it is back (or the next idle push would undo them).
#define PEND_NONE (-32768)
static int pendSetting[13] = { PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE, PEND_NONE };
static unsigned long settingLocalAt = 0;   // when the person last changed a setting on the watch (an older echo from the server is ignored for a few seconds)
static bool settingsPending() { for (int k = 1; k <= 12; k++) if (pendSetting[k] != PEND_NONE) return true; return false; }
static const char *settingKey(int which) {
  switch (which) {
    case UI_SET_ANIM: return "animation";
    case UI_SET_FACE: return "face";
    case UI_SET_VOLUME: return "volume";
    case UI_SET_BRIGHT: return "brightness";
    case UI_SET_DIM: return "dimAfter";
    case UI_SET_OFF: return "screenOffAfter";
    case UI_SET_ACCENT: return "accent";
    case UI_SET_SAVER: return "batterySaver";
    case UI_SET_RAISE: return "raiseToWake";
    case UI_SET_DOUBLE: return "doublePress";
    case UI_SET_ROTATE: return "autoRotate";
    case UI_SET_PHONE: return "phoneOnly";
  }
  return nullptr;
}
// The speaker amplifier (pin 46) draws current all the time it is on. With the battery saver on, it is switched on only while there is sound to play
// (and for 4 seconds after), instead of all day. Without the saver it stays on, as before.
static volatile unsigned long paOnUntil = 0;
static bool paState = false;
static void paTick(bool soundNow) {
  if (!PLAY_ANSWERS) return;
  unsigned long now = millis();
  if (!batterySaver) { if (!paState) { digitalWrite(PIN_SPEAKER_AMP, HIGH); paState = true; } return; }
  if (soundNow) paOnUntil = now + 4000UL;
  bool want = soundNow || now < paOnUntil;
  if (want != paState) { digitalWrite(PIN_SPEAKER_AMP, want ? HIGH : LOW); paState = want; }
}
static bool micAsleep = false;
static void micWake();
static void applySaver(bool on) {
  batterySaver = on;
  uiSaver = on;                                      // the idle face dims sooner and the screen goes dark by itself
  if (!on && micAsleep) micWake();
  WiFi.setSleep(on);                                // modem sleep between messages
  setCpuFrequencyMhz(on ? 160 : 240);
  LOGF("[power] battery saver %s (Wi-Fi sleep %d, %d MHz)\n", on ? "on" : "off", on ? 1 : 0, (int)getCpuFrequencyMhz());
}
static String wsHeader;
static unsigned long wsFailures = 0;
static int wsRefused = 0;                         // connections in a row that Neddy answered "401: I don't know this key" (it was removed in the app)

// Audio
static I2SClass i2s;
static StreamBufferHandle_t playBuffer;
static volatile bool flushPlayback = false;
static const int SAMPLE_RATE = 16000;

// What Neddy said (shown on screen), and how fast she answered.
static String saying;
static unsigned long lastSpeechDraw = 0;
static unsigned long releasedAt = 0;
static long lastAnswerMs = -1;
// What the last press sent (shown on screen, so a quiet or missing microphone is easy to see).
static long pressBytes = 0, pressPeak = 0, pressMisses = 0;
static String lastPress;
static String lastPress2;
static String lastPress3;
// Where the time goes between presses: the longest turn of the main loop, of the connection's own work,
// of the idle microphone read and of starting a press; and how long a press was held without starting.
static unsigned long maxLoop = 0, maxWs = 0, maxIdle = 0, maxStart = 0, loopPrev = 0, blockedMs = 0, blockedPrev = 0;
static unsigned long tSnd = 0, tMode = 0, tTrash = 0, maxCb = 0, lastRxAt = 0, quietAtPress = 0;
static String lastPress4;
static char blockedWhy = '-';  // L = link down, P = a problem screen was showing
// Why the board last started (power on, a crash, a watchdog, low power...) and how many starts since power-up.
static RTC_DATA_ATTR int bootCount = 0;
static String resetWhy;
static int wsDrops = 0;               // times the connection to Neddy dropped
static unsigned long wsDropAt = 0;     // when the last drop happened
static long wsBackMs = -1;             // how long the last reconnect took
static const char *resetName(int r) {
  switch (r) {
    case ESP_RST_POWERON: return "power on";
    case ESP_RST_SW: return "software restart";
    case ESP_RST_PANIC: return "CRASH";
    case ESP_RST_INT_WDT: return "watchdog (interrupt)";
    case ESP_RST_TASK_WDT: return "watchdog (task)";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "LOW POWER";
    case ESP_RST_DEEPSLEEP: return "deep sleep";
    case ESP_RST_EXT: return "reset pin";
    default: return "other";
  }
}
// Where the watch last was (start-up step or part of the main loop), kept in memory that a crash or watchdog restart doesn't clear.
// The next "Starting" screen says it, so a board that crashes before it can say anything over USB still shows where (a photo is enough).
#define STEP_MAGIC 0x4E454444u
// Only whole 32-bit words go into this memory (a number for the step, not its text), so writing it is always safe on this chip.
static volatile RTC_NOINIT_ATTR uint32_t stepMagic;   // (volatile: each step is written when it happens, not moved by the compiler)
static volatile RTC_NOINIT_ATTR uint32_t stepCode;
static String lastStop;   // "Crashed at: speaker chip" when the last start ended in a crash; "" otherwise
static const char *const STEP_NAMES[] = {
  "screen", "settings", "audio port", "chip bus", "speaker chip", "mic chip", "play buffer", "play task", "touch", "recorder",
  "main loop", "recording", "sleep check", "Wi-Fi", "pairing", "connect", "connection", "touch read", "battery", "status",
  "PWR button", "motion chip", "recorder tick", "buttons", "drawing", "mic power",
  "Wi-Fi screen", "Wi-Fi radio", "CPU speed", "Wi-Fi join", "Bluetooth setup", "hotspot setup",
};
// The crash's own reason ("LoadProhibited", "Stack canary watchpoint triggered (loopTask)"...), saved by Arduino's panic hook
// as whole words, and the address it happened at.
static RTC_NOINIT_ATTR uint32_t panicMagic;
static RTC_NOINIT_ATTR uint32_t panicPc;
static RTC_NOINIT_ATTR uint32_t panicWords[10];   // up to 39 characters, 4 to a word
static String lastPanic;                           // "LoadProhibited at 4200ABCD" when the last start ended in a crash
static void IRAM_ATTR onPanic(arduino_panic_info_t *info, void *) {   // (in IRAM: it may run while flash is busy)
  uint32_t w[10] = { 0 };
  const char *r = info && info->reason ? info->reason : "";
  for (int i = 0; i < 39 && r[i]; i++) w[i / 4] |= (uint32_t)(uint8_t)r[i] << (8 * (i % 4));
  for (int i = 0; i < 10; i++) panicWords[i] = w[i];
  panicPc = info ? (uint32_t)(uintptr_t)info->pc : 0;
  panicMagic = STEP_MAGIC;
}
static uint32_t stepHash(const char *t) {   // FNV-1a: the same name always gives the same number
  uint32_t h = 2166136261u;
  while (*t) { h ^= (uint8_t)*t++; h *= 16777619u; }
  return h;
}
static inline void step(const char *where) {
  stepCode = stepHash(where);
  stepMagic = STEP_MAGIC;
#if DEBUG_SERIAL
  static int told = 0;                     // with messages on: each step's name, for the first 120 (the loop repeats them)
  if (told < 120) { told++; Serial.printf("[step] %s\n", where); }
#endif
}
static void readLastStop(int why) {
  bool crashed = why == ESP_RST_PANIC || why == ESP_RST_INT_WDT || why == ESP_RST_TASK_WDT || why == ESP_RST_WDT || why == ESP_RST_BROWNOUT;
  if (crashed && stepMagic == STEP_MAGIC) {
    const char *name = "an unknown step";
    for (const char *n : STEP_NAMES) if (stepHash(n) == stepCode) name = n;
    const char *what = why == ESP_RST_PANIC ? "Crashed" : (why == ESP_RST_BROWNOUT ? "Lost power" : "Froze");
    lastStop = String(what) + " at: " + name;
    if (why == ESP_RST_PANIC && panicMagic == STEP_MAGIC) {
      char t[41];
      for (int i = 0; i < 40; i++) { char c = (char)((panicWords[i / 4] >> (8 * (i % 4))) & 0xFF); t[i] = (c >= 32 && c <= 126) ? c : 0; if (!c) break; }
      t[40] = 0;
      char pc[12];
      snprintf(pc, sizeof(pc), "%08lX", (unsigned long)panicPc);
      lastPanic = String(t) + " " + pc;
    }
  }
  stepMagic = 0;
  panicMagic = 0;
  set_arduino_panic_handler(onPanic, NULL);
}
static unsigned long slowRead = 0, slowSend = 0;
static String micChip = "mic chip: not checked";
static bool waitingFirstSound = false;
static String problem;
static unsigned long problemUntil = 0;
// Something Neddy asked the watch to do (by voice or chat): done once its answer has finished playing.
enum { DO_NONE, DO_RECORD, DO_SCREEN_OFF, DO_ADD_WIFI, DO_POWER_OFF, DO_DEMO, DO_TOUR, DO_TORCH, DO_TORCH_OFF };
static bool tourWanted = false;                   // the first-run tour should start once the watch is ready (just paired, or asked for by voice)
static String tourName;                          // what to call them (the idle fact "nm")
static void tourRestarted();
static bool idleSeen = false;                     // the first idle facts have come (they carry the name; up to ~8 s after connecting)
static int pendingDo = DO_NONE, pendingDoMode = 0;
static unsigned long pendingDoAt = 0;
// When Neddy's voice last arrived from the server. A requested action waits for his reply to it, and his voice always comes before
// a moment: the demo once started in the pause before he answered, and his words then shared the speaker with its sounds (choppy).
static volatile uint32_t voiceAt = 0;
static bool voiceSince(uint32_t t0) { return voiceAt != 0 && (int32_t)(voiceAt - t0) > 0; }
static bool socketStarted = false;

// ---------------------------------------------------------------- tiny helpers
// The screen's built-in font only has plain letters: curly quotes and dashes become plain ones.
static String plain(const String &in) {
  String out;
  for (size_t i = 0; i < in.length(); i++) {
    uint8_t c = (uint8_t)in[i];
    if (c < 0x80) {
      out += (char)c;
    } else if (c == 0xE2 && i + 2 < in.length() && (uint8_t)in[i + 1] == 0x80) {
      uint8_t d = (uint8_t)in[i + 2];
      if (d == 0x98 || d == 0x99) out += '\'';
      else if (d == 0x9C || d == 0x9D) out += '"';
      else if (d == 0x93 || d == 0x94) out += '-';
      i += 2;
    } else {
      // Skip the rest of a multi-byte character.
      while (i + 1 < in.length() && ((uint8_t)in[i + 1] & 0xC0) == 0x80) i++;
    }
  }
  return out;
}

// Reads  "key":"value"  out of a small JSON text (no library needed for answers this simple).
static String jsonString(const String &body, const char *key) {
  String find = String("\"") + key + "\":\"";
  int at = body.indexOf(find);
  if (at < 0) return "";
  at += find.length();
  String out;
  while (at < (int)body.length()) {
    char c = body[at++];
    if (c == '\\' && at < (int)body.length()) {
      char n = body[at++];
      if (n == 'u' && at + 4 <= (int)body.length()) {
        long cp = strtol(body.substring(at, at + 4).c_str(), NULL, 16);
        at += 4;
        if (cp < 0x80) out += (char)cp;
        else if (cp == 0x2018 || cp == 0x2019) out += '\'';
        else if (cp == 0x201C || cp == 0x201D) out += '"';
        else if (cp == 0x2013 || cp == 0x2014) out += '-';
        else if (cp == 0x2026) out += "...";
        else if (cp == 0xA0) out += ' ';
      } else {
        out += (n == 'n') ? ' ' : n;
      }
    } else if (c == '"') {
      break;
    } else {
      out += c;
    }
  }
  return out;
}

// Reads  "key":123  (a whole number, maybe negative) out of a small JSON text; `none` when it isn't there.
// The power chip (AXP2101, I2C 0x34) knows the battery: status byte 0x00 (bit 3 = a battery is there), status 0x01 (bits 6:5 = 01 while charging)
// and the percent at 0xA4. Read once every 30 seconds; a failed read leaves the last answer alone.
static bool pmuByte(uint8_t reg, uint8_t &value) {
  Wire.beginTransmission(0x34);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)0x34, (uint8_t)1) != 1) return false;
  value = Wire.read();
  return true;
}
// The PWR side button (GPIO10, high while pressed): a short press opens or closes the menu. Holding it about 6 seconds still powers the board off.
// Between presses the microphone is read only this often (ms); 0 = every turn of the loop, as before.
#define IDLE_MIC_EVERY_MS 120
static void recPwr();   // (in the recorder section below)
static void pmuWrite(uint8_t reg, uint8_t value);   // (just below)
// What a short press of PWR does.
static unsigned long pwrIgnoreUntil = 0;   // a press of the big button that stopped a moment isn't also a press for the menu
static int demoStep = 0;                   // the demo (Settings > Demo): 0 = none; else the step it's at (demoLoop, below)
static void demoEnd();
static void pwrShortPress(int src) {
  if (millis() < pwrIgnoreUntil) { LOGLN("[pwr] that press stopped a moment: nothing more"); return; }
  if (demoStep) { demoEnd(); return; }      // the big button stops the demo (and only that)
  if (uiTourOwns()) {                       // the tour: skip (first screen), or its lesson: the real menu opens, and the tour waits
    if (!uiPwrAccept(millis(), src)) return;
    const bool lesson = uiTour.step == UI_TOUR_MENU;
    uiTourPwr(millis());
    if (lesson) { uiMenuOpen(millis()); pwrIgnoreUntil = millis() + 400; }   // (a quick second press doesn't flash it shut or record)
    return;
  }
  if (!uiPwrAccept(millis(), src)) { LOGF("[pwr] the same press again (from the %s): counted once\n", src == UI_PWR_PIN ? "pin" : "power chip"); return; }
  if (uiRec.state != UI_RECS_OFF) recPwr();   // on a recording screen the button leaves it (never while recording or sending)
  else uiPwrPress(millis());                  // the launcher, a step back, a recording, or (pressed twice) the double-press action
}
// On some units the PWR button reaches only the power chip (AXP2101), not GPIO10. The chip keeps a note of each press in its second
// interrupt-status byte (0x49: bit 3 short press, bit 2 long press, bit 1 released, bit 0 pressed; writing a 1 clears a bit), once those
// are enabled in 0x41. Looked at every 40 ms. Returns true on a short press.
static bool pmuKeyShort() {
  static bool armed = false;
  static unsigned long last = 0;
  if (millis() - last < 40) return false;
  last = millis();
  uint8_t v = 0;
  if (!armed) {
    if (pmuByte(0x41, v)) {
      pmuWrite(0x41, v | 0x0F);
      armed = true;
      LOGLN("[pwr] power chip key watch on");
      // How long a press of the big button turns a switched-off watch on: 0x27 bits 1:0 (128 ms, 512 ms, 1 s, 2 s; XPowersLib's
      // setPowerKeyPressOnTime). Set to 512 ms, so "press it until the screen lights" is about half a second whatever the factory chose.
      if (pmuByte(0x27, v)) { uiInfo.pwrOnWas = v; pmuWrite(0x27, (uint8_t)((v & 0xFC) | 0x01)); LOGF("[pwr] power-on press was 0x%02X, now 512 ms\n", v); }
      if (pmuByte(0x49, v) && v) pmuWrite(0x49, v);   // forget the press that switched the watch on (it isn't a press for the menu)
    }
    return false;
  }
  if (!pmuByte(0x49, v) || v == 0) return false;
  pmuWrite(0x49, v);
  LOGF("[pwr] power chip key status 0x%02X\n", v);
  return (v & 0x08) != 0;
}
static void pwrLoop() {
  static bool was = false, first = true, skipRelease = false;
  static unsigned long downAt = 0, changed = 0;
#if DEBUG_SERIAL
  static unsigned long beat = 0;
  if (millis() - beat > 5000) {   // proof that these messages reach the Serial Monitor
    beat = millis();
    LOGF("[dbg] alive, PWR pin=%d\n", digitalRead(PIN_PWR_KEY));
  }
#endif
  if (pmuKeyShort()) pwrShortPress(UI_PWR_CHIP);
  bool raw = digitalRead(PIN_PWR_KEY) == HIGH;
  if (first) { first = false; was = raw; skipRelease = raw; }   // still held from switching the watch on: letting go isn't a press
  if (raw != was && millis() - changed > 30) {
    LOGF("[pwr] PWR pin is now %d\n", raw ? 1 : 0);
    changed = millis();
    if (raw) downAt = millis();
    else if (skipRelease) skipRelease = false;
    else if (millis() - downAt < 1200) pwrShortPress(UI_PWR_PIN);
    was = raw;
  }
}

// A fresh press of the big button while a moment plays (its pin, or the power chip's note on boards where only the chip sees it): the
// moment stops, and that press isn't taken for the menu afterwards. `pinHeld` starts true when the button is already down.
static bool momentPwr(bool &pinHeld) {
  const bool pin = digitalRead(PIN_PWR_KEY) == HIGH;
  if (!pin) pinHeld = false;
  if ((pin && !pinHeld) || pmuKeyShort()) { pwrIgnoreUntil = millis() + 1500; return true; }
  return false;
}

static void pmuWrite(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(0x34);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}
// Turn off (Info > Actions > TURN OFF, or by voice): the power chip cuts the power to everything, so nothing drains the battery.
// The AXP2101's "soft power off" is bit 0 of register 0x10 (what XPowersLib's shutdown() sets). A short press of the big button (its
// PWRON key) turns the watch on again. Untried on the boards until the owner's first run: if the chip doesn't switch off, the screen
// says so instead of pretending.
static void screenProblem(const String &title, const String &detail);
static void screenBoot(const String &line);
static bool recWaitingToSend();
static void setMode(int m);
static bool goodbyePlay(bool demo = false);
static int touchRead(int *x, int *y);
static void powerOffNow() {
  if (statUsb || statCharging) {                            // plugged in, the power chip keeps it on: say so at once instead of trying
    screenProblem("Unplug me first", "While I'm plugged in I stay on. Unplug the cable, then turn me off again.");
    delay(5000);
    mode = M_BOOT; setMode(wsUp ? M_READY : M_LINK);
    return;
  }
  screenProblem("Turning off", recWaitingToSend()
    ? "To turn me back on, press the " BTN_MENU " until the screen lights. Your recording stays on me and is sent then."
    : "To turn me back on, press the " BTN_MENU " until the screen lights.");
  if (wsUp) ws.disconnect();
  // The goodbye: not on a dark or dimmed screen (nobody would see it), and not on an almost empty battery (screen and speaker for
  // 5 s could brown it out into a restart instead of off).
  const bool bye = prefs.getBool("intro", true) && !uiScreenOff && !uiDimmed && !(statPct >= 0 && statPct < 5);
  delay(bye ? 4000 : 2500);                                 // time to read how to turn it back on
  if (bye) goodbyePlay();                                   // Neddy waves and flies off; the screen is black when he's gone
  // Let go of everything first: the power chip may switch straight back on if its key (the big button) is still held as the power
  // goes, and a skip with the big button is exactly that press.
  { const uint32_t t0 = millis(); int tx, ty; while (millis() - t0 < 2000 && (digitalRead(PIN_PWR_KEY) == HIGH || digitalRead(0) == LOW || touchRead(&tx, &ty) == 1)) delay(10); }   // (0: BOOT, the small button)
  uint8_t v = 0;
  if (pmuByte(0x10, v)) pmuWrite(0x10, v | 0x01);
  delay(1500);                                              // still here: the chip didn't switch off (USB power can keep it on)
  uint8_t s1 = 0;
  const bool usbNow = (pmuByte(0x00, s1) && (s1 & 0x20)) || statUsb;   // (a cable may have gone in meanwhile)
  screenProblem("Couldn't turn off", usbNow ? "Unplug the cable, then try again." : "It didn't switch off, so it restarts instead.");
  delay(5000);
  ESP.restart();
}
// Reads the power chip (AXP2101) every 30 s (the first two looks come sooner): percent, charging, USB, battery volts. Without a battery
// reading the watch says so on screen, with the two raw status bytes, so a wrong register shows up at once.
static void batteryLoop() {
  static uint32_t last = 0;
  static int looks = 0;
  static bool adcOn = false;
  static uint32_t lastUsbLook = 0;
  uint32_t now = millis();
  if (now < 3000UL) return;
  // While the screen is on, a quick look at the USB bit every second: a cable going in or out is read at once (the charging moment
  // starts while they're still looking), not up to 30 s later.
  bool usbChanged = false;
  if (adcOn && !uiScreenOff && now - lastUsbLook >= 1000UL) {
    lastUsbLook = now;
    uint8_t q = 0;
    if (pmuByte(0x00, q) && (((q & 0x20) != 0) != statUsb)) usbChanged = true;
  }
  if (!usbChanged && last != 0 && now - last < (looks < 3 || napWifiOff ? 5000UL : 30000UL)) return;   // (asleep: look every 5 s, so a USB cable is noticed quickly)
  last = now;
  uint8_t v = 0;
  if (!adcOn) {                                          // switch on the chip's battery and USB voltage measuring, and battery detection
    if (pmuByte(0x30, v)) pmuWrite(0x30, v | 0x05);
    if (pmuByte(0x68, v)) pmuWrite(0x68, v | 0x01);
    adcOn = true;
    return;
  }
  uint8_t s1 = 0, s2 = 0, hi = 0, lo = 0, gauge = 0;
  if (!pmuByte(0x00, s1) || !pmuByte(0x01, s2)) return;
  looks++;
  bool vbus = (s1 & 0x20) != 0;
  int mv = 0;
  if (pmuByte(0x34, hi) && pmuByte(0x35, lo)) mv = ((hi & 0x3F) << 8) | lo;
  bool present = (s1 & 0x08) != 0 || (mv >= 2800 && mv <= 4600);
  int pct = -1;
  if (present) {
    if (pmuByte(0xA4, gauge) && gauge > 0 && gauge <= 100) pct = gauge;
    else if (mv >= 2800) pct = (mv - 3300) * 100 / 900 < 0 ? 0 : ((mv - 3300) * 100 / 900 > 100 ? 100 : (mv - 3300) * 100 / 900);
    else pct = 0;
  }
  int cs = s2 & 0x07;
  bool charging = present && ((((s2 >> 5) & 0x03) == 0x01) || (cs >= 1 && cs <= 4));
  LOGF("[batt] status0=0x%02X status1=0x%02X battery_mV=%d present=%d percent=%d charging=%d usb=%d\n", s1, s2, mv, present ? 1 : 0, pct, charging ? 1 : 0, vbus ? 1 : 0);
  statPct = pct; statMv = mv; statCharging = charging; statUsb = vbus; statRead = true; statFull = present && vbus && cs == 4;
  uiSetBattery(pct, charging, s1, s2, mv, vbus);
}

// Tells the server how the watch is doing (battery, power source, Wi-Fi strength, how long it has been on, how often it reconnected, whether the saver is on):
// about 30 s after it connects, then every 5 minutes. Small, and only while the connection to Neddy is up. The server keeps the last one and logs each.
static void statusLoop() {
  static unsigned long lastSent = 0;
  static bool first = true;
  if (!wsUp) { first = true; return; }
  unsigned long now = millis();
  if (lastSent == 0) lastSent = now;
  if (now - lastSent < (first ? 30000UL : 300000UL)) return;
  lastSent = now; first = false;
  String m = String("{\"type\":\"device.status\"");
  if (statPct >= 0) m += String(",\"battery\":") + statPct;
  if (statMv > 0) m += String(",\"mv\":") + statMv;
  m += String(",\"charging\":") + (statCharging ? 1 : 0) + ",\"usb\":" + (statUsb ? 1 : 0);
  if (phoneKnown) m += ",\"phone\":1";                     // a phone is linked for when there's no Wi-Fi
  if (onPhone) m += ",\"via\":\"phone\"";                  // through the phone's Bluetooth link (no Wi-Fi strength to give)
  else m += String(",\"rssi\":") + (int)WiFi.RSSI();
  m += String(",\"up\":") + (now / 1000) + ",\"connects\":" + wsConnects + ",\"saver\":" + (batterySaver ? 1 : 0);
  if (lastNapPct >= 0) m += String(",\"nap\":") + lastNapPct + ",\"rej\":" + lastNapRefused;   // how much of the last Wi-Fi-off stretch the processor really slept
  if (restCount) m += String(",\"rest\":") + restCount + ",\"restMin\":" + (restSecs / 60);         // deep rests since the battery went in, and their minutes
  if (restLastWhy) m += String(",\"restLast\":") + restLastSecs + ",\"restWhy\":\"" + restLastWhy + "\"";   // the last one: how long, and what ended it
  if (clockSkewWorst) m += String(",\"skew\":") + clockSkewWorst;                                    // the watch's clock against Neddy's, worst since it started
  if (alarmList.n) m += String(",\"alarms\":") + alarmList.n;
  m += "}";
  netText(m.c_str());
}

// ---------------------------------------------------------------- the motion chip, for raise-to-wake
// The board has a QMI8658 (accelerometer + gyroscope) on the same I2C bus, normally at 0x6B. Only the accelerometer is used, and only while the
// person has raise-to-wake turned on (the setting arrives with the idle facts; off, the chip is stopped). The registers below come from the chip's
// datasheet and were NOT yet checked on the real board when this was written, so: the chip's ID is checked first, the byte order is checked against
// gravity, and a test build (NEDDY_RAISE_DEBUG 1) shows what the chip reads on the first line at the bottom. With the watch lying flat on a table the axis that
// points through the screen must read +10 or -10 (which sign doesn't matter: the detector ignores it) and m (the overall size) must read about 10.
// If another axis reads 10 instead of z, set NEDDY_IMU_UP_AXIS (0 = x, 1 = y, 2 = z). See neddy_raise.h for the rule.
#ifndef NEDDY_IMU_UP_AXIS
#define NEDDY_IMU_UP_AXIS 2
#endif
static uint8_t imuAddr = 0;
static bool imuOn = false, imuBig = false;       // the chip is measuring; its bytes come high byte first
static RaiseDetector raiseDet;

static bool imuReadAt(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(addr, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) buf[i] = Wire.read();
  return true;
}
static bool imuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(imuAddr);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}
// Three axes in milli-g (1000 = 1 g). The chip counts 16384 per g in its +-2 g range. All zeros means it has no reading yet.
static bool imuSample(int g[3], bool big) {
  uint8_t b[6];
  if (!imuReadAt(imuAddr, 0x35, b, 6)) return false;
  if ((b[0] | b[1] | b[2] | b[3] | b[4] | b[5]) == 0) return false;
  for (int i = 0; i < 3; i++) {
    uint16_t raw = big ? (uint16_t)((b[2 * i] << 8) | b[2 * i + 1]) : (uint16_t)(b[2 * i] | (b[2 * i + 1] << 8));
    g[i] = (int)((int16_t)raw) * 1000L / 16384;
  }
  return true;
}
// Finds the chip, sets the accelerometer going (+-2 g, 125 readings a second) and settles the byte order by which reading adds up to about 1 g.
static bool imuStart() {
  static const uint8_t addrs[2] = { 0x6B, 0x6A };
  imuAddr = 0;
  for (int i = 0; i < 2 && !imuAddr; i++) {
    uint8_t id = 0;
    if (imuReadAt(addrs[i], 0x00, &id, 1) && id == 0x05) imuAddr = addrs[i];   // WHO_AM_I
  }
  if (!imuAddr) return false;
  imuWrite(0x60, 0xB0);   // reset
  delay(30);
  imuWrite(0x02, 0x40);   // CTRL1: step through the registers on a block read, low byte first
  imuWrite(0x03, 0x06);   // CTRL2: accelerometer +-2 g, 125 readings a second
  imuWrite(0x08, 0x01);   // CTRL7: accelerometer on, gyroscope off
  long little = 0, bigger = 0; int got = 0;
  for (int tries = 0; tries < 12 && got < 5; tries++) {
    delay(12);
    int a[3], b[3];
    if (!imuSample(a, false) || !imuSample(b, true)) continue;
    little += labs(raiseMag(a[0], a[1], a[2]) - 1000);
    bigger += labs(raiseMag(b[0], b[1], b[2]) - 1000);
    got++;
  }
  imuBig = got > 0 && bigger < little;
  imuOn = true;
  LOGF("[imu] QMI8658 at 0x%02X, %s byte order (off from 1 g: %ld vs %ld over %d looks)\n", imuAddr, imuBig ? "high-first" : "low-first", little, bigger, got);
  return true;
}
// Called every turn of the loop. Reads the chip about 30 times a second, and only while something is dimmed (a bright screen has nothing to wake),
// or all the time in a test build (NEDDY_RAISE_DEBUG 1) so the readout and the raise count are live.
static bool gadMotionWanted = false;             // a gadget that shakes or tilts is open (it reads the chip itself: gadMotionLoop)
static void raiseLoop() {
  static uint32_t lastPoll = 0, retryAt = 0, lastNote = 0, lastGood = 0;
  static bool wasNeeded = false;
  static int seen = 0, g[3] = { 0, 0, 0 };
  uint32_t now = millis();
  if (!uiIdle.raise && !(NEDDY_ROUND && uiIdle.rotate && !uiScreenOff) && !gadMotionWanted) {   // nothing needs it (auto-rotate only reads it while the screen is lit): the chip stops measuring
    if (imuOn) { imuWrite(0x08, 0x00); imuWrite(0x02, 0x41); imuOn = false; wasNeeded = false; }   // (CTRL1 bit 0: its own clock off too, the data sheet's power-down)
    if (NEDDY_RAISE_DEBUG) snprintf(uiImuDbg, sizeof(uiImuDbg), "raise to wake: off");
    return;
  }
  if (!imuOn) {
    if (now < retryAt) return;
    if (!imuStart()) {
      retryAt = now + 30000UL;
      if (NEDDY_RAISE_DEBUG) snprintf(uiImuDbg, sizeof(uiImuDbg), "motion chip: not found");
      return;
    }
    lastGood = now;
  }
  if (!uiIdle.raise) { wasNeeded = false; return; }               // (on only for auto-rotate: rotateLoop reads it)
  if (!(uiWantsRaise() || NEDDY_RAISE_DEBUG != 0)) { wasNeeded = false; return; }
  if (!wasNeeded) { raiseReset(raiseDet); wasNeeded = true; }
  if (now - lastPoll >= 33) {
    lastPoll = now;
    if (imuSample(g, imuBig)) {
      lastGood = now;
#if DEBUG_SERIAL
      {                                                           // every real movement, as it happens (readings in thousandths of a g)
        static int pg[3] = { 0, 0, 0 };
        static uint32_t lastMove = 0;
        int d = (g[0] > pg[0] ? g[0] - pg[0] : pg[0] - g[0]) + (g[1] > pg[1] ? g[1] - pg[1] : pg[1] - g[1]) + (g[2] > pg[2] ? g[2] - pg[2] : pg[2] - g[2]);
        if (d > 250 && now - lastMove >= 150) { lastMove = now; LOGF("[raise] moving: x=%d y=%d z=%d mg, screen dimmed=%d\n", g[0], g[1], g[2], uiDimmed ? 1 : 0); }
        pg[0] = g[0]; pg[1] = g[1]; pg[2] = g[2];
      }
#endif
      if (raiseFeed(raiseDet, now, g[NEDDY_IMU_UP_AXIS], raiseMag(g[0], g[1], g[2]))) { seen++; LOGF("[raise] a raise was seen (screen dimmed: %d)\n", uiDimmed ? 1 : 0); uiRaise(now); }
    }
  }
#if DEBUG_SERIAL
  static uint32_t lastLog = 0;
  if (now - lastLog >= 1000) {                                    // once a second: is it on, is the chip answering, what does it read, is the screen dimmed
    lastLog = now;
    LOGF("[raise] setting=%d chip=%d dimmed=%d g=%d,%d,%d (tenths of a g /10) seen=%d brightened=%d\n", uiIdle.raise ? 1 : 0, imuOn ? 1 : 0, uiDimmed ? 1 : 0,
         g[0] / 100, g[1] / 100, g[2] / 100, seen, uiRaises);
  }
#endif
  if (NEDDY_RAISE_DEBUG && now - lastNote >= 400) {
    lastNote = now;
    if (now - lastGood > 1500) snprintf(uiImuDbg, sizeof(uiImuDbg), "imu%02X: no readings", imuAddr);
    else snprintf(uiImuDbg, sizeof(uiImuDbg), "imu%02X x%+d y%+d z%+d m%d r%d/%d", imuAddr, g[0] / 100, g[1] / 100, g[2] / 100, raiseMag(g[0], g[1], g[2]) / 100, seen, uiRaises);
    uiDiagDirty = true;
  }
}

// ---------------------------------------------------------------- auto-rotate (round watch)
// The picture flips between upright and upside down to stay readable (neddy_frame.h decides from gravity; no quarter turns). The motion chip is read only while the screen is lit;
// each time the screen wakes the picture starts upright (a watch on a wrist is looked at upright), and it never turns under a finger.
// Which of the chip's axes points along the screen is NOT yet checked on the real board: NEDDY_ROTATE_DEBUG shows the readings (see the top of
// this file). Each NEDDY_ROT_* names the chip axis (0 x, 1 y, 2 z) that points to the screen's right / down, and its sign (+1 or -1).
// 2026-11-28: the first guess (right = chip x, down = chip y) showed the picture a quarter turn clockwise on the owner's round watch held
// upright, so the chip's x runs along the screen's up-down line: down = chip x, right = chip y. Auto-rotate now only flips upright/upside down.
#ifndef NEDDY_ROT_RIGHT_AXIS
#define NEDDY_ROT_RIGHT_AXIS 1
#endif
#ifndef NEDDY_ROT_RIGHT_SIGN
#define NEDDY_ROT_RIGHT_SIGN -1
#endif
#ifndef NEDDY_ROT_DOWN_AXIS
#define NEDDY_ROT_DOWN_AXIS 0
#endif
#ifndef NEDDY_ROT_DOWN_SIGN
#define NEDDY_ROT_DOWN_SIGN -1
#endif
#if NEDDY_ROUND
static FrOrient orient;
static void rotateLoop() {
  static uint32_t lastPoll = 0, lastNote = 0;
  static bool wasAwake = false;
  uint32_t now = millis();
  bool awake = uiActive && !uiScreenOff && !uiDimmed;
  if (!uiIdle.rotate) { if (frRot) uiTurn(0); wasAwake = awake; if (NEDDY_ROTATE_DEBUG && uiImuDbg[0] != 'a') { snprintf(uiImuDbg, sizeof(uiImuDbg), "auto-rotate: off"); uiDiagDirty = true; } return; }
  if (!awake) { wasAwake = false; return; }
  if (!wasAwake) { wasAwake = true; frOrientReset(orient); if (frRot) uiTurn(0); }
  if (!imuOn) { if (NEDDY_ROTATE_DEBUG && now - lastNote >= 1000) { lastNote = now; snprintf(uiImuDbg, sizeof(uiImuDbg), "rot: motion chip not found"); uiDiagDirty = true; } return; }
  if (now - lastPoll < 50) return;
  lastPoll = now;
  int g[3];
  if (!imuSample(g, imuBig)) return;
  // The chip reads "up" (it feels the push against gravity), so gravity's direction is the opposite.
  int right = -NEDDY_ROT_RIGHT_SIGN * g[NEDDY_ROT_RIGHT_AXIS], down = -NEDDY_ROT_DOWN_SIGN * g[NEDDY_ROT_DOWN_AXIS], face = g[NEDDY_IMU_UP_AXIS];
  if (!fingerDown && uiCalm() && !uiGadOn) {                    // never under a finger, nor while talking, thinking or answering, nor in a gadget (it reads the tilt itself)
    int k = frOrientFeed(orient, frRot, now, right, down, face);
    if (k != frRot) { LOGF("[rotate] turn %d -> %d (right %d, down %d, face %d mg)\n", frRot, k, right, down, face); uiTurn(k); }
  }
  if (NEDDY_ROTATE_DEBUG && now - lastNote >= 400) {
    lastNote = now;
    snprintf(uiImuDbg, sizeof(uiImuDbg), "rot%d r%+d d%+d f%+d", frRot, right / 100, down / 100, face / 100);
    uiDiagDirty = true;
  }
}
#else
static void rotateLoop() {}
#endif

static int jsonInt(const String &body, const char *key, int none) {
  String find = String("\"") + key + "\":";
  int at = body.indexOf(find);
  if (at < 0) return none;
  at += find.length();
  int end = at;
  if (end < (int)body.length() && body[end] == '-') end++;
  while (end < (int)body.length() && body[end] >= '0' && body[end] <= '9') end++;
  if (end == at || (end == at + 1 && body[at] == '-')) return none;
  return body.substring(at, end).toInt();
}

// Why the last request didn't get an answer, in words for the screen ("" when it did): the server's name didn't look up,
// or the secure connection's own error, with the watch's free memory (a secure connection needs about 40 KB).
static String netWhy;
static String httpPost(const String &path, const String &body, int &status) {
  netWhy = "";
  IPAddress ip;
  if (!WiFi.hostByName(NEDDY_SERVER, ip)) {
    status = -1;
    netWhy = "The server's name didn't look up on this Wi-Fi.";
    return "";
  }
  WiFiClientSecure client;
  client.setInsecure();  // Early testing: the connection is encrypted but the server's identity isn't checked yet.
  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(client, serverUrl + path)) {
    status = -1;
    netWhy = "The request couldn't be set up.";
    return "";
  }
  http.addHeader("Content-Type", "application/json");
  status = http.POST(body);
  if (status <= 0) {
    char e[64] = { 0 };
    client.lastError(e, sizeof(e));
    netWhy = String(e[0] ? e : "no secure connection") + " (" + ip.toString() + ", " + (int)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024) + " KB free)";
  }
  String answer = status > 0 ? http.getString() : String("");
  http.end();
  return answer;
}

// ---------------------------------------------------------------- screens
static String heard;            // what Neddy understood you said (small, grey)
static unsigned long dLoop = 0, dWs = 0, dIdle = 0, dStart = 0, lastDiag = 0;
static long dSentMs = 0, dPeak = 0;

static void screenBoot(const String &line) {
  uiActive = false;
  clearScreen();
  uiTextCentered(NFONT_TITLE, UI_CY - 90, "Neddy", uiAcc());
  uiTextCentered(NFONT_BODY, UI_CY + 40, line.c_str(), UI_GREY);
  if (lastStop.length()) uiTextCentered(NFONT_MID, UI_CY + 100, lastStop.c_str(), UI_AMBER);   // why the last start ended (a crash): see step()
  if (lastPanic.length()) { char t[48]; uiFit(t, sizeof(t), NFONT_MID, lastPanic.c_str(), NEDDY_ROUND ? 360 : 380); uiTextCentered(NFONT_MID, UI_CY + 140, t, UI_AMBER); }
  uiTextCentered(NFONT_MID, UI_H - (NEDDY_ROUND ? 70 : 52), (String("version ") + FIRMWARE_VERSION).c_str(), UI_GREY);
}

static void screenProblem(const String &title, const String &detail) {
  uiActive = false;
  clearScreen();
  uiTextCentered(NFONT_TITLE, NEDDY_ROUND ? 70 : 100, title.c_str(), UI_AMBER);
  // Each line steps at least the font's height, or the next line's background cuts off the one above's descenders ("may" read "mav").
  if (NEDDY_ROUND) uiParagraph(NFONT_MID, 130, detail.c_str(), UI_WHITE, 320, 9, NFONT_MID.h + 2);
  else uiParagraph(NFONT_BODY, 170, detail.c_str(), UI_WHITE, 340, 8, NFONT_BODY.h + 2);
  if (uiRec.state != UI_RECS_OFF) uiRec.full = true;   // a recording screen was under this: draw it again afterwards
}

static void screenPair(const String &code, int secondsLeft) {
  uiActive = false;
  clearScreen();
#if NEDDY_ROUND
  uiTextCentered(NFONT_MID, 64, "Pair me with Neddy", UI_WHITE);
  String shown = code.substring(0, 3) + " " + code.substring(3);
  uiTextCentered(NFONT_HUGE, 104, shown.c_str(), uiAcc());
  uiParagraph(NFONT_MID, 206, "In the Neddy app, go to You > Account > Your devices and type this code. Or say: pair my device.",
              UI_WHITE, 320, 6, 30);
  char buf[32];
  snprintf(buf, sizeof(buf), "Works for %d:%02d", secondsLeft / 60, secondsLeft % 60);
  uiTextCentered(NFONT_MID, UI_H - 76, buf, UI_GREY);
#else
  uiTextCentered(NFONT_TITLE, 50, "Pair me with Neddy", UI_WHITE);
  String shown = code.substring(0, 3) + " " + code.substring(3);
  uiTextCentered(NFONT_HUGE, 110, shown.c_str(), uiAcc());
  uiParagraph(NFONT_BODY, 220, "On your phone open Neddy, then You > Account > Your devices, and type this code. Or say to Neddy: pair my device.",
              UI_WHITE, 340, 5, NFONT_BODY.h + 2);
  char buf[32];
  snprintf(buf, sizeof(buf), "Works for %d:%02d", secondsLeft / 60, secondsLeft % 60);
  uiTextCentered(NFONT_MID, 440, buf, UI_GREY);
#endif
}

// The two small lines at the bottom: link, microphone, and how the last press went.
static void buildDiag() {
  char a[96], b[110];
  snprintf(a, sizeof(a), "Wi-Fi %d dBm  %s  drops %d  %s", (int)WiFi.RSSI(), micChip.c_str(), wsDrops, resetWhy.c_str());
  if (lastAnswerMs >= 0)
    snprintf(b, sizeof(b), "answer %.1f s  sent %ld ms  peak %ld  L%lu W%lu M%lu S%lu", lastAnswerMs / 1000.0, dSentMs, dPeak, dLoop, dWs, dIdle, dStart);
  else
    snprintf(b, sizeof(b), "sent %ld ms  peak %ld  L%lu W%lu M%lu S%lu", dSentMs, dPeak, dLoop, dWs, dIdle, dStart);
  uiSetDiag(a, b);
}

static void uiSync() {
  buildDiag();
  uiSetName(deviceName.c_str());
  uiSetWords(saying.c_str());
  uiSetHeard(heard.c_str());
}

static void screenState() {
  switch (mode) {
    case M_WIFI:
      if (uiRec.state != UI_RECS_OFF) break;   // a recording screen is up: Wi-Fi comes back quietly behind it
      uiActive = false;
      uiClearCard();
      clearScreen();
      uiTextCentered(NFONT_TITLE, UI_CY - 100, "Joining Wi-Fi", UI_WHITE);
      { char nm[48]; uiFit(nm, sizeof(nm), NFONT_BODY, wifiSsid.c_str(), NEDDY_ROUND ? 340 : 360); uiTextCentered(NFONT_BODY, UI_CY - 20, nm, UI_GREY); }
      break;
    case M_LINK:
    case M_READY:
    case M_LISTEN:
    case M_THINK:
    case M_SPEAK: {
      if (!uiActive) {
        uiActive = true;
        uiAll = true;
      }
      uiSetMode(mode == M_LINK ? UI_LINK : mode == M_LISTEN ? UI_LISTEN : mode == M_THINK ? UI_THINK : mode == M_SPEAK ? UI_SPEAK : UI_READY);
      uiSync();
      break;
    }
    default:
      if (uiRec.state != UI_RECS_OFF) break;
      uiActive = false;
      uiClearCard();
      clearScreen();
      break;
  }
}

// (An int, not Mode: the Arduino IDE writes a list of function names above the file's first line, before
// Mode exists, and a function using Mode there doesn't compile.)
static void setMode(int next) {
  if ((int)mode == next) return;
  mode = (Mode)next;
  LOGF("[mode] %d\n", (int)next);
  screenState();
}

// ---------------------------------------------------------------- audio
static es8311_handle_t codecHandle = NULL;
static unsigned long volLocalAt = 0;   // when the person last changed the volume on the watch (a slower echo from the server is ignored for a few seconds)
static int speakerVolume = SPEAKER_VOLUME;   // 0 to 100; Neddy's server sends the person's choice ("vol") with the idle facts
// Wakes the speaker's amplifier now. With the battery saver it sleeps until sound comes, and the first ~100 ms of sound are lost while
// it wakes: that swallowed the first knock (the owner heard one "dink" of two). A moment calls this as it starts, so every tink is heard.
static void speakerWake() {
  if (!PLAY_ANSWERS || speakerVolume <= 0) return;
  paOnUntil = millis() + 6000UL;
  if (!paState) { digitalWrite(PIN_SPEAKER_AMP, HIGH); paState = true; }
}
// Sets the speaker volume (only if the audio chip is up and the number changed). Called from the loop's own turn, like the other I2C reads.
static void applyVolume(int v) {
  if (v < 0) v = 0;
  if (v > 100) v = 100;
  uiVolume = v;                                     // what the menu's volume screen shows
  if (v == speakerVolume) return;
  speakerVolume = v;
  prefs.putInt("vol", v);                           // kept, so the start-up whoosh is silent on a muted watch before Neddy says the volume
  if (codecHandle) {
    esp_err_t e = es8311_voice_volume_reg_set(codecHandle, (uint8_t)audioVolumeReg(v));   // 100 = the chip's clean full level, never above (neddy_audio.h)
    LOGF("[audio] volume %d (%s)\n", v, e == ESP_OK ? "ok" : "failed");
  }
}
static esp_err_t codecSetup(es8311_handle_t handle);
static esp_err_t codecInit() {
  es8311_handle_t handle = es8311_create(0, ES8311_ADDRRES_0);
  ESP_RETURN_ON_FALSE(handle, ESP_FAIL, "codec", "es8311 create failed");
  codecHandle = handle;
  return codecSetup(handle);
}
// The speaker chip's own standby while the watch naps with its screen dark (Espressif's stop sequence, es8311.c), and its start again
// (the same steps as at power-on, a few milliseconds) when the screen comes back. The I2S port is stopped then anyway, so it plays nothing.
static bool codecAsleep = false;
static void codecSleep() {
  if (!codecHandle || codecAsleep) return;
  codecAsleep = es8311_suspend(codecHandle) == ESP_OK;
}
static void codecWake() {
  if (!codecHandle || !codecAsleep) return;
  codecAsleep = false;
  if (codecSetup(codecHandle) != ESP_OK) LOGLN("[audio] the speaker chip didn't start again after its standby");
}
static esp_err_t codecSetup(es8311_handle_t handle) {
  const es8311_clock_config_t clk = {
    .mclk_inverted = false,
    .sclk_inverted = false,
    .mclk_from_mclk_pin = true,
    .mclk_frequency = SAMPLE_RATE * 256,
    .sample_frequency = SAMPLE_RATE
  };
  ESP_RETURN_ON_ERROR(es8311_init(handle, &clk, ES8311_RESOLUTION_16, ES8311_RESOLUTION_16), "codec", "init failed");   // (not ESP_ERROR_CHECK: a chip that doesn't answer shows "Audio didn't start" instead of restarting forever)
  ESP_RETURN_ON_ERROR(es8311_sample_frequency_config(handle, clk.mclk_frequency, clk.sample_frequency),
                      "codec", "sample rate failed");
  ESP_RETURN_ON_ERROR(es8311_microphone_config(handle, false), "codec", "microphone failed");
  ESP_RETURN_ON_ERROR(es8311_voice_volume_reg_set(handle, (uint8_t)audioVolumeReg(speakerVolume)), "codec", "volume failed");
  ESP_RETURN_ON_ERROR(es8311_microphone_gain_set(handle, (es8311_mic_gain_t)MIC_GAIN), "codec",
                      "microphone gain failed");
  return ESP_OK;
}

// ---------------------------------------------------------------- the microphone chip
// This board's microphones go through a separate chip (an ES7210), not through the speaker chip.
// It must be told to start, or it sends nothing but zeros. The steps below follow Espressif's own
// driver for that chip (16 kHz, 16-bit, standard I2S, clock from the board's 4.096 MHz MCLK).
static bool es7210Write(uint8_t addr, uint8_t reg, uint8_t val) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static uint8_t micAddr = 0;
static unsigned long micUsedAt = 0;
static bool es7210Init() {
  uint8_t addr = 0;
  for (uint8_t a = 0x40; a <= 0x43; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      addr = a;
      break;
    }
  }
  if (!addr) {
    micChip = "mic chip: NOT FOUND";
    LOGLN("[mic] no ES7210 answered at 0x40-0x43");
    return false;
  }
  micAddr = addr;
  micAsleep = false;
  int bad = 0;
  auto w = [&](uint8_t reg, uint8_t val) {
    if (!es7210Write(addr, reg, val)) bad++;
  };
  w(0x00, 0xFF);  // reset
  w(0x00, 0x32);
  delay(10);
  w(0x09, 0x30);  // power-up timing
  w(0x0A, 0x30);
  w(0x23, 0x2A);  // high-pass filters
  w(0x22, 0x0A);
  w(0x21, 0x2A);
  w(0x20, 0x0A);
  w(0x11, 0x60);  // 16-bit, standard I2S
  w(0x12, 0x00);  // no TDM
  w(0x40, 0xC3);  // analog power
  w(0x41, 0x70);  // microphone bias
  w(0x42, 0x70);
  const uint8_t gain = 0x10 | 10;  // 30 dB
  w(0x43, gain);
  w(0x44, gain);
  w(0x45, gain);
  w(0x46, gain);
  w(0x47, 0x08);  // power on the four microphone inputs
  w(0x48, 0x08);
  w(0x49, 0x08);
  w(0x4A, 0x08);
  w(0x07, 0x20);  // 16 kHz from a 4.096 MHz clock
  w(0x02, 0xC1);
  w(0x04, 0x01);
  w(0x05, 0x00);
  w(0x06, 0x04);
  w(0x4B, 0x0F);
  w(0x4C, 0x0F);
  w(0x00, 0x71);  // start
  w(0x00, 0x41);
  char note[48];
  snprintf(note, sizeof(note), "mic chip 0x%02X %s", addr, bad ? "setup errors" : "ok");
  micChip = note;
  LOGF("[mic] ES7210 at 0x%02X, %d failed writes\n", addr, bad);
  return bad == 0;
}

// With the battery saver on, the microphone chip is powered down after 15 s of nobody talking or recording, and
// started again (about 100 ms) when a press, hands-free or a recording needs it. The stop sequence is Espressif's:
// every microphone input and its bias off, the ADCs and the clock tree to sleep.
#define MIC_SLEEP_AFTER_MS 15000UL
static void micSleep() {
  if (micAsleep || !micAddr) return;
  uint8_t a = micAddr;
  es7210Write(a, 0x4B, 0xFF);  // mic bias and the analog parts off
  es7210Write(a, 0x4C, 0xFF);
  es7210Write(a, 0x47, 0xFF);  // the four microphone inputs off
  es7210Write(a, 0x48, 0xFF);
  es7210Write(a, 0x49, 0xFF);
  es7210Write(a, 0x4A, 0xFF);
  es7210Write(a, 0x01, 0x7F);  // the clocks off
  es7210Write(a, 0x06, 0x07);  // power down
  micAsleep = true;
  LOGLN("[power] microphone chip asleep");
}
// Wakes it before sound is needed; returns once the first samples are usable.
static void micWake() {
  micUsedAt = millis();
  if (!micAsleep) return;
  es7210Init();  // resets and starts it again (also clears micAsleep)
  delay(60);     // the filters settle
  LOGLN("[power] microphone chip awake");
}

static bool audioInit() {
  step("audio port");
  i2s.setPins(PIN_I2S_BCLK, PIN_I2S_WS, PIN_I2S_DOUT, PIN_I2S_DIN, PIN_I2S_MCLK);  // bclk, ws, data out, data in, mclk (Waveshare's examples)
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, I2S_STD_SLOT_BOTH)) {
    LOGLN("[audio] I2S failed to start");
    return false;
  }
  i2s.setTimeout(100);  // a read that finds no sound gives up quickly instead of freezing everything
  step("chip bus");
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
#if DEBUG_SERIAL
  // Which chips answer on the I2C bus (for finding out what a board really has): printed once.
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) LOGF("[i2c] a chip answers at 0x%02X\n", a);
  }
#endif
  pinMode(PIN_SPEAKER_AMP, OUTPUT);
  digitalWrite(PIN_SPEAKER_AMP, (PLAY_ANSWERS && !batterySaver) ? HIGH : LOW);  // speaker amplifier (with the saver on it wakes when there is sound: see paTick)
  paState = PLAY_ANSWERS && !batterySaver;
  step("speaker chip");
  if (codecInit() != ESP_OK) {
    LOGLN("[audio] audio chip setup failed");
    return false;
  }
  step("mic chip");
  es7210Init();  // the microphone chip; a problem is shown on screen, not fatal
  step("play buffer");
  // Neddy's voice waits here before it plays. It lives in the big slow memory (PSRAM), not the chip's own 320 KB: a secure connection
  // needs ~50 KB of that, and on the round 1.75C (wider screen buffers) only 49 KB was left, so every request to Neddy failed with
  // "SSL - Memory allocation failed". Sound is 32 KB a second, far within what PSRAM can feed. (Falls back to the chip's memory.)
  static StaticStreamBuffer_t playBufferInfo;
  const size_t playBytes = 48 * 1024;
  uint8_t *playStore = (uint8_t *)heap_caps_malloc(playBytes + 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (playStore) playBuffer = xStreamBufferCreateStatic(playBytes, 2, playStore, &playBufferInfo);
  if (!playBuffer) playBuffer = xStreamBufferCreate(playBytes, 2);
  return playBuffer != NULL;
}

// A short note (about a tenth of a second) so the person hears the new volume when they change it on the watch.
static void playBeep() {
#if PLAY_ANSWERS
  if (!playBuffer) return;
  static int16_t tone[320];
  for (int part = 0; part < 6; part++) {            // 6 pieces of 20 ms of a 660 Hz note, faded in and out
    for (int i = 0; i < 320; i++) {
      int n = part * 320 + i;
      float env = n < 160 ? n / 160.0f : (n > 1760 ? (1920 - n) / 160.0f : 1.0f);
      tone[i] = (int16_t)(sinf(2.0f * 3.14159265f * 660.0f * n / (float)SAMPLE_RATE) * 9000.0f * env);
    }
    xStreamBufferSend(playBuffer, tone, sizeof(tone), 0);
  }
#endif
}

// A notice's soft chime: two short notes going up (E6, then B6), quieter than the beep. The speaker volume applies; muted is silent.
static void playChime() {
#if PLAY_ANSWERS
  if (!playBuffer || speakerVolume <= 0) return;
  static int16_t tone[320];
  const float notes[2] = { 1318.5f, 1975.5f };
  for (int k = 0; k < 2; k++) {
    for (int part = 0; part < 7; part++) {        // 140 ms a note, a quick rise and a slow fall, like a bell
      for (int i = 0; i < 320; i++) {
        int n = part * 320 + i;
        float env = n < 80 ? n / 80.0f : expf(-(n - 80) / 700.0f);
        tone[i] = (int16_t)(sinf(2.0f * 3.14159265f * notes[k] * n / (float)SAMPLE_RATE) * 5200.0f * env);
      }
      xStreamBufferSend(playBuffer, tone, sizeof(tone), 0);
    }
  }
#endif
}
// Notices answered on this watch lately: one the server sends again (it hadn't heard the answer yet) is ignored.
static char noticeDone[4][16];
static int noticeDoneAt = 0;
static bool noticeAnswered(const String &id) { for (auto &d : noticeDone) if (id == d) return true; return false; }
// An answer made while Neddy couldn't be reached (asleep, Wi-Fi gone): sent once it's back.
static String noticePending;
static bool noticeIntroSound = false;            // the knocks are heard (the notice's chime would have been)
static bool knockSound = true;                   // the knocks' sound follows the notice sound setting ("ch")
static bool noticeChimeOk = false;               // the heads-up showing came with its sound on (its knocking again follows that)
static bool demoOn = false;                      // the demo is playing: its knocks are heard whatever the notice sound setting (not when muted)
static bool momentSkipped = false;               // the last moment was cut short by a tap or a button
#define DEMO_ID "demo"                           // the demo's sample heads-up: never sent to Neddy
static unsigned long demoAt = 0;
static struct { bool kept; UiNotice notice; char introId[16]; int knocks; bool nudged; uint32_t since; } demoKeep;   // a real heads-up put aside
static void demoStart();

// Plays what the server sends (mono 16 kHz) on both speaker channels, and keeps the speaker fed with
// silence in between so it never repeats old sound.
static AudioShaper shaper;   // the bass cut and limiter (neddy_audio.h), used only by playTask
static void playTask(void *) {
  audioInit(shaper, (float)SAMPLE_RATE);
  static int16_t mono[320];
  static int16_t stereo[640];
  static uint8_t scratch[512];
  uint8_t carry = 0;
  bool haveCarry = false;
  for (;;) {
    if (flushPlayback) {
      flushPlayback = false;
      haveCarry = false;
      audioReset(shaper);
      while (xStreamBufferReceive(playBuffer, scratch, sizeof(scratch), 0) > 0) {
      }
      continue;
    }
    uint8_t *into = (uint8_t *)mono;
    size_t room = sizeof(mono);
    size_t got = 0;
    if (haveCarry) {
      into[0] = carry;
      haveCarry = false;
      got = 1;
    }
    got += xStreamBufferReceive(playBuffer, into + got, room - got, pdMS_TO_TICKS(10));
    paTick(got > 0);
    if (got == 0) {
      memset(stereo, 0, 160 * 4);
      i2s.write((uint8_t *)stereo, 160 * 4);  // 10 ms of silence
      continue;
    }
    if (got & 1) {
      carry = into[got - 1];
      haveCarry = true;
      got--;
    }
    size_t samples = got / 2;
    for (size_t i = 0; i < samples; i++) {
      int16_t v = PLAY_ANSWERS ? audioShape(shaper, mono[i]) : 0;  // words only: the same amount of data goes out, but silent
      stereo[2 * i] = v;
      stereo[2 * i + 1] = v;
    }
    i2s.write((uint8_t *)stereo, samples * 4);
  }
}

// ---------------------------------------------------------------- the button
static const int BUTTON = 0;  // BOOT: low while pressed
static bool held = false;
static unsigned long pressStart = 0;
static unsigned long lastLevelDraw = 0;

static bool buttonDown() {
  static bool last = false;
  static unsigned long changed = 0;
  if (restButtonHeld) { if (digitalRead(BUTTON) == LOW) return false; restButtonHeld = false; }   // the press that woke it from deep rest
  bool raw = digitalRead(BUTTON) == LOW;
  if (raw != last && millis() - changed > 30) {
    last = raw;
    changed = millis();
  }
  return last;
}


// ---------------------------------------------------------------- touch
// The FT3168 touch chip shares the I2C wires with the audio chips (address 0x38, reset on GPIO 9). It is read
// about every 16 ms; neddy_ui.h turns what it reports into taps, holds, double taps and swipes.
//
// 1 = draw a dot under the finger while it touches (to check the touch lines up with the picture; the screen
// is drawn again when the finger lifts). 0 = no dots.
#ifndef TOUCH_TRAIL
#define TOUCH_TRAIL 0
#endif
// If the dot is NOT under the finger, these three turn the touch around (try one at a time).
#ifndef TOUCH_SWAP_XY
#define TOUCH_SWAP_XY 0
#endif
#ifndef TOUCH_FLIP_X
#define TOUCH_FLIP_X 0
#endif
#ifndef TOUCH_FLIP_Y
#define TOUCH_FLIP_Y 0
#endif
static const int TP_RESET_PIN = PIN_TP_RESET;
static const uint8_t TP_ADDR = TP_I2C_ADDR;
static bool touchOk = false;
static bool touchWasDown = false;
static unsigned long touchAt = 0;

static void touchInit() {
  pinMode(TP_RESET_PIN, OUTPUT);
  digitalWrite(TP_RESET_PIN, HIGH);
  delay(2);
  digitalWrite(TP_RESET_PIN, LOW);
  delay(20);
  digitalWrite(TP_RESET_PIN, HIGH);
  delay(60);
#if TOUCH_CST9217
  Wire.beginTransmission(TP_ADDR);                 // the CST9217 only needs to answer; it reports touches from start
  touchOk = Wire.endTransmission() == 0;
#else
  Wire.beginTransmission(TP_ADDR);
  Wire.write(0xA5);  // power mode
  Wire.write(0x00);  // active
  touchOk = Wire.endTransmission() == 0;
#endif
  Wire.setClock(400000);
  LOGF("[touch] %s\n", touchOk ? "ready" : "the touch chip didn't answer");
}

// The touch chip's power while the screen is dark. The 2.06's FT3168 has a monitor mode (its data sheet: 30 uA instead of 1.5 mA) that
// still notices a finger and switches itself back to full scanning at once, so a double tap still wakes the screen. The 1.75C's CST9217
// has no such mode (its only low-power state stops seeing touches), so it keeps scanning while the screen is dark and sleeps only in deep
// rest, when the buttons are the only way back. Deep rest's sleep: the FT3168's hibernate (0xA5 = 3, 10 uA); the CST9217's sleep
// command (D1 01 then D1 05, as SensorLib's TouchDrvCST92xx does). Either one wakes only with a reset, which touchInit gives at start-up.
static bool touchQuiet = false;
static bool touchWrite2(uint8_t a, uint8_t b) {
  Wire.beginTransmission(TP_ADDR);
  Wire.write(a);
  Wire.write(b);
  return Wire.endTransmission() == 0;
}
static void touchDark(bool dark) {
#if TOUCH_CST9217
  (void)dark;
#else
  if (!touchOk || dark == touchQuiet) return;
  bool ok = false;
  for (int i = 0; i < 3 && !ok; i++) { ok = touchWrite2(0xA5, dark ? 0x01 : 0x00); if (!ok) delay(5); }   // (in monitor mode it can miss a first message)
  if (!ok && !dark) touchInit();                  // a chip that won't answer is woken with its reset, which leaves it scanning in full
  touchQuiet = dark && ok;
  LOGF("[touch] %s\n", dark ? (ok ? "monitor mode while dark" : "monitor mode refused") : "full scanning");
#endif
}
static void touchHibernate() {
  if (!touchOk) return;
#if TOUCH_CST9217
  touchWrite2(0xD1, 0x01);
  delay(5);
  touchWrite2(0xD1, 0x05);
#else
  touchWrite2(0xA5, 0x03);
#endif
}

// 1 = a finger (x, y set), 0 = none, -1 = couldn't read this time.
static int touchRead(int *x, int *y) {
#if TOUCH_CST9217
  // CST9217 (the 1.75C): send the 16-bit command D0 00, read 15 bytes, then acknowledge with D0 00 AB. Byte 6 is 0xAB when the
  // reading is good; byte 5 (low 7 bits) is how many fingers; the first finger is pressed when byte 0's low half is 6, and its
  // position is 12 bits each: x = byte1 << 4 | byte3 >> 4, y = byte2 << 4 | byte3 & 15 (SensorLib's TouchDrvCST92xx).
  uint8_t b[15];
  Wire.beginTransmission(TP_ADDR);
  Wire.write(0xD0); Wire.write(0x00);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)TP_ADDR, 15) != 15) return -1;
  for (int i = 0; i < 15; i++) b[i] = Wire.read();
  Wire.beginTransmission(TP_ADDR);
  Wire.write(0xD0); Wire.write(0x00); Wire.write(0xAB);
  Wire.endTransmission();
  if (b[6] != 0xAB) return 0;                       // nothing new to report (the chip answers like this between touches)
  int fingers = b[5] & 0x7F;
  if (fingers == 0 || fingers > 2 || (b[0] & 0x0F) != 0x06) return 0;
  int px = (b[1] << 4) | (b[3] >> 4), py = (b[2] << 4) | (b[3] & 0x0F);
#if TOUCH_MIRROR
  px = UI_W - 1 - px; py = UI_H - 1 - py;           // Waveshare's example mirrors both on this board
#endif
  if (px < 0) px = 0;
  if (py < 0) py = 0;
#else
  Wire.beginTransmission(TP_ADDR);
  Wire.write(0x02);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)TP_ADDR, 5) != 5) return -1;
  int fingers = Wire.read() & 0x0F;
  int xh = Wire.read(), xl = Wire.read(), yh = Wire.read(), yl = Wire.read();
  if (fingers == 0 || fingers > 2) return 0;
  int px = ((xh & 0x0F) << 8) | xl, py = ((yh & 0x0F) << 8) | yl;
#endif
  if (TOUCH_SWAP_XY) { int t = px; px = py; py = t; }
  if (px >= UI_W) px = UI_W - 1;
  if (py >= UI_H) py = UI_H - 1;
  if (TOUCH_FLIP_X) px = UI_W - 1 - px;
  if (TOUCH_FLIP_Y) py = UI_H - 1 - py;
#if NEDDY_ROUND
  { int ux, uy; frToUpright(frRot, px, py, &ux, &uy); px = ux; py = uy; }   // the picture may be turned (auto-rotate): the UI wants upright coordinates
#endif
  *x = px;
  *y = py;
  return 1;
}

// Called every turn of the loop: reads the chip now and then and passes it on.
static void tourTouch(bool down, int x, int y);
static void touchLoop() {
  if (!touchOk || !uiActive || millis() - touchAt < 16) return;
  touchAt = millis();
  int x = 0, y = 0;
  int r = touchRead(&x, &y);
  if (r < 0) return;  // a read that failed changes nothing
  static int lastX = 0, lastY = 0;
  if (r == 1) { lastX = x; lastY = y; } else { x = lastX; y = lastY; }   // a lifted finger has no position: hand over where it last was
  if (uiTourOwns()) { tourTouch(r == 1, x, y); return; }      // the tour's screen: a tap moves on
  uiTouch(millis(), r == 1, x, y);
  if (TOUCH_TRAIL) {
    if (r == 1) {
      int bx = (x & ~1) - 6, by = (y & ~1) - 6;
      if (bx < 0) bx = 0;
      if (by < 0) by = 0;
      if (bx > UI_W - 12) bx = UI_W - 12;
      if (by > UI_H - 12) by = UI_H - 12;
      uiOut.fill(bx & ~1, by & ~1, 12, 12, UI_CORAL);
    } else if (touchWasDown) {
      uiAll = true;  // the finger lifted: draw the screen again, without the dots
    }
  }
  touchWasDown = (r == 1);
  fingerDown = (r == 1);
}

static void startTalking() {
  if (!wsUp) return;
  micWake();
  held = true;
  pressStart = millis();
  saying = "";
  heard = "";
  waitingFirstSound = false;
  pressBytes = 0;
  pressPeak = 0;
  pressMisses = 0;
  slowRead = 0;
  slowSend = 0;
  // Sound still playing from a last answer is cut off, as when you talk over someone.
  flushPlayback = true;
  quietAtPress = millis() - lastRxAt;  // how long since anything came from Neddy
  unsigned long a = millis();
  netText("{\"type\":\"ptt.start\"}");
  unsigned long b = millis();
  setMode(M_LISTEN);
  unsigned long c = millis();
  // Throw away what the microphone heard before the press.
  static uint8_t trash[1280];
  for (int i = 0; i < 2; i++) i2s.readBytes((char *)trash, sizeof(trash));  // about 40 ms of old sound
  unsigned long d = millis();
  tSnd = b - a;
  tMode = c - b;
  tTrash = d - c;
  LOGLN("[talk] start");
}

static void stopTalking() {
  if (!held) return;
  held = false;
  uiTouchTalkEnded();  // a touch hold or hands-free talk lets go too
  netText("{\"type\":\"ptt.end\"}");
  releasedAt = millis();
  {
    char note[64];
    snprintf(note, sizeof(note), "sent %ld ms peak %ld gaps %ld", pressBytes / 32, pressPeak, pressMisses);
    lastPress = note;
    char note2[64];
    snprintf(note2, sizeof(note2), "slowest read %lu ms, send %lu ms", slowRead, slowSend);
    lastPress2 = note2;
    char note3[64];
    snprintf(note3, sizeof(note3), "L%lu W%lu M%lu S%lu H%lu%c", maxLoop, maxWs, maxIdle, maxStart,
             blockedMs, blockedWhy);
    lastPress3 = note3;
    char note4[64];
    snprintf(note4, sizeof(note4), "snd%lu mode%lu trash%lu cb%lu q%lu", tSnd, tMode, tTrash, maxCb, quietAtPress / 1000);
    lastPress4 = note4;
    tSnd = tMode = tTrash = maxCb = 0;
    dLoop = maxLoop; dWs = maxWs; dIdle = maxIdle; dStart = maxStart; dSentMs = pressBytes / 32; dPeak = pressPeak;
    maxLoop = maxWs = maxIdle = maxStart = blockedMs = blockedPrev = 0;
    blockedWhy = '-';
    LOGF("[talk] %s, %s, %s, %s\n", note, note2, note3, note4);
  }
  waitingFirstSound = true;
  setMode(M_THINK);
  LOGLN("[talk] end");
}

// Reads 20 ms of microphone sound, makes it mono (takes the louder of the two channels), sends it.
static void sendMicChunk() {
  static int16_t stereo[640];  // 320 frames of 2 x 16-bit = 20 ms
  static int16_t mono[320];
  unsigned long t0 = millis();
  size_t got = i2s.readBytes((char *)stereo, sizeof(stereo));
  if (millis() - t0 > slowRead) slowRead = millis() - t0;
  size_t frames = got / 4;
  if (frames == 0) {
    pressMisses++;
    return;
  }
  long peak = 0;
  for (size_t i = 0; i < frames; i++) {
    int16_t l = stereo[2 * i], r = stereo[2 * i + 1];
    int16_t pick = (abs((int)l) >= abs((int)r)) ? l : r;
    mono[i] = pick;
    if (abs((int)pick) > peak) peak = abs((int)pick);
  }
  unsigned long t1 = millis();
  netAudio(mono, frames);
  if (millis() - t1 > slowSend) slowSend = millis() - t1;
  pressBytes += frames * 2;
  if (peak > pressPeak) pressPeak = peak;
  if (millis() - lastLevelDraw > 100) {
    lastLevelDraw = millis();
    uiSetLevel(sqrtf((float)peak / 20000.0f));
  }
}

// Between presses the microphone is still read (and thrown away), so its buffer never overflows, and
// the ready screen shows a live bar. Nothing is sent to Neddy.
static unsigned long lastIdleDraw = 0;
static void idleMic() {
  static int16_t stereo[640];
  size_t got = i2s.readBytes((char *)stereo, sizeof(stereo));
  size_t frames = got / 4;
  if (frames == 0) return;
  long peak = 0;
  for (size_t i = 0; i < frames * 2; i++) {
    long v = abs((int)stereo[i]);
    if (v > peak) peak = v;
  }
}

// ---------------------------------------------------------------- the recorder
// Record from the menu: the microphone's sound is squeezed (neddy_rec.h) and written straight into the flash partition "rec" as it
// is heard, so nothing is only in memory. Wi-Fi is off while it records (battery). After Stop the watch joins Wi-Fi again and sends the
// recording to the server in 64 KB pieces (PUT /api/device/recording/<id>); the server files it in the Neddy app by its mode (a note, an idea, a meeting or a dream). The
// copy on the watch is only marked "sent" once the server says it has everything, and a recording found at start-up (power lost, or
// no Wi-Fi at the time) is sent when the watch is next idle.
#include "esp_partition.h"
#include "neddy_rec.h"

enum { RS_IDLE, RS_REC, RS_SEND, RS_FAIL };
static int recState = RS_IDLE;
static Rec rec;
static RecIO recIO;
static RecFound recFound;
static const esp_partition_t *recPart = nullptr;
static uint32_t recSent = 0;                 // bytes of slots the server has confirmed
static bool recStatusKnown = false;
static int recFailures = 0, recLastPct = -1;
static unsigned long recNextTry = 0, recAutoAt = 0, recWorstOp = 0, recGaps = 0;
static uint32_t recLastSecond = 0xFFFFFFFFu;
static int recLooksAtStop = 0;              // wjLooks when the last recording stopped
static bool recSendShown = false;           // the "Please wait" sending screen has been drawn since the send began

static bool rpErase(uint32_t off, uint32_t len) { return recPart && esp_partition_erase_range(recPart, off, len) == ESP_OK; }
static bool rpWrite(uint32_t off, const uint8_t *d, uint32_t len) { return recPart && esp_partition_write(recPart, off, d, len) == ESP_OK; }
static bool rpRead(uint32_t off, uint8_t *d, uint32_t len) { return recPart && esp_partition_read(recPart, off, d, len) == ESP_OK; }

static bool recPending() { return recPart && recFound.present && !recFound.sent && recFound.slots > 0; }
static bool recWaitingToSend() { return recState == RS_SEND || recPending(); }   // (Turn off says it is kept)
static void recMinutesText(char *dst, size_t cap, uint32_t ms) { unsigned m = (unsigned)((ms + 59999UL) / 60000UL); snprintf(dst, cap, "%u %s", m, m == 1 ? "minute" : "minutes"); }
static void recRefreshSub() {
  if (recPending()) { snprintf(uiRecSub, sizeof(uiRecSub), "Waiting to send"); return; }
  uint32_t s = recPart ? recCapacitySeconds(recIO) : 0;
  snprintf(uiRecSub, sizeof(uiRecSub), "Up to %u h %02u min", (unsigned)(s / 3600), (unsigned)((s % 3600) / 60));
}
static void recInit() {
  recPart = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, (esp_partition_subtype_t)0x40, "rec");
  uiRecAvailable = recPart != nullptr;
  if (!recPart) { LOGLN("[rec] no 'rec' partition: choose Flash Size 32MB and keep partitions.csv in the sketch folder"); return; }
  recIO = RecIO{ rpErase, rpWrite, rpRead, recPart->size };
  // The layout changed on 2026-12-09 (a bigger program and the gadgets' partition moved "rec" up 3 MB): the first start on it clears the
  // header, so old sound that now sits where the header is can never pass for a recording.
  if (prefs.getInt("parts", 1) < 2) {
    if (recPart->size == 0x16F0000) { rpErase(0, REC_SECTOR); LOGLN("[rec] new flash layout: the recorder starts empty"); }
    prefs.putInt("parts", 2);
  }
  recFound = recLook(recIO);
  LOGF("[rec] partition %u bytes, found: present %d sent %d slots %u\n", (unsigned)recPart->size, recFound.present, recFound.sent, (unsigned)recFound.slots);
  recRefreshSub();
  if (recPending()) recAutoAt = millis() + 20000UL;   // a recording was left behind: it is sent once the watch is up and idle
}

// The "sending" screen. It is drawn at once (uiTick), because what comes next (joining Wi-Fi, a piece going up, the server finishing the last one) can take
// seconds to a minute or more with the screen unable to redraw: without this it sat on the old screen and looked frozen.
static void recShowSending(const char *small) {
  char big[16]; recMinutesText(big, sizeof(big), recFound.ms);
  uiRecInfo(millis(), "Sending to Neddy", big, small, recLastPct < 0 ? 0 : recLastPct, "");
  uiTick(millis());
}
static void recShowSendingPct() {
  char t[32];
  if (recLastPct > 0) snprintf(t, sizeof(t), "Please wait... %d%%", recLastPct); else snprintf(t, sizeof(t), "Please wait...");
  recShowSending(t);
}
static void recBeginSend() {
  ws.disconnect(); wsUp = false; socketStarted = false;   // one secure connection at a time: the one to Neddy would use up the memory the upload needs
  recState = RS_SEND; recSent = 0; recStatusKnown = false; recFailures = 0; recNextTry = 0; recLastPct = 0;
  recSendShown = false;
  recLooksAtStop = wjLooks; wjNext = 0;              // without Wi-Fi: look now, and if there is none it waits on the watch again
  recShowSendingPct();
}
static void recShowWaiting() {
  char big[16]; recMinutesText(big, sizeof(big), recFound.ms);
  if (phoneOnly) uiRecInfo(millis(), "A recording is waiting", big, "Turn off Phone only to send", -1, "OK");   // (it goes over Wi-Fi only)
  else if (wifiAway && WiFi.status() != WL_CONNECTED) uiRecInfo(millis(), "A recording is waiting", big, "Sends when there's Wi-Fi", -1, "OK");   // (one at a time: it must go first)
  else uiRecInfo(millis(), "A recording is waiting", big, "Send it before a new one", -1, "Send now", UI_REC_RETRY);
}
// No Wi-Fi after a recording: it stays on the watch (safe) and goes up by itself when the watch next joins a Wi-Fi.
static void recShowSaved() {
  char big[16]; recMinutesText(big, sizeof(big), recFound.ms);
  uiRecInfo(millis(), "Saved on the watch", big, phoneOnly ? "Turn off Phone only to send" : "Sends when there's Wi-Fi", -1, "OK");
}

static void recBegin() {
  if (!recPart || recState != RS_IDLE) return;
  micWake();
  if (held) stopTalking();
  if (recPending()) { recShowWaiting(); return; }
  uint32_t utc = uiIdle.have ? uiIdle.baseUtc + (millis() - uiIdle.baseMs) / 1000 : 0;   // 0: the time isn't known (no Wi-Fi since a restart); Neddy dates it when it arrives
  if (!recStart(rec, recIO, (uint32_t)esp_random(), utc, uiRecMode)) {
    uiRecInfo(millis(), "Can't record", "", "Its memory didn't answer. Restart the watch and try again.", -1, "OK");
    return;
  }
  ws.disconnect(); wsUp = false; socketStarted = false;
  WiFi.disconnect(true); WiFi.mode(WIFI_OFF);        // no radio while recording: the battery lasts, and nothing competes for the flash
  wj = WJ_IDLE; wjNext = 0;                          // any look for Wi-Fi stops; a new one starts as soon as the recording ends
  flushPlayback = true;
  recState = RS_REC; recLastSecond = 0xFFFFFFFFu; recWorstOp = 0; recGaps = 0;
  uiRecRun(millis(), 0, recSecondsLeft(rec), 0);
  LOGLN("[rec] started");
}

static void recFinish(const char *why) {
  bool ok = recStop(rec);
  recFound = recLook(recIO);
  LOGF("[rec] stopped (%s): slots %u skipped %u ms %u ok %d worst op %lu ms, gaps %lu\n", why, (unsigned)rec.slots, (unsigned)rec.skipped, (unsigned)recFound.ms, ok, recWorstOp, recGaps);
  recRefreshSub();
  if (!recPending()) {                                // nothing was said: nothing to send
    if (recFound.present && !recFound.sent) recMarkSent(recIO);
    recFound = recLook(recIO);
    recState = RS_IDLE;
    uiRecInfo(millis(), "Nothing recorded", "", "It was all quiet.", -1, "OK");
    return;
  }
  recLastPct = 0; recSent = 0; recStatusKnown = false; recFailures = 0; recNextTry = 0;
  recState = RS_SEND;
  recLooksAtStop = wjLooks;                          // if the next look finds no Wi-Fi, it waits on the watch (recTick)
  char big[16]; recMinutesText(big, sizeof(big), recFound.ms);
  const char *title = rec.full ? "Storage is full: sending" : rec.failed ? "Saved with a fault: sending" : "Sending to Neddy";
  recSendShown = false;
  uiRecInfo(millis(), title, big, "Joining Wi-Fi, please wait", 0, "");
  uiTick(millis());                                    // show it NOW: joining Wi-Fi next takes several seconds
}

// One turn of the recorder (replaces the rest of the main loop while it records).
static void recLoop() {
  touchLoop();
  pwrLoop();                                         // the PWR button stops the recording too (a second way, besides the Stop button)
  rotateLoop();
  raiseLoop();                                       // a dimmed recording screen brightens when the wrist is raised (if the person turned that on)
  if (recState != RS_REC) return;                    // Stop was just tapped
  static int16_t stereo[640];
  static int16_t mono[320];
  size_t got = i2s.readBytes((char *)stereo, sizeof(stereo));
  size_t frames = got / 4;
  if (frames == 0) recGaps++;
  for (size_t i = 0; i < frames; i++) {
    int16_t l = stereo[2 * i], r = stereo[2 * i + 1];
    mono[i] = (abs((int)l) >= abs((int)r)) ? l : r;
  }
  if (frames) {
    unsigned long t0 = millis();
    recFeed16k(rec, mono, (int)frames);
    unsigned long d = millis() - t0;
    if (d > recWorstOp) recWorstOp = d;
  }
  uint32_t sec = recElapsedSeconds(rec);
  if (sec != recLastSecond) {
    recLastSecond = sec;
    uint32_t cap = recSlotCapacity(recIO);
    uiRecRun(millis(), sec, recSecondsLeft(rec), cap ? (int)((uint64_t)rec.slots * 100 / cap) : 0);
  }
  if (rec.full || rec.failed) { recFinish(rec.full ? "full" : "fault"); return; }
  uiTick(millis());
}

// Sends the next piece. Called from the main loop while a recording is being sent; a piece takes under a few seconds.
static WiFiClientSecure recClient;
static void recSendFail(const char *why, int code = 0) {
  recFailures++;
  LOGF("[rec] send problem: %s %d (%d)\n", why, code, recFailures);
  recNextTry = millis() + 2000UL * recFailures;
  if (recFailures >= 3) {
    recState = RS_FAIL; recAutoAt = millis() + 600000UL;
    char reason[48];
    snprintf(reason, sizeof(reason), "%s %d, mem %uk", why, code, (unsigned)(ESP.getMaxAllocHeap() / 1024));   // what went wrong, readable in a photo
    uiRecInfo(millis(), "Couldn't send (it's safe)", "", reason, -1, "Try again", UI_REC_RETRY);
  }
}
static void recSendStep() {
  if (WiFi.status() != WL_CONNECTED || millis() < recNextTry) return;
  if (!recSendShown) { recSendShown = true; recShowSendingPct(); }      // Wi-Fi is up: from here the screen says "Please wait" and the percent
  char rid[12]; snprintf(rid, sizeof(rid), "%08x", (unsigned)recFound.id);
  recClient.setInsecure();
  HTTPClient http;
  http.setReuse(true);
  http.setConnectTimeout(10000);
  if (!recStatusKnown) {                             // ask what the server already has (a send that was cut off carries on from there)
    http.setTimeout(15000);
    if (!http.begin(recClient, serverUrl + "/api/device/recording/" + rid)) { recSendFail("begin"); return; }
    http.addHeader("Authorization", String("Bearer ") + deviceToken);
    int code = http.GET();
    String body = code > 0 ? http.getString() : String("");
    http.end();
    if (code != 200) { recSendFail("status", code); return; }
    if (body.indexOf("\"done\":true") >= 0) { recSent = recFound.bytes; }
    else { int r = jsonInt(body, "received", 0); recSent = (uint32_t)r > recFound.bytes ? 0 : (uint32_t)r; }
    recStatusKnown = true;
    recFailures = 0;
  }
  bool already = recSent >= recFound.bytes;
  bool done = already;
  if (!already) {
    uint32_t left = recFound.bytes - recSent;
    uint32_t len = left > 65536u ? 65536u : left;
    uint8_t *buf = (uint8_t *)ps_malloc(len);
    if (!buf) buf = (uint8_t *)malloc(len = 16384u > left ? left : 16384u);
    if (!buf) { recSendFail("memory"); return; }
    if (!rpRead(REC_SECTOR + recSent, buf, len)) { free(buf); recSendFail("flash read"); return; }
    bool last = recSent + len >= recFound.bytes;
    if (last) recShowSending("Finishing up... please wait");
    http.setTimeout(last ? 180000 : 25000);          // the last piece makes the whole recording ready, which takes the server a while
    static const char *const modes[4] = { "note", "idea", "meeting", "dream" };
    String url = serverUrl + "/api/device/recording/" + rid + "?offset=" + recSent + "&final=" + (last ? 1 : 0) + "&started=" + recFound.startedUtc +
                 "&mode=" + modes[recFound.mode & 3];
    if (!http.begin(recClient, url)) { free(buf); recSendFail("begin"); return; }
    http.addHeader("Authorization", String("Bearer ") + deviceToken);
    http.addHeader("Content-Type", "application/octet-stream");
    int code = http.sendRequest("PUT", buf, len);
    String body = code > 0 ? http.getString() : String("");
    http.end();
    free(buf);
    if (code != 200) {
      LOGF("[rec] PUT answered %d: %s\n", code, body.c_str());
      if (code >= 400 && code < 500 && code != 408 && code != 429) recFailures = 2;   // the server refused it: one more turn and it stops trying
      recSendFail(code < 0 ? "no answer" : "refused", code);
      return;
    }
    if (body.indexOf("needFrom") >= 0) { recSent = (uint32_t)jsonInt(body, "needFrom", 0); recFailures = 0; return; }
    recSent += len; recFailures = 0;
    done = body.indexOf("\"done\":true") >= 0;
    if (last && !done) { recStatusKnown = false; recSendFail("not finished"); return; }
  }
  if (done) {
    recMarkSent(recIO);
    recFound = recLook(recIO);
    recState = RS_IDLE; recRefreshSub();
    char big[16]; recMinutesText(big, sizeof(big), recFound.ms);
    static const char *const where[4] = { "Your voice note is in Neddy", "Your idea is in Neddy", "Your meeting is in Neddy", "Your dream is in Neddy" };
    uiRecInfo(millis(), "Sent", big, where[recFound.mode & 3], -1, "OK");
    LOGLN("[rec] sent");
    return;
  }
  int pct = (int)((uint64_t)recSent * 100 / (recFound.bytes ? recFound.bytes : 1));
  if (pct != recLastPct) { recLastPct = pct; recShowSendingPct(); }
}

// What the recording screens ask for: Stop, OK, Try again / Send now.
static void recAction(int what) {
  if (what == UI_REC_START) recBegin();
  else if (what == UI_REC_STOP) { if (recState == RS_REC) recFinish("stop"); }
  else if (what == UI_REC_OK) { uiRecEnd(); if (recState != RS_SEND) recState = RS_IDLE; }
  else if (what == UI_REC_RETRY) { if (recPending()) recBeginSend(); }
}
static void recPwr() { if (recState == RS_REC) recAction(UI_REC_STOP); else if (recState != RS_SEND) recAction(UI_REC_OK); }   // while recording the PWR button stops it
// Called each turn of the main loop (not while recording): carries on with a send, and starts one for a recording left behind.
static void recTick() {
  if (!recPart) return;
  if (uiRec.state == UI_RECS_INFO && recState == RS_IDLE && millis() - uiRec.lastTouch > 20000UL) uiRecEnd();   // a message (Sent, Saved on the watch...) left
                                                     // untouched for 20 s goes, so the screen can dim and a waiting recording can send
  if (recState == RS_SEND && phoneOnly) {             // Phone only: recordings go over Wi-Fi, so it waits on the watch until that's off
    recState = RS_IDLE; recSendShown = false; recRefreshSub();
    recShowSaved();
    if (onPhone && !wsUp) onSocket(WStype_CONNECTED, nullptr, 0);   // recording closed only the Wi-Fi socket: the phone's link is still there
    LOGLN("[rec] phone only: kept on the watch until Wi-Fi is back");
    return;
  }
  if (recState == RS_SEND && WiFi.status() != WL_CONNECTED && wifiAway && wjLooks > recLooksAtStop) {   // looked since, and no Wi-Fi: it waits on the watch
    recState = RS_IDLE; recSendShown = false; recRefreshSub();
    recShowSaved();
    LOGLN("[rec] no Wi-Fi: kept on the watch until there is");
    return;
  }
  if (recState == RS_SEND) { recSendStep(); return; }
  if (recAutoArmed && wsUp && mode == M_READY && recPending()) { recAutoArmed = false; recAutoAt = millis() + 5000; }   // back on Wi-Fi: send it shortly
  if (recState == RS_IDLE && recPending() && wsUp && !onPhone && mode == M_READY && !held && uiRec.state == UI_RECS_OFF && recAutoAt && millis() > recAutoAt) {
    recAutoAt = 0;
    recBeginSend();
  }
}

// ---------------------------------------------------------------- the connection to Neddy
struct CallbackTimer {  // how long this handler took (the longest is shown on screen)
  unsigned long t = millis();
  ~CallbackTimer() {
    unsigned long d = millis() - t;
    if (d > maxCb) maxCb = d;
  }
};

static void onSocket(WStype_t type, uint8_t *payload, size_t length) {
  CallbackTimer timer;
  lastRxAt = millis();
  switch (type) {
    case WStype_CONNECTED:
      LOGLN("[neddy] connected");
      wsConnects++;
      if (wsDropAt) wsBackMs = (long)(millis() - wsDropAt);
      wsUp = true;
      wsFailures = 0;
      wsRefused = 0;
      static String info = String("{\"type\":\"device.info\",\"firmware\":\"") + FIRMWARE_VERSION + "\"}";
      netText(info.c_str());
      wifiAppMessage("wifi.list", "");                     // the saved networks' names, so the app can show them (and knows this watch can take new ones)
      if (noticePending.length()) { netText(noticePending.c_str()); noticePending = ""; }   // a notice answered while away
      if (phoneOnlyUnconfirmed) {                           // (over Wi-Fi or the phone: sent until the server says it back)
        String m = String("{\"type\":\"device.setting\",\"key\":\"phoneOnly\",\"value\":") + (phoneOnly ? 1 : 0) + "}";
        netText(m.c_str()); pendSetting[UI_SET_PHONE] = PEND_NONE;
        phoneOnlySentAt = millis() | 1;
      }
      for (int k = 1; k <= 12; k++) {
        if (pendSetting[k] == PEND_NONE || !settingKey(k)) continue;
        String m = String("{\"type\":\"device.setting\",\"key\":\"") + settingKey(k) + "\",\"value\":" + pendSetting[k] + "}";
        netText(m.c_str()); pendSetting[k] = PEND_NONE;
      }
      setMode(M_READY);
      break;
    case WStype_DISCONNECTED:
      if (wsUp) {
        LOGLN("[neddy] disconnected");
        wsDrops++;
        wsDropAt = millis();
      }
      wsUp = false;
      if (!napWifiOff) wsFailures++;
      // The library says why a handshake failed ("WebSocket handshake failed - HTTP 401"). Only a 401 means the key is gone: the
      // server answers 503 when it merely can't check it. (An older library says nothing: then the 3-second hold is the way.)
      if (payload && length && memmem(payload, length, "HTTP 401", 8)) wsRefused++;
      else if (payload && length && memmem(payload, length, "HTTP ", 5)) wsRefused = 0;
      if (held) {
        held = false;
      }
      if (mode != M_PROBLEM && !napWifiOff) setMode(M_LINK);   // (asleep on purpose: nothing to show)
      break;
    case WStype_TEXT: {
      String text = String((const char *)payload).substring(0, length);
      String kind = jsonString(text, "type");
      if (kind == "hello") {
        String name = jsonString(text, "name");
        if (name.length()) deviceName = name;
        if (mode == M_READY) screenState();
      } else if (kind == "state") {
        String value = jsonString(text, "value");
        LOGF("[state] %s\n", value.c_str());
        if (value == "speaking" && !held) setMode(M_SPEAK);
        else if (value == "thinking" && !held) setMode(M_THINK);
        else if (value == "idle" && !held && mode != M_LISTEN) setMode(M_READY);
      } else if (kind == "playback.clear") {
        flushPlayback = true;
      } else if (kind == "session.output_transcript.delta") {
        saying += plain(jsonString(text, "delta"));
        uiSetWords(saying.c_str());
      } else if (kind == "session.input_transcript.delta") {
        heard += plain(jsonString(text, "delta"));
        uiSetHeard(heard.c_str());
      } else if (kind == "card") {
        // A card (the weather, a score, one fact, a short list): drawn until the next press. Ignored while the button is held.
        String cardKind = jsonString(text, "kind");
        if (cardKind == "lookup") {
          uiLookup(millis(), jsonInt(text, "on", 0) != 0 && !held);   // Neddy reads his book while a look-up runs
        } else if (cardKind == "notice") {
          // Heads-ups on the wrist: kept even while the button is held (it shows when the conversation is over).
          String id = jsonString(text, "id");
          if (id.length() && !noticeAnswered(id)) {
            if (demoStep) demoEnd();                                 // a real heads-up ends the demo (it goes first)
            long ttl = jsonInt(text, "ttl", 0);
            uiShowNotice(millis(), id.c_str(), plain(jsonString(text, "title")).c_str(), plain(jsonString(text, "body")).c_str(),
                         jsonInt(text, "urgent", 0) != 0, plain(jsonString(text, "from")).c_str(), jsonInt(text, "later", 1) != 0,
                         ttl > 0 ? (uint32_t)ttl : 0);
            // The soft chime: not while they're talking or listening, and never into a recording. When Neddy brings it on paper (a new
            // notice), his knocks on the glass are its sound instead (the same chime setting decides whether they're heard).
            const bool chime = jsonInt(text, "chime", 0) != 0 && !held && mode != M_LISTEN && mode != M_SPEAK && uiRec.state == UI_RECS_OFF && !uiGadOn;   // (in a gadget: its own sounds; the notice comes within 30 s)
            noticeChimeOk = jsonInt(text, "chime", 0) != 0;
            if (uiNoticeIntro || (uiPaperWanted() && strcmp(uiNoticeIntroId, id.c_str()) != 0)) noticeIntroSound = chime;   // (also when it waits behind the menu)
            else if (chime) playChime();
          }
        } else if (held) {
          // They're talking again: no card for the last question.
        } else if (cardKind == "weather" && jsonInt(text, "temp", UI_NONE) != UI_NONE) {
          uiShowWeather(millis(), plain(jsonString(text, "place")).c_str(), jsonInt(text, "temp", UI_NONE),
                        jsonInt(text, "feels", UI_NONE), plain(jsonString(text, "sky")).c_str(),
                        uiIconByName(jsonString(text, "icon").c_str()), jsonInt(text, "high", UI_NONE),
                        jsonInt(text, "low", UI_NONE), jsonInt(text, "rain", UI_NONE),
                        plain(jsonString(text, "alert")).c_str());
        } else if (cardKind == "score") {
          uiShowScore(millis(), plain(jsonString(text, "league")).c_str(), plain(jsonString(text, "status")).c_str(),
                      plain(jsonString(text, "an")).c_str(), jsonInt(text, "as", UI_NONE),
                      plain(jsonString(text, "hn")).c_str(), jsonInt(text, "hs", UI_NONE));
        } else if (cardKind == "fact") {
          String tone = jsonString(text, "tone");
          uiShowFact(millis(), plain(jsonString(text, "label")).c_str(), plain(jsonString(text, "value")).c_str(),
                     plain(jsonString(text, "sub")).c_str(), plain(jsonString(text, "note")).c_str(),
                     tone == "good" ? 1 : (tone == "bad" ? 2 : 0));
        } else if (cardKind == "list") {
          int n = jsonInt(text, "n", 0);
          if (n > 5) n = 5;
          String labels[5], values[5];
          const char *labelPtr[5], *valuePtr[5];
          for (int i = 0; i < n; i++) {
            labels[i] = plain(jsonString(text, (String("l") + i).c_str()));
            values[i] = plain(jsonString(text, (String("v") + i).c_str()));
            labelPtr[i] = labels[i].c_str();
            valuePtr[i] = values[i].c_str();
          }
          if (n > 0) uiShowList(millis(), plain(jsonString(text, "title")).c_str(), n, labelPtr, valuePtr);
        }
      } else if (kind == "idle") {
        // The idle face's facts: the time in the person's zone, the weather in brief, the next meeting, and the settings.
        {
          const uint32_t t = (uint32_t)jsonInt(text, "t", 0);
          if (uiIdle.have && t > 1700000000u) {           // how far the watch's own clock had wandered
            const int skew = (int)(uiUtcNow(millis()) - (int64_t)t);
            if (abs(skew) > abs(clockSkewWorst)) clockSkewWorst = skew;
          }
          if (t > 1700000000u) clockChipSet(t);
        }
        uiIdle.have = true;
        uiIdle.baseUtc = (uint32_t)jsonInt(text, "t", 0);
        uiIdle.baseMs = millis();
        uiIdle.off = jsonInt(text, "off", 0);
        { struct timeval tv = { (time_t)uiIdle.baseUtc, 0 }; if (uiIdle.baseUtc > 1700000000u) settimeofday(&tv, nullptr); }   // the chip's clock keeps it through a restart
        if (uiIdle.off != prefs.getInt("tzoff", -100000)) prefs.putInt("tzoff", uiIdle.off);   // the person's zone, for a start without Wi-Fi (written only when it changes)
        uiIdle.after = jsonInt(text, "after", 10);
        uiIdle.showW = jsonInt(text, "sw", 1) != 0;
        uiIdle.showM = jsonInt(text, "sm", 1) != 0;
        uiIdle.showB = jsonInt(text, "sb", 1) != 0;
        bool fresh = settingLocalAt == 0 || millis() - settingLocalAt > 4000;   // just changed on the watch: an older echo doesn't undo it
        // Phone only, outside that 4 s gate (an agreeing push must always confirm the watch's own change). While the watch's change is
        // unconfirmed, a disagreeing push within 30 s of the watch sending it is the server's older value and is ignored; a later one is
        // a newer choice (by voice) and is taken, queued until Neddy's answer has played.
        { int po = jsonInt(text, "po", -1);
          int what = phoneOnlyPush(po, phoneOnly, phoneOnlyUnconfirmed, millis() - phoneOnlySentAt, phoneOnlySentAt != 0, phoneOnlyWant >= 0);
          if (what == PO_CONFIRM || (what == PO_TAKE && phoneOnlyUnconfirmed)) { phoneOnlyUnconfirmed = false; prefs.remove("ponlyq"); }
          if (what == PO_TAKE) phoneOnlySet(po != 0, true);
        }
        if (fresh) {
          uiIdle.dim = jsonInt(text, "dim", 1) != 0;
          uiIdle.raise = jsonInt(text, "rw", 0) != 0;
          uiWakeDouble = jsonInt(text, "dt", 1) != 0;
          { const bool in = jsonInt(text, "in", 1) != 0; if (in != prefs.getBool("intro", true)) prefs.putBool("intro", in); }   // the start-up entrance, for next time
          // The low-battery moment and the knocks' sound (the notice sound setting): kept on the watch too, so a watch that restarts
          // away from Wi-Fi doesn't play or knock aloud when they're off.
          { const bool lb = jsonInt(text, "lb", 1) != 0; if (lb != uiBatMoOn) { uiBatMoOn = lb; prefs.putBool("lowbat", lb); } }
          { const bool ch = jsonInt(text, "ch", 1) != 0; if (ch != knockSound) { knockSound = ch; prefs.putBool("knock", ch); } }
          { String nm = jsonString(text, "nm"); if (nm.length() <= 14) tourName = nm; idleSeen = true; }   // their first name, for the tour's hello
          { const bool cm = jsonInt(text, "cm", 1) != 0; if (cm != uiChgMoOn) { uiChgMoOn = cm; prefs.putBool("chgmo", cm); } }   // plugged in and full
          uiIdle.rotate = jsonInt(text, "ar", 1) != 0;
          uiIdle.dimAfter = jsonInt(text, "da", 0);
          uiIdle.offAfter = jsonInt(text, "oa", uiIdle.offAfter);
          { int b = jsonInt(text, "br", -1); if (b >= 10 && b <= 100 && b != uiBright) { uiBright = b; if (!uiDimmed && !uiScreenOff && !uiTorch.on && uiOut.brightness) uiOut.brightness(uiFullLevel()); } }   // (the flashlight stays at full)
          { int a = jsonInt(text, "ac", -1); if (a >= 0 && a <= 3 && a != uiAccentIdx) { uiAccentIdx = a; uiAll = true; } }
          { int d = jsonInt(text, "dp", -1); if (d >= 0 && d <= 2) uiDoublePress = d; }
          { int b = jsonInt(text, "bs", -1); if (b >= 0 && (b != 0) != batterySaver) applySaver(b != 0); }
        }
        { int n = jsonInt(text, "nap", -1); if (n >= 0) napEnabled = n != 0; }
        { int d = jsonInt(text, "dr", -1); if (d >= 0 && (d != 0) != deepRestOn) { deepRestOn = d != 0; prefs.putBool("drest", deepRestOn); } }
        { int v = jsonInt(text, "vol", -1); if (v >= 0 && v <= 100 && (volLocalAt == 0 || millis() - volLocalAt > 4000)) applyVolume(v); }
        if (fresh) {
          { int f = jsonInt(text, "fps", 1); uiFpsLevel = f < 0 ? 0 : f > 2 ? 2 : f; }
          { uiFace = uiFaceFromFact(jsonInt(text, "face", 0)); }
        }
        uiIdle.haveW = jsonInt(text, "wt", UI_NONE) != UI_NONE;
        if (uiIdle.haveW) {
          uiIdle.wt = jsonInt(text, "wt", 0);
          uiIdle.wi = uiIconByName(jsonString(text, "wi").c_str());
          uiIdle.wh = jsonInt(text, "wh", UI_NONE);
          uiIdle.wl = jsonInt(text, "wl", UI_NONE);
          uiCopyTrim(uiIdle.ws, sizeof(uiIdle.ws), plain(jsonString(text, "ws")).c_str());
        }
        uiIdle.mc = jsonInt(text, "mc", 0) != 0;
        uiIdle.haveM = jsonInt(text, "ms", 0) != 0;
        if (uiIdle.haveM) {
          uiCopyTrim(uiIdle.mt, sizeof(uiIdle.mt), plain(jsonString(text, "mt")).c_str());
          uiIdle.ms = (uint32_t)jsonInt(text, "ms", 0);
          uiIdle.me = (uint32_t)jsonInt(text, "me", 0);
        }
        uiIdleMinute = -1;
        if (uiIdleOn) uiAll = true;  // a change (a setting, a new meeting) shows at once
      } else if (kind == "latency") {
        LOGF("[latency] server says %s ms\n", text.c_str());
      } else if (kind == "error") {
        String message = plain(jsonString(text, "message"));
        LOGF("[error] %s\n", message.c_str());
        problem = message;
        if (!held && !uiGadOn) {                                    // (a gadget keeps the screen: its own trouble shows on it)
          screenProblem("Neddy says", message);
          mode = M_PROBLEM;
          problemUntil = millis() + 5000;  // the loop puts the normal screen back
        }
      } else if (kind == "notice.clear") {
        String cid = jsonString(text, "id");
        if (demoKeep.kept && cid == demoKeep.notice.id) demoKeep.kept = false;   // the one the demo put aside was answered meanwhile
        uiNoticeClear(cid.c_str());                             // answered on another watch, or past its time
      } else if (kind == "alarms") {                            // the alarms this watch rings (on connecting, and whenever they change)
        alarmsFromServer(text);
      } else if (kind == "notice.sync") {
        String cid = jsonString(text, "id");
        if (demoKeep.kept && cid != demoKeep.notice.id) demoKeep.kept = false;   // the one the demo put aside isn't current any more
        if (strcmp(uiNotice.id, DEMO_ID) != 0) uiNoticeSync(cid.c_str());   // sent on connecting: the one that is current ("" = none)
      } else if (kind == "link") {                              // the phone link's key, and how many phones use it (on every connection)
        String k = jsonString(text, "key");
        int phones = jsonInt(text, "phones", -1);
        if (k.length() == 64 && !(phoneSec.haveKey && k == prefs.getString("lk", ""))) {
          if (lsSetKey(phoneSec, k.c_str())) {
            prefs.putString("lk", k);
            phoneRekey = true;                                  // a new key: a connected phone shakes hands again (phoneTurn)
            LOGLN("[phone] link key saved");
          }
        }
        if (phones >= 0 && phones != linkPhones) { linkPhones = phones; prefs.putInt("lkp", phones); }
        if (phones == 0 && phoneEverLinked) { phoneEverLinked = false; prefs.remove("lkok"); }   // every phone was unlinked in the app
        if (phones == 0) phoneRekey = true;                    // (a phone still connected is let go: nobody is linked any more)
        phoneKnown = phoneSec.haveKey && (linkPhones > 0 || phoneEverLinked);
        if (phoneSec.haveKey) {                                 // saved: Neddy may let go of the key before it (its phones used it meanwhile)
          char lid[13]; lsLinkId(phoneSec, lid);
          String ok = String("{\"type\":\"link.ok\",\"id\":\"") + lid + "\"}";
          netText(ok.c_str());
        }
      } else if (kind == "device.do") {
        String what = jsonString(text, "do"), m = jsonString(text, "mode");
        if (what == "record") {
          pendingDo = DO_RECORD;
          pendingDoMode = m == "idea" ? 1 : m == "meeting" ? 2 : m == "dream" ? 3 : 0;   // the Record page's order
        } else if (what == "screen_off") pendingDo = DO_SCREEN_OFF;
        else if (what == "add_wifi") pendingDo = DO_ADD_WIFI;
        else if (what == "power_off") pendingDo = DO_POWER_OFF;
        else if (what == "demo") pendingDo = DO_DEMO;
        else if (what == "tour") pendingDo = DO_TOUR;
        else if (what == "torch") pendingDo = DO_TORCH;
        else if (what == "torch_off") pendingDo = DO_TORCH_OFF;
        pendingDoAt = millis();
      } else if (kind == "wifi.add" || kind == "wifi.remove" || kind == "wifi.list") {
        wifiAppMessage(kind, text);
      } else if (kind == "gadgets") {
        gadOnList(text);
      } else if (kind == "gadget.part") {
        gadOnPart(text);
      } else if (kind == "session.closed") {
        LOGLN("[neddy] the call ended");
        if (!held && mode != M_LISTEN) setMode(M_READY);
      }
      break;
    }
    case WStype_BIN:
      if (waitingFirstSound) {
        waitingFirstSound = false;
        lastAnswerMs = (long)(millis() - releasedAt);
        LOGF("[latency] first sound %ld ms after release\n", lastAnswerMs);
      }
      if (length) {
        voiceAt = millis();
        if (demoStep) { LOGLN("[demo] Neddy is talking: the demo stops"); demoEnd(); }   // his words never share the speaker with it
        gadSoundN = 0;                                                // (nor with a gadget's sound: a gadget's w.say is him talking)
        xStreamBufferSend(playBuffer, payload, length, 0);
      }
      break;
    default:
      break;
  }
}

// Waits for Neddy's answer to finish, then does what was asked; never while the button is held. Asked on the watch, his reply comes
// after the request reaches it (often after a few quiet seconds while he works), so it waits for that reply (12 s at most) and then
// for 1.5 s of quiet after his last word; never over his words unless he is still talking a minute later.
static void doLoop() {
  if (pendingDo == DO_NONE) return;
  unsigned long waited = millis() - pendingDoAt;
  if (held || uiTouchTalk || uiAlarm.on) { pendingDoAt = millis(); return; }   // (an alarm ringing: after it)
  bool quiet = mode != M_SPEAK && mode != M_THINK && mode != M_LISTEN && (!playBuffer || xStreamBufferIsEmpty(playBuffer)) &&
               (voiceAt == 0 || millis() - voiceAt >= 1500);
  const bool talkedJustBefore = releasedAt != 0 && pendingDoAt - releasedAt < 60000UL;   // asked on the watch (not from the app)
  if (waited < 1500 || (!quiet && waited < 60000)) return;
  if (talkedJustBefore && !voiceSince(pendingDoAt) && waited < 12000) return;          // his reply to it hasn't come yet
  int what = pendingDo;
  pendingDo = DO_NONE;
  if (uiGadOn) uiGadEnd(millis(), 2);                           // a gadget gives way to anything asked for (it saves its values as it closes)
  if (what != DO_TORCH && what != DO_TORCH_OFF && what != DO_TOUR) uiTorchOff(millis());   // anything else asked for: the flashlight goes off first
  if (what == DO_SCREEN_OFF) { uiScreenOffSoon(millis()); return; }
  if (what == DO_POWER_OFF) { if (uiRec.state == UI_RECS_OFF && recState == RS_IDLE) powerOffNow(); return; }   // (never in the middle of a recording)
  if (what == DO_ADD_WIFI) { if (uiRec.state == UI_RECS_OFF) wifiAddStart(); return; }
  if (what == DO_DEMO) { demoStart(); return; }
  if (what == DO_TORCH) { if (uiRec.state == UI_RECS_OFF && !demoStep) uiTorchOn(millis()); return; }   // (never over a recording or the demo)
  if (what == DO_TORCH_OFF) { uiTorchOff(millis()); return; }
  if (what == DO_TOUR) {                                          // asked for during a tour: start that one again, never a second one after it
    if (uiTour.step != UI_TOUR_OFF && uiTour.step != UI_TOUR_BYE) { uiTourStart(millis(), tourName.c_str()); tourRestarted(); }
    else tourWanted = true;
    return;
  }
  if (uiRec.state != UI_RECS_OFF) return;                         // already recording
  if (!uiRecAvailable) {
    screenProblem("Can't record", "This watch's software has no room for recordings. Install it again over USB.");
    mode = M_PROBLEM;
    problemUntil = millis() + 5000;
    return;
  }
  uiStartRecording(pendingDoMode);
}

// ---------------------------------------------------------------- gadgets (owner, 2026-12-09)
// Neddy sends the list of the person's gadgets ({"type":"gadgets","items":[{"id","t","c","v","s"}]}: a 16-character id, the name, its colour,
// the watch version's number, and r = on the watch / m = being made / q = waiting its turn / p = phone only) when the watch connects and whenever it changes. The watch
// keeps the list and each program in its own small flash partition ("gadgets", LittleFS), so they play with no Wi-Fi at all. A program it
// doesn't have yet is fetched one part at a time (gadget.get -> gadget.part, ~1.4 KB of program as hex each, so it fits the phone link's 4 KB
// messages too); a gadget that's gone from the list is deleted here with its saved values.
#define GAD_PART_BYTES 1400
#define GAD_ROOT "/gfs"
static bool gadFsOk = false;
static GadRow gadRows[UI_GAD_MAX];
static uint8_t *gadBuf = nullptr;                // a program as it arrives or is opened (PSRAM, G_SCRIPT_MAX)
static size_t gadBufN = 0;
static int gadWant = -1, gadWantPart = 0, gadWantTries = 0;
static uint32_t gadWantAt = 0, gadRestUntil = 0;
static const int16_t *gadPcm = nullptr;
static int gadPcmAt = 0;
static uint32_t gadSaidAt = 0;                   // the open gadget last asked Neddy to say something then (0: not this time)

static String gadPath(const char *dir, const char *id) { return String(dir) + "/" + id; }
static bool gadIdOk(const char *id) {            // 16 lowercase hex characters, nothing else (they name files)
  int n = 0;
  for (; id[n]; n++) if (!((id[n] >= '0' && id[n] <= '9') || (id[n] >= 'a' && id[n] <= 'f'))) return false;
  return n >= 8 && n <= 20;
}
static void gadIndexSave() {
  if (!gadFsOk) return;
  File f = LittleFS.open("/index", "w");
  if (!f) return;
  for (int i = 0; i < uiGadCount; i++) {
    const GadRow &r = gadRows[i];
    f.printf("%s\t%d\t%d\t%c\t%s\t%s\n", uiGadItems[i].id, r.v, r.have, r.state, r.colour, uiGadItems[i].title);
  }
  f.close();
}
// What a row shows: on the watch and current, still coming, being made, or phone only.
static uint8_t gadStateOf(const GadRow &r) {
  if (r.state == 'r') return r.have > 0 ? UI_GAD_READY                        // (an older version plays until the new one is here)
                           : r.trouble == 2 ? UI_GAD_FULL : r.trouble == 1 ? UI_GAD_STUCK : UI_GAD_GETTING;
  if (r.state == 'm') return r.have > 0 ? UI_GAD_READY : UI_GAD_MAKING;
  if (r.state == 'q') return r.have > 0 ? UI_GAD_READY : UI_GAD_WAITING;
  return r.have > 0 ? UI_GAD_READY : UI_GAD_PHONE;
}
static void gadIndexLoad() {
  uiGadCount = 0;
  File f = LittleFS.open("/index", "r");
  if (!f) return;
  while (f.available() && uiGadCount < UI_GAD_MAX) {
    String line = f.readStringUntil('\n');
    int t[5], k = 0, from = 0;
    for (int i = 0; i < (int)line.length() && k < 5; i++) if (line[i] == '\t') t[k++] = i;
    if (k < 5) continue;
    UiGadItem &g = uiGadItems[uiGadCount];
    GadRow &r = gadRows[uiGadCount];
    snprintf(g.id, sizeof(g.id), "%s", line.substring(from, t[0]).c_str());
    r.v = line.substring(t[0] + 1, t[1]).toInt();
    r.have = line.substring(t[1] + 1, t[2]).toInt();
    r.state = line[t[2] + 1];
    snprintf(r.colour, sizeof(r.colour), "%s", line.substring(t[3] + 1, t[4]).c_str());
    snprintf(g.title, sizeof(g.title), "%s", line.substring(t[4] + 1).c_str());
    if (!gadIdOk(g.id)) continue;
    if (r.have && !LittleFS.exists(gadPath("/g", g.id))) r.have = 0;
    g.colour = gFromHex(r.colour, UI_TEAL);
    g.state = gadStateOf(r);
    uiGadCount++;
  }
  f.close();
  uiGadKnown = true;
}
static void gadListChanged() { if (uiMenuOn() && uiShl == UI_SHL_GAD) uiAll = true; }
// The list from Neddy: replaces the one kept here; programs of gadgets no longer in it are deleted.
static void gadOnList(const String &text) {
  if (!gadFsOk) return;
  static UiGadItem *items = nullptr; static GadRow *rows = nullptr;   // (PSRAM, made once: too big for the loop's stack)
  if (!items) items = (UiGadItem *)heap_caps_malloc(sizeof(UiGadItem) * UI_GAD_MAX, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!rows) rows = (GadRow *)heap_caps_malloc(sizeof(GadRow) * UI_GAD_MAX, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!items || !rows) return;
  int n = 0;
  int at = text.indexOf("\"items\"");
  while (at >= 0 && n < UI_GAD_MAX) {
    int open = text.indexOf("{\"id\":\"", at);
    if (open < 0) break;
    int close = text.indexOf('}', open);
    if (close < 0) break;
    String one = text.substring(open, close + 1);
    at = close + 1;
    UiGadItem &g = items[n]; GadRow &r = rows[n];
    snprintf(g.id, sizeof(g.id), "%s", jsonString(one, "id").c_str());
    if (!gadIdOk(g.id)) continue;
    snprintf(g.title, sizeof(g.title), "%s", plain(jsonString(one, "t")).c_str());
    snprintf(r.colour, sizeof(r.colour), "%s", jsonString(one, "c").c_str());
    r.v = jsonInt(one, "v", 0);
    String st = jsonString(one, "s"); r.state = st.length() ? st[0] : 'p';
    r.have = 0; r.trouble = 0;
    for (int i = 0; i < uiGadCount; i++) if (!strcmp(uiGadItems[i].id, g.id)) r.have = gadRows[i].have;
    if (r.have && !LittleFS.exists(gadPath("/g", g.id))) r.have = 0;
    g.colour = gFromHex(r.colour, UI_TEAL);
    g.state = gadStateOf(r);
    n++;
  }
  for (int i = 0; i < uiGadCount; i++) {                         // gone from the list: its program and saved values go too
    bool kept = false;
    for (int j = 0; j < n; j++) if (!strcmp(items[j].id, uiGadItems[i].id)) kept = true;
    if (kept) continue;
    LittleFS.remove(gadPath("/g", uiGadItems[i].id));
    LittleFS.remove(gadPath("/s", uiGadItems[i].id));
    LittleFS.remove(gadPath("/p", uiGadItems[i].id));
  }
  if (gadWant >= 0) gadWant = -1;                                 // (the fetch starts again from the new list)
  memcpy(uiGadItems, items, sizeof(UiGadItem) * n); memcpy(gadRows, rows, sizeof(GadRow) * n);
  uiGadCount = n; uiGadKnown = true;
  gadIndexSave();
  gadListChanged();
  gadRestUntil = 0;
  gadSendKeptProblems();                                          // (a list means Neddy is listening: problems from offline play go now)
  LOGF("[gadgets] list: %d\n", n);
}
// Fetching a row didn't work (1: nothing came back or it was too big, 2: no room to keep it): its row says so, and all fetching rests
// for 5 minutes (a new list starts it again).
static void gadTrouble(int i, uint8_t what) {
  gadWant = -1; gadRestUntil = millis() + 300000UL;
  if (i < 0 || i >= uiGadCount) return;
  gadRows[i].trouble = what;
  uiGadItems[i].state = gadStateOf(gadRows[i]);
  gadListChanged();
}
static void gadAsk(int i, int part) {
  char m[96];
  snprintf(m, sizeof(m), "{\"type\":\"gadget.get\",\"id\":\"%s\",\"v\":%d,\"part\":%d}", uiGadItems[i].id, gadRows[i].v, part);
  netText(m);
  gadWant = i; gadWantPart = part; gadWantAt = millis();
}
// One part of the program being fetched: added to the buffer; the last one writes the file.
static void gadOnPart(const String &text) {
  if (gadWant < 0 || gadWant >= uiGadCount || !gadBuf) return;
  const int i = gadWant;
  if (jsonString(text, "id") != uiGadItems[i].id || jsonInt(text, "v", -1) != gadRows[i].v || jsonInt(text, "part", -1) != gadWantPart) return;
  if (jsonInt(text, "gone", 0)) { gadRows[i].state = 'p'; uiGadItems[i].state = gadStateOf(gadRows[i]); gadWant = -1; gadIndexSave(); gadListChanged(); return; }
  const int of = jsonInt(text, "of", 0);
  String hex = jsonString(text, "hex");
  if (gadWantPart == 0) gadBufN = 0;
  if (of <= 0 || of > G_SCRIPT_MAX / GAD_PART_BYTES + 1 || gadBufN + hex.length() / 2 > G_SCRIPT_MAX) { gadTrouble(i, 1); return; }
  for (int k = 0; k + 1 < (int)hex.length(); k += 2) {
    auto nib = [](char c) -> int { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 0; };
    gadBuf[gadBufN++] = (uint8_t)(nib(hex[k]) * 16 + nib(hex[k + 1]));
  }
  gadWantTries = 0;
  if (gadWantPart + 1 < of) { gadAsk(i, gadWantPart + 1); return; }
  File f = LittleFS.open(gadPath("/g", uiGadItems[i].id), "w");   // the whole program: kept for good (until it changes or is deleted)
  bool ok = f && f.write(gadBuf, gadBufN) == gadBufN;
  if (f) f.close();
  gadWant = -1;
  if (!ok) { LOGLN("[gadgets] couldn't store a program (flash full?)"); LittleFS.remove(gadPath("/g", uiGadItems[i].id)); gadTrouble(i, 2); return; }
  gadRows[i].have = gadRows[i].v; gadRows[i].trouble = 0;
  uiGadItems[i].state = gadStateOf(gadRows[i]);
  gadIndexSave();
  gadListChanged();
  LOGF("[gadgets] got %s v%d (%u bytes)\n", uiGadItems[i].id, gadRows[i].v, (unsigned)gadBufN);
}
// Fetches what's missing, one program at a time, while Neddy is reachable (and never during a recording or a talk).
static void gadFetchLoop() {
  if (!gadFsOk || !gadBuf || !wsUp || held || recState != RS_IDLE || uiGadOn) return;
  const uint32_t now = millis();
  if (gadWant >= 0) {
    if (now - gadWantAt < 15000UL) return;
    if (++gadWantTries > 3) { gadTrouble(gadWant, 1); return; }   // nothing back three times: try again in 5 minutes (the row says so)
    gadAsk(gadWant, gadWantPart);
    return;
  }
  if (gadRestUntil && (int32_t)(now - gadRestUntil) < 0) return;
  for (int i = 0; i < uiGadCount; i++)
    if (gadRows[i].state == 'r' && gadRows[i].have != gadRows[i].v) { gadWantTries = 0; gadAsk(i, 0); return; }
}
// The speaker gets a gadget's sound a little at a time (never more than ~0.1 s ahead), so a new sound cuts in almost at once.
static void gadSoundLoop() {
  if (!gadSoundN || !gadPcm || !playBuffer) return;
  while (gadPcmAt < gadSoundN && xStreamBufferBytesAvailable(playBuffer) < 3200) {
    int n = gadSoundN - gadPcmAt; if (n > 320) n = 320;
    if (xStreamBufferSend(playBuffer, gadPcm + gadPcmAt, n * 2, 0) == 0) break;
    gadPcmAt += n;
  }
  if (gadPcmAt >= gadSoundN) gadSoundN = 0;
}
// The motion chip while a gadget that shakes or tilts is open: the same axes auto-rotate uses (screen right, screen down), ~30 times a second.
static void gadMotionLoop() {
  static uint32_t lastPoll = 0, retryAt = 0;
  if (!uiGadOn || !gadMotionWanted) return;
  const uint32_t now = millis();
  if (!imuOn) { if (now < retryAt) return; if (!imuStart()) { retryAt = now + 10000UL; return; } }
  if (now - lastPoll < 33) return;
  lastPoll = now;
  int g[3];
  if (!imuSample(g, imuBig)) return;
  int right = -NEDDY_ROT_RIGHT_SIGN * g[NEDDY_ROT_RIGHT_AXIS], down = -NEDDY_ROT_DOWN_SIGN * g[NEDDY_ROT_DOWN_AXIS], face = g[NEDDY_IMU_UP_AXIS];
  gadMotion(now, right, down, face);
}
// What the engine needs from the watch.
static uint32_t gadHostNow() { return millis(); }
static void gadHostPlay(const int16_t *pcm, int n) {
  if (!PLAY_ANSWERS || speakerVolume <= 0) return;               // muted: silent, like the chime
  if (voiceAt && millis() - voiceAt < 400) return;               // Neddy is saying the gadget's words: one stream never carries two sources
  speakerWake();
  gadPcm = pcm; gadPcmAt = 0; gadSoundN = n;
  gadSoundLoop();
}
static void gadHostStop() { gadSoundN = 0; }
static bool gadHostSay(const char *text) {
  if (!wsUp) return false;
  String m = "{\"type\":\"gadget.say\",\"text\":\"";
  for (const char *p = text; *p; p++) {
    if (*p == '"' || *p == '\\') m += '\\';
    m += (*p < 32) ? ' ' : *p;
  }
  m += "\"}";
  netText(m.c_str());
  gadSaidAt = millis() | 1;
  return true;
}
// A gadget that closes takes its sounds with it: its own sound stops, and words it asked Neddy to say stop too (here and at the server).
static void gadQuiet() {
  const bool said = gadSaidAt && millis() - gadSaidAt < 60000UL;
  if (gadSoundN || said) { gadSoundN = 0; flushPlayback = true; }
  if (said && wsUp) netText("{\"type\":\"gadget.say.stop\"}");
  gadSaidAt = 0;
}
static void gadHostSave(const char *id, const char *data, int n) {
  if (!gadFsOk || !gadIdOk(id) || !LittleFS.exists(gadPath("/g", id))) return;   // (a gadget deleted meanwhile leaves nothing behind)
  File f = LittleFS.open(gadPath("/s", id), "w");
  if (f) { f.write((const uint8_t *)data, n); f.close(); }
}
static int gadHostLoad(const char *id, char *buf, int max) {
  if (!gadFsOk || !gadIdOk(id)) return 0;
  File f = LittleFS.open(gadPath("/s", id), "r");
  if (!f) return 0;
  int n = f.read((uint8_t *)buf, max);
  f.close();
  return n > 0 ? n : 0;
}
static void gadHostMotion(bool on) { gadMotionWanted = on; }
static void gadSendProblem(const char *id, int version, const char *what) {
  String m = String("{\"type\":\"gadget.problem\",\"id\":\"") + id + "\",\"v\":" + version + ",\"what\":\"";
  for (const char *p = what; *p; p++) { if (*p == '"' || *p == '\\') m += '\\'; m += (*p < 32) ? ' ' : *p; }
  m += "\"}";
  netText(m.c_str());
}
// A gadget that stopped while the watch was offline: what it said is kept (/p/<id>) and sent with the next list, so Neddy can still fix it.
static void gadHostProblem(const char *id, int version, const char *what) {
  LOGF("[gadgets] %s v%d stopped: %s\n", id, version, what);
  if (wsUp) { gadSendProblem(id, version, what); return; }
  if (!gadFsOk || !gadIdOk(id)) return;
  File f = LittleFS.open(gadPath("/p", id), "w");
  if (f) { f.printf("%d\n%s", version, what); f.close(); }
}
static void gadSendKeptProblems() {
  if (!gadFsOk || !wsUp) return;
  File dir = LittleFS.open("/p");
  if (!dir) return;
  char names[8][24]; int n = 0;
  for (File f = dir.openNextFile(); f && n < 8; f = dir.openNextFile()) {
    const char *base = strrchr(f.name(), '/'); base = base ? base + 1 : f.name();
    if (gadIdOk(base)) {
      String v = f.readStringUntil('\n'), what = f.readString();
      gadSendProblem(base, v.toInt(), what.c_str());
    }
    snprintf(names[n++], sizeof(names[0]), "%s", base);
    f.close();
  }
  dir.close();
  for (int k = 0; k < n; k++) LittleFS.remove(gadPath("/p", names[k]));
}
static uint32_t gadHostRand() { return esp_random(); }
// The UI's side: open a row's gadget (its program read from flash), pass touches, run a turn, close.
static bool gadUiOpen(int i) {
  if (!gadFsOk || !gadBuf || i < 0 || i >= uiGadCount) return false;
  File f = LittleFS.open(gadPath("/g", uiGadItems[i].id), "r");
  if (!f) { gadRows[i].have = 0; uiGadItems[i].state = gadStateOf(gadRows[i]); gadIndexSave(); return false; }
  gadBufN = f.read(gadBuf, G_SCRIPT_MAX);
  f.close();
  if (gadWant >= 0) gadWant = -1;                                 // (a fetch in progress used the same buffer: it starts again later)
  snprintf(gadTitle, sizeof(gadTitle), "%s", uiGadItems[i].title);   // ("This gadget stopped" says which to fix)
  gadOpen(uiGadItems[i].id, gadRows[i].have, gadRows[i].colour, (const char *)gadBuf, gadBufN);
  return gad.on;
}
static void gadUiTouch(uint32_t ms, bool down, int x, int y) { gadTouch(ms, down, x, y); }
static int gadUiTick(uint32_t ms, bool all) {
  if (gad.on) { gadTick(ms, all); if (!gad.on) gadQuiet(); }
  return gad.on ? -1 : (gadClosedHow < 0 ? 0 : gadClosedHow);
}
static void gadUiClose(int how) { gadClose(how); gadQuiet(); }
static bool gadUiBroken() { return gad.on && gad.broken; }
// At start: the partition (formatted the first time), the list kept from last time, and the hooks.
static void gadSetup() {
  gadBuf = (uint8_t *)heap_caps_malloc(G_SCRIPT_MAX + 16, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  gadFsOk = LittleFS.begin(true, GAD_ROOT, 6, "gadgets");
  if (gadFsOk) {
    if (!LittleFS.exists("/g")) LittleFS.mkdir("/g");
    if (!LittleFS.exists("/s")) LittleFS.mkdir("/s");
    if (!LittleFS.exists("/p")) LittleFS.mkdir("/p");
    gadIndexLoad();
  }
  uiGadNoStore = !gadFsOk;
  LOGF("[gadgets] storage %s, %d kept\n", gadFsOk ? "ok" : "MISSING (install with partitions.csv)", uiGadCount);
  gadHost = { gadHostNow, gadHostPlay, gadHostStop, gadHostSay, gadHostSave, gadHostLoad, gadHostMotion, gadHostProblem, gadHostRand };
  uiGadH = { gadUiOpen, gadUiTouch, gadUiTick, gadUiClose, gadUiBroken };
}

static void startSocket() {
  wsHeader = String("Authorization: Bearer ") + deviceToken;
  ws.beginSSL(NEDDY_SERVER, 443, "/api/device/audio");
  ws.setExtraHeaders(wsHeader.c_str());
  ws.onEvent(onSocket);
  ws.setReconnectInterval(1000);
  ws.enableHeartbeat(20000, 10000, 3);  // a short Wi-Fi hiccup shouldn't end the link
}

// ---------------------------------------------------------------- Wi-Fi and pairing
// ---------------------------------------------------------------- Wi-Fi setup (the QR code)
// First start, or after "forget Wi-Fi": the watch makes its own temporary Wi-Fi (Neddy-XXXX, with a random password) and shows a QR code that makes a
// phone join it. The phone then opens a page served by the watch (any address works: every name is sent to it) where the person picks their home Wi-Fi and types
// its password. The watch tries it, saves it in its own memory, and carries on. Nothing about the person's Wi-Fi is in the program itself.
// The saved networks live in the watch's own memory as w0s/w0p/w0u ... w4s/w4p/w4u, with wn (how many) and wck (the "last used" count).
// A watch set up before there could be several had one network under wssid/wpass: it becomes the first of the list.
static void wifiSaveList() {
  prefs.putInt("wn", wifiList.n);
  prefs.putUInt("wck", wifiList.clock);
  for (int i = 0; i < WIFI_MAX; i++) {
    char ks[6], kp[6], ku[6];
    snprintf(ks, sizeof(ks), "w%ds", i); snprintf(kp, sizeof(kp), "w%dp", i); snprintf(ku, sizeof(ku), "w%du", i);
    if (i < wifiList.n) { prefs.putString(ks, wifiList.net[i].ssid); prefs.putString(kp, wifiList.net[i].pass); prefs.putUInt(ku, wifiList.net[i].used); }
    else if (prefs.isKey(ks)) { prefs.remove(ks); prefs.remove(kp); prefs.remove(ku); }
  }
}
static void wifiLoadSaved() {
  wlClear(wifiList);
  wifiFromSettings = false;
  if (prefs.isKey("wn")) {
    int n = prefs.getInt("wn", 0);
    wifiList.clock = prefs.getUInt("wck", 0);
    for (int i = 0; i < n && i < WIFI_MAX; i++) {
      char ks[6], kp[6], ku[6];
      snprintf(ks, sizeof(ks), "w%ds", i); snprintf(kp, sizeof(kp), "w%dp", i); snprintf(ku, sizeof(ku), "w%du", i);
      String ss = prefs.getString(ks, ""), pp = prefs.getString(kp, "");
      if (ss.length() == 0 || ss.length() > 32 || pp.length() > 63) continue;
      WifiSaved &w = wifiList.net[wifiList.n++];
      memcpy(w.ssid, ss.c_str(), ss.length() + 1); memcpy(w.pass, pp.c_str(), pp.length() + 1);
      w.used = prefs.getUInt(ku, 0);
    }
  } else {
    String oldS = prefs.getString("wssid", ""), oldP = prefs.getString("wpass", "");   // the one network of an older version
    if (oldS.length()) wlAdd(wifiList, oldS.c_str(), oldP.c_str());
    wifiSaveList();
    prefs.remove("wssid"); prefs.remove("wpass");
  }
#if NEDDY_USE_SETTINGS_WIFI && !NEDDY_FORCE_QR_SETUP
  if (wifiList.n == 0 && strlen(WIFI_NAME) > 0 && strcmp(WIFI_NAME, "your Wi-Fi name") != 0) {   // edited in settings.h (not the placeholder): tried, not saved
    wlAdd(wifiList, WIFI_NAME, WIFI_PASSWORD);
    wifiFromSettings = true;
  }
#endif
  wifiSsid = wifiList.n ? wifiList.net[0].ssid : "";
  wifiPass = wifiList.n ? wifiList.net[0].pass : "";
}
// A network the setup just joined: added to the list (or its password changed), saved, and marked as just used.
static void wifiRemember(const String &s, const String &p) {
  if (wifiFromSettings) { wlClear(wifiList); wifiFromSettings = false; }   // the setup's network replaces the one from settings.h
  wlAdd(wifiList, s.c_str(), p.c_str());
  wifiSaveList();
  wifiSsid = s; wifiPass = p;
}
// A Wi-Fi added or removed in the Neddy app (You > Account > Your devices), passed on by the server while the watch is online. It is only saved here: the
// watch can't try it without leaving the network it is on, so it joins it the next time it looks for Wi-Fi and finds it (a phone's hotspot
// when away from home). The answer lists the saved names (never passwords) and the one in use, and comes on connecting too ("wifi.list").
static void wifiAppMessage(const String &kind, const String &text) {
  String id = jsonString(text, "id").substring(0, 16);
  bool ok = true;
  if (kind != "wifi.list") {
    char ssid[33], pass[64];
    int sl = wlHexDecode(jsonString(text, "ssid").c_str(), ssid, sizeof(ssid));
    if (kind == "wifi.add") {
      int pl = wlHexDecode(jsonString(text, "pass").c_str(), pass, sizeof(pass));
      ok = sl > 0 && pl >= 0 && wlPassOk(pl);
      if (ok) {
        wifiFromSettings = false;                           // the network from settings.h is kept, and now saved with the new one
        ok = wlAdd(wifiList, ssid, pass) >= 0;
      }
      memset(pass, 0, sizeof(pass));
    } else {
      int i = sl > 0 ? wlFind(wifiList, ssid) : -1;
      ok = i >= 0;
      if (ok) { wifiFromSettings = false; wlRemove(wifiList, i); }
    }
    if (ok) wifiSaveList();
    LOGF("[wifi] %s from the app: %s (%d saved)\n", kind.c_str(), ok ? "done" : "refused", wifiList.n);
  }
  static char out[512];
  String now = WiFi.status() == WL_CONNECTED ? WiFi.SSID() : String("");
  wlReport(wifiList, id.c_str(), ok, now.c_str(), out, sizeof(out));
  if (wsUp) netText(out);
}
static void wifiForget() {
  wlClear(wifiList);
  wifiSaveList();
  prefs.remove("wssid"); prefs.remove("wpass");
  wifiSsid = ""; wifiPass = "";
  wifiFromSettings = false;
}
static String jsonEsc(const String &s) {
  String o;
  for (size_t i = 0; i < s.length(); i++) {
    unsigned char c = (unsigned char)s[i];
    if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
    else if (c < 0x20) { char b[8]; snprintf(b, sizeof(b), "\\u%04x", c); o += b; }
    else o += (char)c;
  }
  return o;
}

// What the two setups share: the networks the watch can see, and a tap on the screen (which switches between them).
enum { SETUP_DONE = 1, SETUP_SWITCH = 2, SETUP_BACK = 3 };
struct WNet { String ssid; int rssi; bool open; };
static WNet wnets[16];
static int wnetN = 0;
static void wnetCollect() {
  int n = WiFi.scanComplete();
  wnetN = 0;
  for (int i = 0; i < n && i < 40; i++) {
    String s = WiFi.SSID(i);
    if (s.length() == 0) continue;
    int r = WiFi.RSSI(i);
    bool open = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
    int at = -1;
    for (int k = 0; k < wnetN; k++) if (wnets[k].ssid == s) { at = k; break; }
    if (at >= 0) { if (r > wnets[at].rssi) { wnets[at].rssi = r; wnets[at].open = open; } continue; }
    if (wnetN < 16) { wnets[wnetN].ssid = s; wnets[wnetN].rssi = r; wnets[wnetN].open = open; wnetN++; }
  }
  for (int i = 1; i < wnetN; i++) {                         // strongest first
    WNet t = wnets[i];
    int j = i - 1;
    while (j >= 0 && wnets[j].rssi < t.rssi) { wnets[j + 1] = wnets[j]; j--; }
    wnets[j + 1] = t;
  }
  WiFi.scanDelete();
}
static void wnetScanBlocking() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  WiFi.scanNetworks();
  wnetCollect();
}
static bool setupTapped() {                                // true once, when a finger has touched the screen and lifted (a short tap, not a swipe)
  static bool down = false;
  static unsigned long at = 0, polled = 0;
  static int x0 = 0, y0 = 0, lx = 0, ly = 0;
  if (!touchOk || millis() - polled < 16) return false;
  polled = millis();
  int x = 0, y = 0;
  int r = touchRead(&x, &y);
  if (r < 0) return false;
  if (r == 1) {
    if (!down) { down = true; at = millis(); x0 = x; y0 = y; }
    lx = x; ly = y;
    return false;
  }
  if (!down) return false;
  down = false;
  return millis() - at < 700 && abs(lx - x0) < 40 && abs(ly - y0) < 40;
}

// While adding a Wi-Fi, the big button goes back to the watch as it was (nothing saved, the other networks untouched).
static bool setupBackPressed() {
  static bool was = true;                                  // (true: a press already down when the setup opens doesn't count)
  bool now = digitalRead(PIN_PWR_KEY) == HIGH;
  bool edge = now && !was;
  was = now;
  return edge || pmuKeyShort();
}

// The temporary-Wi-Fi setup. Returns SETUP_DONE once the watch has joined a Wi-Fi, or SETUP_SWITCH when the person taps the screen to use Bluetooth instead.
static int wifiSetupHotspot() {
  uiActive = false;
  uiClearCard();
  wnetScanBlocking();                                      // look around first: scanning while the temporary Wi-Fi is up makes phones drop off it

  char name[16];
  snprintf(name, sizeof(name), "Neddy-%04X", (unsigned)(esp_random() & 0xFFFF));
  static const char alphabet[] = "abcdefghjkmnpqrstuvwxyz23456789";
  char pw[9];
  for (int i = 0; i < 8; i++) pw[i] = alphabet[esp_random() % 31];
  pw[8] = 0;
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(name, pw);
  delay(200);
  IPAddress ip = WiFi.softAPIP();
  String portal = String("http://") + ip.toString() + "/";
  String joinQr = String("WIFI:T:WPA;S:") + name + ";P:" + pw + ";;";
  DNSServer dns;
  dns.setErrorReplyCode(DNSReplyCode::NoError);
  dns.start(53, "*", ip);                                   // every name goes to the watch, so the page opens whatever the phone asks for
  WebServer web(80);
  String pendSsid, pendPass;
  bool pending = false;
  int state = 0;                                            // 0 waiting, 1 trying, 2 joined, 3 failed
  int hitsPage = 0, hitsProbe = 0, hitsOther = 0;            // what the phone has asked for (shown at the bottom of the screen)
  auto redirect = [&]() { hitsOther++; web.sendHeader("Location", portal, true); web.send(302, "text/plain", ""); };
  auto probe = [&]() { hitsProbe++; web.sendHeader("Location", portal, true); web.send(302, "text/plain", ""); };
  web.on("/", HTTP_GET, [&]() { hitsPage++; web.sendHeader("Cache-Control", "no-store"); web.send(200, "text/html", NEDDY_SETUP_PAGE); });
  web.on("/scan", HTTP_GET, [&]() {
    if (web.hasArg("again") && WiFi.scanComplete() != WIFI_SCAN_RUNNING) WiFi.scanNetworks(true);
    if (WiFi.scanComplete() == WIFI_SCAN_RUNNING) { web.send(200, "application/json", "{\"scanning\":true}"); return; }
    if (WiFi.scanComplete() >= 0) wnetCollect();
    String j = "{\"networks\":[";
    for (int i = 0; i < wnetN; i++) {
      if (i) j += ",";
      j += "{\"ssid\":\"" + jsonEsc(wnets[i].ssid) + "\",\"rssi\":" + String(wnets[i].rssi) + ",\"open\":" + (wnets[i].open ? "true" : "false") + "}";
    }
    j += "]}";
    web.send(200, "application/json", j);
  });
  web.on("/connect", HTTP_POST, [&]() {
    String s = web.arg("ssid"), p = web.arg("pass");
    if (s.length() == 0 || s.length() > 32 || p.length() > 63 || (p.length() > 0 && p.length() < 8)) {
      web.send(200, "application/json", "{\"ok\":false,\"message\":\"That name or password does not look right. Passwords are 8 to 63 characters.\"}");
      return;
    }
    pendSsid = s;
    pendPass = p;
    pending = true;
    state = 1;
    web.send(200, "application/json", "{\"ok\":true}");
  });
  web.on("/status", HTTP_GET, [&]() {
    const char *names[5] = { "idle", "trying", "ok", "fail", "saved" };
    web.send(200, "application/json", String("{\"state\":\"") + names[state] + "\"}");
  });
  const char *probes[] = { "/generate_204", "/gen_204", "/hotspot-detect.html", "/library/test/success.html", "/connecttest.txt", "/ncsi.txt", "/fwlink", "/redirect" };
  for (const char *path : probes) web.on(path, HTTP_GET, probe);   // the little web addresses phones try to find out whether there is internet
  web.onNotFound(redirect);
  web.begin();
  LOGF("[setup] %s %s\n", name, pw);

  int stage = 0, shownHits = -1;
  auto serve = [&](unsigned long ms) { unsigned long t = millis(); while (millis() - t < ms) { dns.processNextRequest(); web.handleClient(); delay(10); } };
  unsigned long lastPhone = millis();
  bool done = false, switchMode = false, backOut = false;
  while (!done) {
    dns.processNextRequest();
    web.handleClient();
    int stations = WiFi.softAPgetStationNum();
    if (stations > 0) lastPhone = millis();
    int want = stations > 0 ? UI_SETUP_PAGE : UI_SETUP_JOIN;
    if (!pending && stage == UI_SETUP_JOIN && stations == 0 && setupTapped()) { switchMode = true; break; }   // a tap on the first screen: Bluetooth instead
    if (uiSetupAdding && !pending && setupBackPressed()) { backOut = true; break; }   // adding one: the big button goes back
    if (!pending && stage != want) {
      stage = want;
      shownHits = -1;
      uiSetupScreen(stage, name, stage == UI_SETUP_JOIN ? joinQr.c_str() : portal.c_str(), ip.toString().c_str());
    }
    if (!pending && (stage == UI_SETUP_PAGE || stage == UI_SETUP_JOIN) && (hitsPage + hitsProbe + hitsOther != shownHits)) {
      shownHits = hitsPage + hitsProbe + hitsOther;
      if (shownHits > 0) {
        char d[64];
        snprintf(d, sizeof(d), "reached watch: page %d  checks %d  other %d", hitsPage, hitsProbe, hitsOther);
        uiSetupDiag(d);
      }
    }
    if (pending) {
      pending = false;
      stage = UI_SETUP_TRYING;
      uiSetupScreen(stage, pendSsid.c_str(), "", "");
      WiFi.begin(pendSsid.c_str(), pendPass.c_str());
      unsigned long t0 = millis();
      bool missing = false;                                 // "not found" seen at any moment of the try (auto-reconnect makes the last moment unreliable)
      while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { if (WiFi.status() == WL_NO_SSID_AVAIL) missing = true; dns.processNextRequest(); web.handleClient(); delay(20); }
      if (WiFi.status() == WL_CONNECTED) {
        wifiRemember(pendSsid, pendPass);
        state = 2;
        uiSetupScreen(UI_SETUP_DONE, wifiSsid.c_str(), "", "");
        serve(4000);                                        // long enough for the phone's page to read "ok"
        done = true;
      } else if (missing) {                              // not to be seen (an iPhone may turn its hotspot off while it is on the watch's Wi-Fi): saved, tried later
        WiFi.disconnect(false);
        wifiRemember(pendSsid, pendPass);
        state = 4;
        uiSetupScreen(UI_SETUP_SAVED, pendSsid.c_str(), "", "");
        serve(5000);
        done = true;
      } else {
        WiFi.disconnect(false);
        state = 3;
        uiSetupScreen(UI_SETUP_FAIL, pendSsid.c_str(), "", "");
        serve(3500);
        stage = 0;                                          // draws the page screen again
      }
    }
    if (millis() - lastPhone > (uiSetupAdding ? 3UL : 15UL) * 60UL * 1000UL) ESP.restart();   // nobody came: start over (adding one: back to the watch sooner)
    delay(5);
  }
  web.stop();
  dns.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  return backOut ? SETUP_BACK : switchMode ? SETUP_SWITCH : SETUP_DONE;
}

// ---------------------------------------------------------------- Wi-Fi setup by Bluetooth
// The watch advertises a small Bluetooth service (Neddy-XXXX). The phone's browser (Chrome, from the QR code) connects, reads the list of Wi-Fi networks the watch
// sees, and writes back the code from the QR, the Wi-Fi name and its password (three lines of text, in pieces of up to 100 bytes). The watch checks the code,
// tries the Wi-Fi, says "trying", then "ok" or "fail" (the page reads that), saves the Wi-Fi and carries on. The same three numbers are in watch-setup.html.
static volatile bool bleConnected = false, bleFresh = false;
static String bleIn;
static BLECharacteristic *bleStatusChar = nullptr;
static bool bleMemoryReleased = false;                     // after a finished setup the Bluetooth memory is given back (it can't start again until a restart)
static void bleStatus(const char *text) { if (bleStatusChar) bleStatusChar->setValue((uint8_t *)text, strlen(text)); }
class NeddyBleServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *) override { bleConnected = true; }
  void onDisconnect(BLEServer *) override { bleConnected = false; BLEDevice::startAdvertising(); }
};
class NeddyBleWriteCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    auto v = c->getValue();                                // (a String or a std::string, depending on the core's version: both have these two)
    const char *p = v.c_str();
    size_t n = v.length();
    for (size_t i = 0; i < n && bleIn.length() < 400; i++) bleIn += p[i];
    int lines = 0;
    for (size_t i = 0; i < bleIn.length(); i++) if (bleIn[i] == '\n') lines++;
    if (lines >= 3) bleFresh = true;                       // code, name, password: all there
  }
};

static int wifiSetupBluetooth() {
  if (bleMemoryReleased) return SETUP_SWITCH;
  uiActive = false;
  uiClearCard();
  wnetScanBlocking();                                      // the networks, before Bluetooth shares the radio
  char suffix[8], name[16], key[8];
  snprintf(suffix, sizeof(suffix), "%04X", (unsigned)(esp_random() & 0xFFFF));
  snprintf(name, sizeof(name), "Neddy-%s", suffix);
  snprintf(key, sizeof(key), "%06u", (unsigned)(esp_random() % 1000000UL));
  String url = String(NEDDY_SETUP_URL) + "#n=" + suffix + "&k=" + key;      // after the # nothing is sent to any server
  bleIn = "";
  bleFresh = false;
  bleConnected = false;
  BLEDevice::init(name);
  BLEServer *server = BLEDevice::createServer();
  BLEService *svc = nullptr;
  if (server) svc = server->createService(NEDDY_BLE_SERVICE);
  if (!server || !svc) {                                    // Bluetooth didn't start (seen on a 1.75C): use the temporary Wi-Fi setup instead of crashing
    LOGLN("[setup] Bluetooth didn't start: using the Wi-Fi hotspot setup");
    bleMemoryReleased = true;                               // (never tried again until a restart)
    return SETUP_SWITCH;
  }
  server->setCallbacks(new NeddyBleServerCb());
  BLECharacteristic *netsChar = svc->createCharacteristic(NEDDY_BLE_NETWORKS, BLECharacteristic::PROPERTY_READ);
  BLECharacteristic *credChar = svc->createCharacteristic(NEDDY_BLE_CREDENTIALS, BLECharacteristic::PROPERTY_WRITE);
  bleStatusChar = svc->createCharacteristic(NEDDY_BLE_STATUS, BLECharacteristic::PROPERTY_READ);
  credChar->setCallbacks(new NeddyBleWriteCb());
  String list = String("{\"n\":\"") + suffix + "\",\"w\":[";
  bool first = true;
  for (int i = 0; i < wnetN; i++) {
    String item = String(first ? "" : ",") + "[\"" + jsonEsc(wnets[i].ssid) + "\"," + String(wnets[i].rssi) + "," + (wnets[i].open ? "1" : "0") + "]";
    if (list.length() + item.length() + 3 > 480) break;      // a read gives at most about 500 bytes
    list += item;
    first = false;
  }
  list += "]}";
  netsChar->setValue((uint8_t *)list.c_str(), list.length());
  bleStatus("ready");
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(NEDDY_BLE_SERVICE);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  LOGF("[setup] bluetooth %s key %s\n", name, key);

  int shown = 0, result = 0;
  unsigned long lastPhone = millis();
  while (!result) {
    int want = bleConnected ? UI_SETUP_BLE_PHONE : UI_SETUP_BLE;
    if (want != shown) { shown = want; uiSetupScreen(want, name, url.c_str(), ""); }
    if (bleConnected) lastPhone = millis();
    if (!bleConnected && setupTapped()) { result = SETUP_SWITCH; break; }   // a tap: the temporary Wi-Fi setup instead (for iPhones)
    if (uiSetupAdding && !bleFresh && setupBackPressed()) { result = SETUP_BACK; break; }   // adding one: the big button goes back
    if (bleFresh) {
      bleFresh = false;
      String in = bleIn;
      bleIn = "";
      int a = in.indexOf('\n'), b = a < 0 ? -1 : in.indexOf('\n', a + 1), c = b < 0 ? -1 : in.indexOf('\n', b + 1);
      String k = a < 0 ? "" : in.substring(0, a), s = b < 0 ? "" : in.substring(a + 1, b), p = c < 0 ? "" : in.substring(b + 1, c);
      if (c < 0 || k != key || s.length() == 0 || s.length() > 32 || p.length() > 63 || (p.length() > 0 && p.length() < 8)) {
        bleStatus("badkey");
        shown = 0;
        continue;
      }
      bleStatus("trying");
      uiSetupScreen(UI_SETUP_TRYING, s.c_str(), "", "");
      WiFi.mode(WIFI_STA);
      WiFi.begin(s.c_str(), p.c_str());
      unsigned long t0 = millis();
      bool missing = false;                                 // (as in the other setup: "not found" at any moment of the try)
      while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { if (WiFi.status() == WL_NO_SSID_AVAIL) missing = true; delay(50); }
      if (WiFi.status() == WL_CONNECTED) {
        wifiRemember(s, p);
        bleStatus("ok");
        uiSetupScreen(UI_SETUP_DONE, wifiSsid.c_str(), "", "");
        delay(2500);                                       // long enough for the phone's page to read "ok"
        result = SETUP_DONE;
      } else if (missing) {                              // not to be seen right now (out of range, or a hotspot not on yet): saved, tried later
        WiFi.disconnect();
        wifiRemember(s, p);
        bleStatus("saved");
        uiSetupScreen(UI_SETUP_SAVED, s.c_str(), "", "");
        delay(3500);
        result = SETUP_DONE;
      } else {
        WiFi.disconnect();
        bleStatus("fail");
        uiSetupScreen(UI_SETUP_FAIL, s.c_str(), "", "");
        delay(3000);
        shown = 0;
      }
    }
    if (millis() - lastPhone > (uiSetupAdding ? 3UL : 15UL) * 60UL * 1000UL) ESP.restart();   // nobody came: start over (adding one: back to the watch sooner)
    delay(20);
  }
  bleStatusChar = nullptr;
  BLEDevice::deinit(result == SETUP_DONE);                 // done: the memory goes back to the program (TLS needs it); a tap: keep it so Bluetooth can start again
  if (result == SETUP_DONE) bleMemoryReleased = true;
  if (result == SETUP_DONE && phoneKnown) { screenBoot("Restarting"); delay(800); ESP.restart(); }   // a linked phone needs Bluetooth back: a restart returns it
  return result;
}

// "Add Wi-Fi": the setup runs from a fresh start (Bluetooth and the setup's own Wi-Fi need the memory the connection to Neddy is using).
static void wifiAddStart() {
  prefs.putBool("addwifi", true);
  screenBoot("Opening Wi-Fi setup");
  delay(500);
  ESP.restart();
}

// Wi-Fi setup: Bluetooth first (the QR opens a page in the phone's browser); a tap on the screen swaps to the temporary Wi-Fi, and back.
// `adding`: opened with Add Wi-Fi (other networks are saved): the big button goes back.
static void wifiSetupRun(bool adding) {
  int m = NEDDY_BLE_FIRST ? 0 : 1;
  uiSetupAdding = adding;
  for (;;) {
    if (m == 0 && bleMemoryReleased) m = 1;
    step(m == 0 ? "Bluetooth setup" : "hotspot setup");
    int r = (m == 0) ? wifiSetupBluetooth() : wifiSetupHotspot();
    if (r == SETUP_DONE) { uiSetupAdding = false; return; }
    if (r == SETUP_BACK) { uiSetupAdding = false; screenBoot("Back to the watch"); delay(400); ESP.restart(); }   // (a fresh start gives the memory back)
    m ^= 1;
  }
}

// ---- finding a Wi-Fi without holding the watch up
// One look: an async scan, then the saved networks it can see are tried one after another, strongest first (15 s each). A look that joins
// nothing leaves the radio off and the watch carries on without Wi-Fi until the next look (wlBackoffMs). Called every turn while not joined.
static int wjOrder[WIFI_MAX], wjN = 0, wjAt = 0, wjFails = 0;
static unsigned long wjSince = 0;
static int wjInRange = 0;               // how many of this look's tries are networks the scan saw (the rest get a short try)
static bool wjQuick = false;            // this try is the quick one: the network used last, straight away, before any scan
static bool wjWide = false;             // this look also tries saved networks the scan didn't see (hidden ones, or an iPhone hotspot that hides): after a talk
                                        // press, and every third look
static int wjSkip = -1;                 // a network to leave out of the next look (it joined but never reached Neddy: a sign-in page, a hotspot without data)
static unsigned long wifiJoinedAt = 0, wjLastHop = 0;
static bool wifiReached = false;        // reached Neddy since joining this Wi-Fi
#define WJ_TRY_MS 15000
#define WJ_QUICK_MS 8000
static void wifiRadioOn() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(batterySaver);  // saver on: the radio sleeps between messages; off: faster answers
  setCpuFrequencyMhz(batterySaver ? 160 : 240);
}
static void wjStartTry() {
  const WifiSaved &w = wifiList.net[wjOrder[wjAt]];
  wifiSsid = w.ssid; wifiPass = w.pass;
  if (mode == M_WIFI) screenState();                  // the "Joining Wi-Fi" screen names the one being tried
  WiFi.begin(w.ssid, w.pass);
  wj = WJ_TRY; wjSince = millis();
  LOGF("[wifi] trying %s\n", w.ssid);
}
static void wjLookFailed() {
  wjFails++; wjLooks++;
  wifiAway = true;
  wjNext = millis() + wlBackoffMs(wjFails);
  wj = WJ_IDLE;
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);                                // the radio rests until the next look
  LOGF("[wifi] no saved Wi-Fi joined; looking again in %lu s\n", (unsigned long)(wlBackoffMs(wjFails) / 1000));
}
// Returns true while joined. Never waits more than a moment.
static bool wifiTurn() {
  if (WiFi.status() == WL_CONNECTED) {
    if (wj != WJ_IDLE || wifiAway || !wifiEverJoined) {
      int i = wlFind(wifiList, WiFi.SSID().c_str());
      if (i >= 0 && !wifiFromSettings) { wlUse(wifiList, i); wifiSaveList(); }
      wifiSsid = WiFi.SSID();
      if (wifiAway && recPending()) recAutoArmed = true;   // a recording made without Wi-Fi goes up now
      wifiAway = false; wjFails = 0; wj = WJ_IDLE; wjQuick = false; wifiEverJoined = true;
      wifiJoinedAt = millis(); wifiReached = false;
      LOGF("[wifi] joined %s, address %s\n", wifiSsid.c_str(), WiFi.localIP().toString().c_str());
    }
    return true;
  }
  unsigned long now = millis();
  if (wj == WJ_IDLE) {
    if (wifiAway && (long)(now - wjNext) < 0) return false;
    wifiRadioOn();
    if (!wifiAway && !wjQuick) {                      // not away (starting, waking from sleep, a dropped link): the one used last first, no scan (quicker)
      int last = -1;
      for (int i = 0; i < wifiList.n; i++) if (last < 0 || wifiList.net[i].used > wifiList.net[last].used) last = i;
      if (last >= 0) { wjQuick = true; wjOrder[0] = last; wjN = 1; wjAt = 0; wjStartTry(); return false; }
    }
    wjQuick = false;
    WiFi.disconnect();
    WiFi.scanNetworks(true);                          // async: the screen and buttons carry on while it looks
    wj = WJ_SCAN; wjSince = now;
    return false;
  }
  if (wj == WJ_SCAN) {
    int n = WiFi.scanComplete();
    if (n == WIFI_SCAN_RUNNING && now - wjSince < 10000) return false;
    static String names[24];
    static const char *namePtr[24];
    static int rssi[24];
    int seen = 0;
    for (int i = 0; i < n && seen < 24; i++) { names[seen] = WiFi.SSID(i); if (!names[seen].length()) continue; rssi[seen] = WiFi.RSSI(i); namePtr[seen] = names[seen].c_str(); seen++; }
    WiFi.scanDelete();
    int all = wlOrder(wifiList, namePtr, rssi, seen, wjOrder);
    int inRange = wlInRange(wifiList, namePtr, seen);
    if (wjSkip >= 0) {                                // left out this once (joined last time but never reached Neddy)
      int k = 0;
      for (int i = 0; i < all; i++) { if (wjOrder[i] == wjSkip) { if (i < inRange) inRange--; continue; } wjOrder[k++] = wjOrder[i]; }
      all = k; wjSkip = -1;
    }
    wjInRange = inRange;
    wjN = inRange;                                    // only the ones in range...
    if (wjWide || (wjLooks + 1) % 3 == 0) wjN = all;  // ...or, after a talk press and every third look, the unseen ones too (a short try each)
    wjWide = false;
    if (wjN == 0 && n < 0) wjN = all < 2 ? all : 2;   // ...unless the scan itself failed: then the two used last
    if (wjN == 0 && !wifiAway && !wifiEverJoined) wjN = all < 1 ? all : 1;   // the very first look: the one used last too (it may be hidden)
    LOGF("[wifi] scan: %d networks, %d saved in range, trying %d\n", seen, inRange, wjN);
    if (wjN == 0) { wjLookFailed(); return false; }
    wjAt = 0;
    wjStartTry();
    return false;
  }
  // WJ_TRY: joined is handled above; a wrong password or a network that has gone ends the try early
  wl_status_t st = WiFi.status();
  bool gaveUp = now - wjSince > (wjQuick || wjAt >= wjInRange ? WJ_QUICK_MS : WJ_TRY_MS) || (now - wjSince > 4000 && (st == WL_CONNECT_FAILED || st == WL_NO_SSID_AVAIL));
  if (!gaveUp) return false;
  WiFi.disconnect();
  if (wjQuick) { wj = WJ_IDLE; return false; }        // the quick try didn't work: a full look next turn (wjQuick stays set until it starts)
  if (++wjAt < wjN) wjStartTry(); else wjLookFailed();
  return false;
}

// Shows a code and waits until the person has typed it in the app. Returns true once paired.
static bool pairWithNeddy() {
  for (int round = 0; round < 1000; round++) {
    int status = 0;
    String answer = httpPost("/api/device/pair/start",
                             String("{\"model\":\"") + DEVICE_MODEL + "\"}", status);
    String code = jsonString(answer, "code");
    String pollToken = jsonString(answer, "pollToken");
    if (status != 201 || code.length() != 6 || pollToken.length() == 0) {
      LOGF("[pair] couldn't get a code (status %d): %s\n", status, answer.c_str());
      screenProblem("Can't reach Neddy",
                    String("Checking again in a few seconds. (code ") + status + ") " + netWhy);
      delay(6000);
      if (WiFi.status() != WL_CONNECTED) return false;
      continue;
    }
    LOGF("[pair] show code %s\n", code.c_str());
    unsigned long until = millis() + 590000UL;
    int shownSeconds = -1;
    unsigned long lastPoll = 0;
    while (millis() < until) {
      int left = (until - millis()) / 1000;
      if (left != shownSeconds) {
        shownSeconds = left;
        if (left % 5 == 0 || left > 585) screenPair(code, left);
      }
      if (millis() - lastPoll > 3000) {
        lastPoll = millis();
        int st = 0;
        String poll = httpPost("/api/device/pair/poll", String("{\"pollToken\":\"") + pollToken + "\"}", st);
        String result = jsonString(poll, "status");
        if (result == "paired") {
          String token = jsonString(poll, "token");
          String name = jsonString(poll, "name");
          if (token.length() > 20) {
            deviceToken = token;
            if (name.length()) deviceName = name;
            prefs.putString("token", deviceToken);
            prefs.putString("name", deviceName);
            LOGLN("[pair] paired!");
            if (!prefs.getBool("tour", false)) { tourWanted = true; prefs.putBool("tourDue", true); }   // the first time: the tour, once ready (kept through a restart)
            screenBoot("Paired!");
            delay(1500);
            return true;
          }
        } else if (result == "expired") {
          break;  // ask for a fresh code
        }
      }
      if (WiFi.status() != WL_CONNECTED) return false;
      delay(100);
    }
  }
  return false;
}

// ---------------------------------------------------------------- start and run
// A glassy tink on the speaker as Neddy's knuckles land: nothing when muted, or when they've turned the notice sound off ("no chime on
// my watch": the idle fact "ch", which the knocks follow too).
static void playTink() {
#if PLAY_ANSWERS
  if (!playBuffer || speakerVolume <= 0 || (!knockSound && !demoOn)) return;
  static int16_t *tink = nullptr;                  // 110 ms, made once, kept in PSRAM (the chip's own memory is for the radios)
  if (!tink) {
    tink = (int16_t *)heap_caps_malloc(1760 * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!tink) return;
    sfxTink(tink, 1760, (float)SAMPLE_RATE, 5200.0f);
  }
  xStreamBufferSend(playBuffer, tink, 1760 * 2, 0);
#endif
}
// After a moment is skipped: wait (up to 1.5 s) for the finger or the small button to be let go, so the skipping press isn't also
// taken as talking (the small button held) or as a tap on the screen that comes back.
static int touchRead(int *x, int *y);
static void momentLetGo() {
  const unsigned long t0 = millis();
  int x, y;
  while (millis() - t0 < 1500 && (digitalRead(BUTTON) == LOW || touchRead(&x, &y) == 1)) delay(10);
}
// A new notice on paper (neddy_ui.h asks with uiNoticeIntro): Neddy knocks on the glass three times and the sheet rises with him holding
// it, about 2.3 s, then the card writes the notice on it. The same when a heads-up still unanswered comes back (uiNoticeAgain: they woke
// the watch, or 30 s went by): its knocks are heard if the heads-up came with its sound on. A tap or the small button skips to the card
// (the big button isn't read here: its press would open the menu once this ends). Neddy's connection is kept up meanwhile.
static void noticeIntroLoop() {
  if (!uiNoticeIntro) return;
  if (!(uiCard.on && uiCard.kind == UI_CARD_NOTICE) || !moMemory()) { uiNoticeIntro = uiNoticeAgain = false; uiAll = true; return; }
  // Knocking again is heard if the heads-up came with its sound on, and only in its first hour (later, perhaps at night, it's silent).
  if (uiNoticeAgain) noticeIntroSound = demoOn || (noticeChimeOk && millis() - uiNoticeSince < 3600000UL && !held && mode == M_READY && uiRec.state == UI_RECS_OFF);
  if (noticeIntroSound) speakerWake();
  uiMarksOff();
  int x, y, w, peekTop;
  uiPaperScreen(&x, &y, &w, &peekTop);
  moNoticeIntroStart(x, y, w, peekTop);
  momentSkipped = false;
  bool pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH;
  const uint32_t t0 = millis();
  for (;;) {
    const uint32_t t = millis() - t0;
    if (!moNoticeIntroDraw(t)) break;
    if (moTinkDue) { moTinkDue = 0; if (noticeIntroSound) playTink(); }
    if (socketStarted) ws.loop();
    if (!(uiCard.on && uiCard.kind == UI_CARD_NOTICE)) break;   // answered elsewhere or cleared meanwhile: no blank sheet
    if (voiceSince(t0)) break;                    // Neddy is talking: his words come first
    int tx, ty;
    if (momentPwr(pwrHeld)) { momentSkipped = true; break; }
    // The small button during a knock again is left to the talk code (they want to ask about it); otherwise a skip is waited out.
    if (uiNoticeAgain && digitalRead(BUTTON) == LOW) { momentSkipped = true; break; }
    if (t > 300 && (touchRead(&tx, &ty) == 1 || digitalRead(BUTTON) == LOW)) { momentSkipped = true; momentLetGo(); break; }
    delay(1);
  }
  noticeIntroSound = false;
  uiNoticeIntro = uiNoticeAgain = false;
  uiNotice.drawnAt = millis();                    // a tap in the next 600 ms landed on the sheet as it arrived: ignored
  uiActivity(millis());
  uiAll = true;                                   // the card writes the notice on the sheet
}

// Plays the low-battery moment for `level` percent (also the demo's). False when it was cut short (a tap, the small button, a notice).
static bool batteryMomentPlay(int level) {
  if (!moMemory()) return false;
  uiMarksOff();
  speakerWake();
  moBatteryStart(level);
  momentSkipped = false;
  bool whole = true, pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH;
  const uint32_t t0 = millis();
  for (;;) {
    const uint32_t t = millis() - t0;
    if (!moBatteryDraw(t)) break;
    if (moTinkDue) { moTinkDue = 0; playTink(); }
    if (socketStarted) ws.loop();                 // Neddy's connection stays up (its pings are answered)
    if (uiNoticeIntro || uiNoticeWant || (uiCard.on && uiCard.kind == UI_CARD_NOTICE)) { whole = false; break; }   // a notice came: it goes first
    if (voiceSince(t0)) { whole = false; break; } // Neddy is talking: his words come first
    int tx, ty;
    if (momentPwr(pwrHeld)) { momentSkipped = true; whole = false; break; }
    if (t > 400 && (touchRead(&tx, &ty) == 1 || digitalRead(BUTTON) == LOW)) { momentSkipped = true; whole = false; momentLetGo(); break; }
    delay(1);
  }
  uiActivity(millis());
  uiAll = true;                                   // the usual screen comes back
  return whole;
}

// Neddy's low-battery moment (neddy_moment.h; when, uiBatteryMomentDue in neddy_ui.h): about 8 s, only on the idle face while it's
// bright (a quiet watch someone has just looked at, or that has just finished something: never over words still being read), never
// in the first 20 s after starting, not with Settings > Animation on Saver or the moment turned off ("lb"). A tap or the small button
// ends it, and so does a notice arriving (it comes first). Neddy's connection is kept up while it plays.
static void batteryMomentLoop() {
  static unsigned long lastLook = 0;
  if (millis() - lastLook < 1000 || millis() < 20000) return;
  lastLook = millis();
  const int level = uiBatteryMomentDue(uiIdle.bat, uiIdle.chg || statUsb || statCharging);
  if (!level) return;
  if (uiFpsLevel == 0 || !uiBatMoOn) { uiBatteryMomentDone(level); return; }   // Saver, or turned off: no moment for this one
  if (!uiIdleOn || uiScreenOff || uiDimmed || (mode != M_READY && mode != M_LINK) || held || uiTouchTalk || recState != RS_IDLE ||
      uiRec.state != UI_RECS_OFF || uiCard.on || pendingDo != DO_NONE || uiNoticeIntro || uiNoticeWant || demoStep) return;
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  uiBatteryMomentDone(level);
  LOGF("[battery] low-battery moment at %d%%\n", uiIdle.bat);
  batteryMomentPlay(uiIdle.bat);
}

// Plugged in and full (neddy_moment.h; when, uiChargeMomentDue in neddy_ui.h): Neddy's tea break beside his filling battery when the
// cable goes in, his cheer when it reaches 100%, each with two or three soft notes (heard with the notice sound on, as the knocks
// are). On the idle face only while it's bright, never in the first 20 s after starting, not with Settings > Animation on Saver or
// the moment turned off ("cm"). A tap or a button ends it; a notice arriving comes first.
static bool chargeMomentPlay(int kind, int level) {
  if (!moMemory()) return false;
  uiMarksOff();
#if PLAY_ANSWERS
  if (playBuffer && speakerVolume > 0 && (knockSound || demoOn)) {
    speakerWake();
    static const float plug[2] = { 784.0f, 1047.0f }, full[3] = { 1047.0f, 1319.0f, 1568.0f };
    const int n = SAMPLE_RATE * (kind == UI_CHG_FULL ? 9 : 7) / 10;
    int16_t *w = (int16_t *)heap_caps_malloc(n * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (w) {
      if (kind == UI_CHG_FULL) sfxNotes(w, n, (float)SAMPLE_RATE, 3800.0f, full, 3, 0.12f);
      else sfxNotes(w, n, (float)SAMPLE_RATE, 3400.0f, plug, 2, 0.14f);
      xStreamBufferSend(playBuffer, w, n * 2, 0); free(w);
    }
  }
#endif
  moChargeStart(level, kind == UI_CHG_FULL);
  momentSkipped = false;
  bool whole = true, pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH;
  const uint32_t t0 = millis();
  for (;;) {
    const uint32_t t = millis() - t0;
    if (!moChargeDraw(t)) break;
    if (socketStarted) ws.loop();                 // Neddy's connection stays up (its pings are answered)
    if (!demoOn && (uiNoticeIntro || uiNoticeWant || (uiCard.on && uiCard.kind == UI_CARD_NOTICE))) { whole = false; break; }   // a notice came: it goes first
    if (demoOn && !demoStep) { whole = false; break; }
    if (voiceSince(t0)) { whole = false; break; } // Neddy is talking: his words come first
    int tx, ty;
    if (momentPwr(pwrHeld)) { momentSkipped = true; whole = false; break; }
    if (!demoOn && digitalRead(BUTTON) == LOW) { momentSkipped = true; whole = false; break; }   // the small button: left to the talk code (hold to talk works)
    if (t > 400 && (touchRead(&tx, &ty) == 1 || digitalRead(BUTTON) == LOW)) { momentSkipped = true; whole = false; momentLetGo(); break; }
    delay(1);
  }
  uiActivity(millis());
  if (!demoOn) uiAll = true;                      // the usual screen comes back (in the demo, the next moment follows straight on)
  return whole;
}
static void chargeMomentLoop() {
  static unsigned long lastLook = 0;
  if (millis() - lastLook < 500) return;
  lastLook = millis();
  if (!statRead) return;                          // (not read yet: a watch starting on its cable mustn't look plugged in just now)
  const int level = statFull ? 100 : statPct;
  const int kind = uiChargeMomentDue(statUsb, level, millis());
  if (!kind) return;
  if (uiFpsLevel == 0 || !uiChgMoOn) { uiChargeMomentDone(kind, millis()); return; }   // Saver, or turned off: no moment for this one
  if (millis() < 20000 || !uiIdleOn || uiScreenOff || uiDimmed || (mode != M_READY && mode != M_LINK) || held || uiTouchTalk ||
      recState != RS_IDLE || uiRec.state != UI_RECS_OFF || uiCard.on || pendingDo != DO_NONE || uiNoticeIntro || uiNoticeWant || demoStep) return;
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  uiChargeMomentDone(kind, millis());
  LOGF("[battery] %s moment at %d%%\n", kind == UI_CHG_FULL ? "full" : "plugged-in", level);
  chargeMomentPlay(kind, level);
}

// ---- the first-run tour (owner, 2026-12-08; the steps are uiTour in neddy_ui.h, the screens moTourDraw in neddy_moment.h): after the
// first pairing, or "show me how to use my watch". Hello by name, then the small button (hold and say hi: he really answers), then the
// big button (that's the menu), then "We did it!" with his cheer and three notes. While they talk, a card shows or the menu is open,
// the usual screens draw and the tour waits. A tap moves on; the big button on the hello skips it all. Seen once ("tour" saved).
static int tourShown = -1;                         // the step on screen (-2: the usual screens are drawing)
static uint32_t tourStepAt = 0;                   // when it was drawn (a tap in the next 400 ms was meant for the screen before)
static void tourRestarted() { tourShown = -1; }
static void tourNotes(int count) {
#if PLAY_ANSWERS
  if (!playBuffer || speakerVolume <= 0 || !knockSound) return;   // (silent with the notice chime off, like the charging notes)
  speakerWake();
  static const float two[2] = { 784.0f, 1047.0f }, three[3] = { 1047.0f, 1319.0f, 1568.0f };
  const int n = SAMPLE_RATE * (count == 3 ? 9 : 7) / 10;
  int16_t *w = (int16_t *)heap_caps_malloc(n * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!w) return;
  sfxNotes(w, n, (float)SAMPLE_RATE, count == 3 ? 3800.0f : 3400.0f, count == 3 ? three : two, count, count == 3 ? 0.12f : 0.14f);
  xStreamBufferSend(playBuffer, w, n * 2, 0);
  free(w);
#else
  (void)count;
#endif
}
static void tourTouch(bool down, int x, int y) {
  static bool was = false;
  static uint32_t at = 0;
  static int x0 = 0, y0 = 0;
  if (down && !was) { at = millis(); x0 = x; y0 = y; }
  if (!down && was && millis() - at < 700 && abs(x - x0) < 40 && abs(y - y0) < 40 && tourShown >= 0 && millis() - tourStepAt > 400)
    uiTourTap(millis());
  was = down;
}
static void tourFinish(bool done) {
  uiTourEnd();
  if (done) { prefs.putBool("tour", true); prefs.putBool("tourDue", false); }
  tourShown = -1;
#if NEDDY_ROUND
  uiMarkKey = -1;                                  // the marks come back with the usual screen, in their usual colours
#endif
  uiActivity(millis());
  uiAll = true;
}
static void tourLoop() {
  static uint32_t readyAt = 0;
  if (uiTour.step == UI_TOUR_OFF) {
    if (!tourWanted) return;
    if (mode != M_READY || !uiActive || demoStep || held || uiTorch.on || uiAlarm.on || uiCard.on || uiMenuOn() || uiRec.state != UI_RECS_OFF || recState != RS_IDLE ||
        uiNoticeIntro || uiNoticeWant || pendingDo != DO_NONE) { readyAt = 0; return; }
    if (!readyAt) readyAt = millis();
    if (millis() - readyAt < 2500) return;
    if (!idleSeen && millis() - readyAt < 12000) return;   // their name comes with the first idle facts (up to ~8 s after connecting)
    tourWanted = false; readyAt = 0;
    moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
    if (!moMemory()) { prefs.putBool("tour", true); return; }
    LOGLN("[tour] starting");
    uiTourStart(millis(), tourName.c_str());
    tourShown = -1;
    tourNotes(2);
    return;
  }
  if (uiRec.state != UI_RECS_OFF) {               // a recording started (from the menu): the tour has done its job
                                                   // (not an upload of an older recording, which only pauses it)
    LOGLN("[tour] a recording started: tour over");
    tourFinish(true);
    return;
  }
  const bool talking = held || uiMode == UI_LISTEN || uiMode == UI_THINK || uiMode == UI_SPEAK;
  const bool busy = talking || uiMenuOn() || uiCard.on || recState != RS_IDLE || pendingDo != DO_NONE || uiNoticeIntro || demoStep || uiTorch.on || uiAlarm.on || uiGadOn;
  uiTourTick(millis(), uiMode == UI_READY && mode == M_READY, busy, talking);
  if (uiTour.step == UI_TOUR_OFF) { tourFinish(true); return; }   // skipped on the hello screen
  if (uiTour.step == UI_TOUR_BYE) {                // "We did it!": his cheer, the notes, then the clock
    tourNotes(3);
    uiMarksOff();
    moChargeStart(100, true);
    moCh.title = "We did it!"; moCh.sub = "Ask me anything, any time.";
    bool pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH;
    const uint32_t t0 = millis();
    for (;;) {
      const uint32_t t = millis() - t0;
      if (!moChargeDraw(t)) break;
      if (socketStarted) ws.loop();
      if (voiceSince(t0)) break;                  // Neddy is talking: his words come first
      int tx, ty;
      if (momentPwr(pwrHeld)) break;
      if (t > 600 && (touchRead(&tx, &ty) == 1 || digitalRead(BUTTON) == LOW)) { momentLetGo(); break; }
      delay(1);
    }
    LOGLN("[tour] done");
    tourFinish(true);
    return;
  }
  if (!uiTourOwns()) {                             // they're talking (or a card, the menu): the usual screens draw meanwhile
    if (tourShown != -2) { tourShown = -2; uiAll = true; }
    return;
  }
  if (uiTour.step == UI_TOUR_HELLO && tourName.length() && strcmp(uiTour.name, tourName.c_str()) != 0) {   // the name came late
    strncpy(uiTour.name, tourName.c_str(), sizeof uiTour.name - 1); uiTour.name[sizeof uiTour.name - 1] = 0;
    tourShown = -1;
  }
  if (uiAll) { uiAll = false; tourShown = -1; }   // something asked for a full redraw (a turn of the screen, a problem drawn over it)
  if (tourShown != uiTour.step) {
    uiMarksUpdate();                               // the mark for this step first, so it's laid over the new screen
    if (!moTourDraw(uiTour.step, uiTour.name)) { tourFinish(true); return; }   // (no memory for the picture: leave it, never a stale screen)
    tourShown = uiTour.step; tourStepAt = millis(); uiAll = false;
    uiActivity(millis());
  }
#if NEDDY_ROUND
  moTourPulse(millis(), uiAcc());
#endif
}

// The start-up entrance (neddy_moment.h): Neddy flies up on his jetpack with a soft whoosh, lands and waves, about 4.5 s, each time the
// watch is switched on or restarts. Not when it's turned off (by voice or chat, "skip the entrance": the idle fact "in", kept in
// "intro"), when the last start crashed (that screen says why and must stay readable), or when the small button is held (the
// pairing reset). A tap or a press of either button skips it. It runs before Wi-Fi starts, so nothing waits on it but the first look for
// Wi-Fi. Afterwards the screen fades, shows the usual start screen and fades back in.
static bool entrancePlay(bool boot);
static void entranceRun() {
  if (quietStart || !prefs.getBool("intro", true) || lastStop.length() || lastPanic.length() || digitalRead(BUTTON) == LOW) return;
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  entrancePlay(true);
}
// Plays the entrance (also the demo's). At start-up (`boot`) it fades into the usual start screen; in the demo the screen is simply
// drawn again. False when it was skipped.
static bool entrancePlay(bool boot) {
  if (!moMemory()) return false;
  uiMarksOff();                                   // (the round watch's button marks come back with the first screen after it)
#if PLAY_ANSWERS
  if (playBuffer && speakerVolume > 0) {          // muted: silent
    speakerWake();
    const int n = SAMPLE_RATE * 13 / 10;          // 1.3 s: swells as he rises, fades as he settles (42 KB: the play buffer holds 48)
    int16_t *w = (int16_t *)heap_caps_malloc(n * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (w) { sfxWhoosh(w, n, (float)SAMPLE_RATE, 2600.0f); xStreamBufferSend(playBuffer, w, n * 2, 0); free(w); }
  }
#endif
  moEntranceStart();
  momentSkipped = false;
  const uint32_t t0 = millis();
  bool pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH;  // still held from switching on: that press isn't a skip
  for (;;) {
    if (!moEntranceDraw(millis() - t0)) break;
    if (!boot && socketStarted) ws.loop();
    if (!boot && !demoStep) break;                // the demo's entrance: a heads-up arrived (that ends the demo first)
    int tx, ty;
    if (boot) {
      const bool pwr = digitalRead(PIN_PWR_KEY) == HIGH;          // (the power chip isn't watched yet at start-up)
      if (pwr && !pwrHeld) { momentSkipped = true; momentLetGo(); break; }
      if (!pwr) pwrHeld = false;
    } else if (momentPwr(pwrHeld)) { momentSkipped = true; break; }
    if (digitalRead(BUTTON) == LOW || (millis() - t0 > 300 && touchRead(&tx, &ty) == 1)) { momentSkipped = true; momentLetGo(); break; }
    delay(1);
  }
  if (boot) {
    for (int k = 7; k >= 0; k--) { uiOut.brightness(uiFullLevel() * k / 8); delay(20); }
    screenBoot("Starting");
    for (int k = 1; k <= 8; k++) { uiOut.brightness(uiFullLevel() * k / 8); delay(20); }
  } else {
    uiActivity(millis());
    uiAll = true;
  }
  return !momentSkipped;
}

// The goodbye (owner, 2026-12-07; neddy_moment.h): when the watch is turned off (TURN OFF, or by voice), after "Turning off" has
// said how to turn it back on, Neddy waves goodbye, his jets light with a whoosh and he flies up off the screen; his smoke fades to
// black, then the power goes. About 4.5 s. It goes with the start-up entrance: turned off together ("intro", by voice or chat). A tap
// or either button skips straight to off (a finger still down from the TURN OFF hold doesn't count until it has been lifted).
// In the demo (`demo`) it plays whatever the setting, the demo ending stops it, and the usual screen comes back afterwards.
static bool goodbyePlay(bool demo) {
  if (!demo && !prefs.getBool("intro", true)) return false;
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  if (!moMemory()) return false;
  uiMarksOff();
  moGoodbyeStart();                                         // (its first frame clears the whole screen: the words go)
  int tx, ty;
  bool touchUp = touchRead(&tx, &ty) != 1, bootUp = digitalRead(BUTTON) != LOW, pwrHeld = digitalRead(PIN_PWR_KEY) == HIGH, skipped = false;
  const uint32_t t0 = millis();
  for (;;) {
    if (!moGoodbyeDraw(millis() - t0)) break;
#if PLAY_ANSWERS
    if (moWhooshDue) {
      moWhooshDue = 0;
      if (playBuffer && speakerVolume > 0) {
        speakerWake();
        const int n = SAMPLE_RATE * 13 / 10;
        int16_t *w = (int16_t *)heap_caps_malloc(n * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (w) { sfxWhoosh(w, n, (float)SAMPLE_RATE, 2600.0f); xStreamBufferSend(playBuffer, w, n * 2, 0); free(w); }
      }
    }
#else
    moWhooshDue = 0;
#endif
    if (demo && socketStarted) ws.loop();
    if (demo && !demoStep) { skipped = true; break; }                              // (a heads-up arrived: it ended the demo)
    const bool touch = touchRead(&tx, &ty) == 1, boot = digitalRead(BUTTON) == LOW;
    if ((touch && touchUp) || (boot && bootUp) || momentPwr(pwrHeld)) { skipped = true; if (demo) momentLetGo(); break; }   // skipped (Turn off: off now)
    if (!touch) touchUp = true;
    if (!boot) bootUp = true;
    delay(1);
  }
  memset(moCanvas, 0, (size_t)UI_W * UI_H * 2); uiOut.blit(0, 0, UI_W, UI_H, moCanvas);   // black, whatever happened
  delay(300);                                               // (a beat of black: the whoosh's tail)
  if (demo) { uiActivity(millis()); uiAll = true; }
  return !skipped;
}

// ---- the demo (owner, 2026-12-07): Settings, the last page (PLAY DEMO), or "show me a demo" by voice. About 30 s of Neddy's moments
// with their sounds, for showing the watch to someone: the jetpack entrance, a sample heads-up he knocks for and holds up on paper
// (marked as a demo and never sent to Neddy), the low-battery knock at a sample 18%, his tea break as if plugged in, then his goodbye
// (he flies off; the watch stays on), then the usual screen. A tap or either button
// stops it (a tap on the sample's buttons too). A real heads-up waiting meanwhile is put aside and comes back afterwards; one that
// arrives during the demo ends it. It plays even with Settings > Animation on Saver (it was asked for); muted, it's silent.
static void demoStart() {
  if (demoStep || uiRec.state != UI_RECS_OFF || recState != RS_IDLE) return;
  demoStep = 1;
}
static void demoEnd() {
  demoStep = 0; demoOn = false; uiPaperForce = false;
  if (uiNotice.on && strcmp(uiNotice.id, DEMO_ID) == 0) {
    uiNotice.on = false; uiNoticeWant = false;
    if (uiCard.on && uiCard.kind == UI_CARD_NOTICE) uiClearCard();
  }
  if (demoKeep.kept && !uiNotice.on) {            // the real heads-up it put aside comes back (unless a newer one came meanwhile)
    uiNotice = demoKeep.notice;
    memcpy(uiNoticeIntroId, demoKeep.introId, sizeof(uiNoticeIntroId));
    uiNoticeKnocks = demoKeep.knocks; uiNoticeNudged = demoKeep.nudged; uiNoticeSince = demoKeep.since;
    uiNoticeWant = false;                         // back to the clock first: it comes back on the next wake (not where the sample was,
  }                                               // under a finger that just stopped the demo)
  demoKeep.kept = false;
  uiActivity(millis());
  uiAll = true;
}
static void demoLoop() {
  if (!demoStep) return;
  if (uiRec.state != UI_RECS_OFF || recState != RS_IDLE) { demoEnd(); return; }   // a recording started: the demo is over
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  if (!moMemory()) { demoEnd(); return; }
  switch (demoStep) {
    case 1:                                       // the entrance, with its whoosh
      demoOn = true;
      if (uiCard.on) uiClearCard();               // (the Settings page it was started from)
      uiNoticeWant = false;                       // a heads-up already waiting is put aside in step 2: no flash of it before then
      {
        const bool whole = entrancePlay(false);
        if (!demoStep) return;                    // a heads-up arrived and ended it
        if (!whole) { demoEnd(); return; }
      }
      demoStep = 2;
      return;
    case 2:                                       // a sample heads-up: three knocks, then held up on paper
      if (uiNotice.on) {
        demoKeep.kept = true; demoKeep.notice = uiNotice;
        memcpy(demoKeep.introId, uiNoticeIntroId, sizeof(uiNoticeIntroId));
        demoKeep.knocks = uiNoticeKnocks; demoKeep.nudged = uiNoticeNudged; demoKeep.since = uiNoticeSince;
        uiNotice.on = false;
      }
      uiNoticeIntroId[0] = 0;
      uiPaperForce = true;
      noticeIntroSound = true;
      momentSkipped = false;
      uiShowNotice(millis(), DEMO_ID, "A demo heads-up", "When something needs you, I knock and hold it up like this.", false, "Neddy", false, 0);   // (Got it: a sample has no Later)
      uiNoticeNudged = true;                      // (no 30 s knock for the sample)
      demoStep = 3; demoAt = millis();
      if (!uiCard.on && !uiNoticeIntro) {         // it can't show now (no Wi-Fi: the watch isn't ready for cards): straight to the battery
        uiNotice.on = false; uiNoticeWant = false;
        demoStep = 4;
      }
      return;
    case 3:                                       // its card, for a few seconds to read
      if (uiNoticeIntro) return;                  // his knocks still to play (noticeIntroLoop)
      if (millis() - demoAt > 20000) { demoEnd(); return; }   // (held up somewhere: not left half done)
      if (momentSkipped || uiMenuOn() || held || !uiNotice.on || strcmp(uiNotice.id, DEMO_ID) != 0) { demoEnd(); return; }   // stopped, answered, or a real heads-up came
      if (digitalRead(BUTTON) == LOW) { momentLetGo(); demoEnd(); return; }
      if (millis() - demoAt < 9000) return;
      uiNotice.on = false; uiNoticeWant = false;
      if (uiCard.on && uiCard.kind == UI_CARD_NOTICE) uiClearCard();
      demoStep = 4;
      return;
    case 4:                                       // the low-battery knock at a sample 18%, then his tea break as if plugged in (the
      if (uiMenuOn() || held || uiNotice.on) { demoEnd(); return; }   // same 18%), then goodbye: he waves and flies off (the watch
      if (!batteryMomentPlay(18) || !demoStep) { demoEnd(); return; } // stays on). One after another, with no flash of the clock between.
      if (!chargeMomentPlay(UI_CHG_PLUGGED, 18) || !demoStep) { demoEnd(); return; }
      goodbyePlay(true);
      demoEnd();
      return;
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
#if DEBUG_SERIAL
  { unsigned long t0 = millis(); while (!Serial && millis() - t0 < 10000) delay(20); }   // messages on: wait up to 10 s for the Serial Monitor, so nothing from the start is lost
#endif
  LOGLN("\nNeddy device " FIRMWARE_VERSION);
  LOGLN("[build] 2026-11-13 all-day sleep: Wi-Fi off and light sleep once the screen has been dark a minute");
  uiSaver = batterySaver;
  bootCount++;
  resetWhy = String("start ") + bootCount + ": " + resetName((int)esp_reset_reason());
  LOGLN(resetWhy);
  readLastStop((int)esp_reset_reason());
  if (lastStop.length()) LOGLN(String("[start] the last start ended: ") + lastStop);
  wokeFromRest = esp_reset_reason() == ESP_RST_DEEPSLEEP;
  if (wokeFromRest) {                            // a button press woke it from deep rest: the held pins go back to normal, and it starts quietly
    gpio_deep_sleep_hold_dis();
    gpio_hold_dis((gpio_num_t)PIN_SPEAKER_AMP);
    pinMode(PIN_SPEAKER_AMP, OUTPUT);
    digitalWrite(PIN_SPEAKER_AMP, LOW);
    gpio_hold_dis((gpio_num_t)PIN_TP_RESET);
    rtc_gpio_deinit((gpio_num_t)BUTTON);
    rtc_gpio_deinit((gpio_num_t)PIN_PWR_KEY);
    quietStart = true;
    time_t t = time(nullptr);
    restLastSecs = restAt && t > (time_t)restAt ? (uint32_t)(t - restAt) : 0;
    restSecs += restLastSecs;
    restAt = 0;
    const esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    wokeForAlarm = cause == ESP_SLEEP_WAKEUP_TIMER;
    restLastWhy = wokeForAlarm ? 't' : cause == ESP_SLEEP_WAKEUP_EXT0 ? 's' : cause == ESP_SLEEP_WAKEUP_EXT1 ? 'b' : '?';
    LOGF("[rest] woken by %s (deep rest %u times, %u minutes in all)\n",
         wokeForAlarm ? "its timer, for an alarm" : cause == ESP_SLEEP_WAKEUP_EXT0 ? "the small button" : cause == ESP_SLEEP_WAKEUP_EXT1 ? "the big button" : "something else", (unsigned)restCount, (unsigned)(restSecs / 60));
  }
  step("screen");
  pinMode(BUTTON, INPUT_PULLUP);
  restButtonHeld = wokeFromRest && digitalRead(BUTTON) == LOW;
  pinMode(PIN_PWR_KEY, INPUT);   // PWR button: high while pressed
#ifdef PIN_TP_INT
  pinMode(PIN_TP_INT, INPUT_PULLUP);   // the touch chip's interrupt line (low on a touch): wakes a napping watch
#endif

  if (!uiBuffersInit([](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); },
                     [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT); }))
    LOGLN("[screen] no memory for the drawing buffers");
  if (!gfx->begin()) LOGLN("[screen] gfx->begin() failed");
#if NEDDY_ROUND
  // Everything goes through the last step that turns the picture and lays the button marks on top (neddy_frame.h). The marks'
  // masks live in the big PSRAM so the small fast memory stays free for secure connections; without it there are simply no marks.
  frHwBlit = outBlit;
  frHwFill = outFill;
  if (!frInit([](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); })) LOGLN("[screen] no memory for the button marks");
  uiOut.blit = frBlit;
  uiOut.fill = frFill;
#else
  uiOut.blit = outBlit;
  uiOut.fill = outFill;
#endif
  uiMicros = []() -> uint32_t { return (uint32_t)micros(); };
  // The idle face dims the screen with the display chip's own brightness command (0x51).
  uiOut.brightness = [](int level) {
#if NEDDY_PANEL_SLEEP
    static bool panelOff = false;
    if (level <= 0 && !panelOff) {                      // dark for good: the display chip goes to sleep too, and the touch chip scans slowly
      bus->beginWrite(); bus->writeC8D8(0x51, 0); bus->endWrite();
      gfx->displayOff();
      panelOff = true;
      touchDark(true);
      return;
    }
    if (level > 0 && panelOff) { gfx->displayOn(); panelOff = false; uiAll = true; touchDark(false); }
#endif
    bus->beginWrite();
    bus->writeC8D8(0x51, (uint8_t)level);
    bus->endWrite();
  };
  // A setting changed on the watch itself (the menu): tell the server so it keeps it and says it back after a restart.
  uiOut.setting = [](int which, int value) {
    settingLocalAt = millis();
    if (which == UI_SET_VOLUME) { volLocalAt = millis(); applyVolume(value); playBeep(); }   // the audio chip first, then a short note at the new volume
    if (which == UI_SET_SAVER) applySaver(value != 0);
    if (which == UI_SET_PHONE) {                                  // (the lines below tell the server)
      phoneOnlyWant = -1;                                         // a tap beats a voice change still waiting to be applied
      phoneOnlyApply(value != 0);
      if (!phoneOnlyUnconfirmed) { phoneOnlyUnconfirmed = true; prefs.putBool("ponlyq", true); }
      phoneOnlySentAt = millis() | 1;
    }
    const char *key = settingKey(which);
    if (!key) return;
    if (wsUp) {
      String m = String("{\"type\":\"device.setting\",\"key\":\"") + key + "\",\"value\":" + value + "}";
      netText(m.c_str());
    } else if (which >= 1 && which <= 12) pendSetting[which] = value;   // not connected (asleep with Wi-Fi off): kept and sent once Neddy is back
  };
  // A notice answered on the watch (tap, Later, Not useful): Neddy is told, or told when it's back.
  uiOut.notice = [](const char *id, int action) {
    if (strcmp(id, DEMO_ID) == 0) return;          // the demo's sample: nothing to tell Neddy
    strncpy(noticeDone[noticeDoneAt], id, sizeof(noticeDone[0]) - 1);
    noticeDone[noticeDoneAt][sizeof(noticeDone[0]) - 1] = 0;
    noticeDoneAt = (noticeDoneAt + 1) % 4;
    const char *what = action == UI_NOTICE_LATER ? "later" : action == UI_NOTICE_NOT_USEFUL ? "not_useful" : "dismiss";
    String m = String("{\"type\":\"device.notice\",\"id\":\"") + id + "\",\"action\":\"" + what + "\"}";
    if (wsUp) netText(m.c_str()); else noticePending = m;
  };
  uiOut.action = [](int what) {
    if (what == UI_ACT_RESTART) { screenBoot("Restarting"); delay(400); ESP.restart(); }
    else if (what == UI_ACT_POWEROFF) powerOffNow();
    else if (what == UI_ACT_ADDWIFI) wifiAddStart();
    else if (what == UI_ACT_DEMO) demoStart();                  // (the loop plays it)
  };
  strncpy(uiInfo.fw, FIRMWARE_VERSION, sizeof(uiInfo.fw) - 1);
  uiInfo.board = BOARD_LABEL;
  uiOut.record = recAction;
  // Neddy's scenes: the decoder's memory (40 KB) lives in the big PSRAM, like the button marks, so the chip's own memory stays free
  // for secure connections. Without PSRAM the allocation fails and the screens keep their drawn pictures.
  scAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  uiOut.scene = scFrame;
  // Neddy's moments (the entrance, the knock, the notice's sheet) use the same big memory.
  moAlloc = [](size_t n) -> void * { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); };
  uiOut.peek = moPeekDraw;
  uiPaperColour = MO_PAPER_565;
  uiMotion = NEDDY_MOTION != 0;
  uiShowDiag = NEDDY_DIAG != 0 || NEDDY_IDLE_DEBUG != 0 || NEDDY_RAISE_DEBUG != 0 || (NEDDY_ROUND && NEDDY_ROTATE_DEBUG != 0);
  screenBoot("Starting");

  step("settings");
  prefs.begin("neddy", false);
  deepRestOn = prefs.getBool("drest", true);
  alLoad(alarmList, prefs.getString("alarms", "").c_str());
  // Hold BOOT while plugging in to forget the pairing and start over. (Not on a wake from deep rest: that press only woke it.)
  if (!wokeFromRest && digitalRead(BUTTON) == LOW) {
    delay(1500);
    if (digitalRead(BUTTON) == LOW) {
      prefs.remove("token");
      prefs.remove("name");
      screenBoot("Pairing cleared");
      LOGLN("[pair] cleared");
      delay(1200);
      screenBoot("Keep holding: Wi-Fi too");
      unsigned long h = millis();
      while (digitalRead(BUTTON) == LOW && millis() - h < 3500) delay(50);
      if (digitalRead(BUTTON) == LOW) {          // still held: forget the Wi-Fi as well, and the QR code setup starts
        wifiForget();
        screenBoot("Wi-Fi cleared");
        LOGLN("[wifi] cleared");
        delay(1500);
      }
    }
  }
  wifiLoadSaved();
  {                                            // the phone link's key (from Neddy, on Wi-Fi) and whether a phone uses it
    String k = prefs.getString("lk", "");
    if (k.length() == 64) lsSetKey(phoneSec, k.c_str());
    linkPhones = prefs.getInt("lkp", 0);
    phoneEverLinked = prefs.getBool("lkok", false);
    phoneKnown = phoneSec.haveKey && (linkPhones > 0 || phoneEverLinked);
    if (prefs.isKey("phone")) prefs.remove("phone");
    if (prefs.getBool("qstart", false)) { prefs.remove("qstart"); quietStart = true; }   // the old Bluetooth pairing's phone (before 2026-12-08): its bond is cleared when Bluetooth starts
  }
  wifiAddAsked = prefs.getBool("addwifi", false);
  phoneOnly = prefs.getBool("ponly", false);
  phoneOnlyUnconfirmed = prefs.getBool("ponlyq", false);
  uiPhoneOnly = phoneOnly;
  if (wifiAddAsked) prefs.remove("addwifi");   // once: a crash in the setup doesn't bring it back for ever
  {                                            // the time from before a restart (the chip's clock runs on through it, not through a flat battery)
    time_t now = time(nullptr);
    if (now > 1700000000 && prefs.isKey("tzoff")) {
      uiIdle.have = true; uiIdle.baseUtc = (uint32_t)now; uiIdle.baseMs = millis(); uiIdle.off = prefs.getInt("tzoff", 0);
    }
  }
  speakerVolume = prefs.getInt("vol", SPEAKER_VOLUME);   // (before the audio chip starts: it sets this volume)
  uiBatMoOn = prefs.getBool("lowbat", true);
  uiChgMoOn = prefs.getBool("chgmo", true);
  knockSound = prefs.getBool("knock", true);
  tourWanted = prefs.getBool("tourDue", false) && !prefs.getBool("tour", false);   // paired, then restarted before the tour
  uiVolume = speakerVolume;
  deviceToken = prefs.getString("token", "");
  String savedName = prefs.getString("name", "");
  if (savedName.length()) deviceName = savedName;
  serverUrl = String("https://") + NEDDY_SERVER;

  if (!audioInit()) {
    screenProblem("Audio didn't start", "The microphone or speaker chip didn't answer. Unplug and replug the board. If it keeps happening, tell Mark and send the text from the Serial Monitor.");
    for (;;) delay(1000);
  }
  clockFromChip("start");                       // (the 2.06: its clock chip kept the time through deep rest or a flat battery)
  step("play task");
  xTaskCreatePinnedToCore(playTask, "play", 6144, NULL, 3, NULL, 1);
  step("touch");
  touchInit();
  step("entrance");
  entranceRun();
  step("recorder");
  recInit();
  gadSetup();
  step("main loop");
}

// What Settings > Info shows: the Wi-Fi's name and free memory, looked at every few seconds (cheap; no radio work).
static void infoLoop() {
  static unsigned long last = 0;
  if (millis() - last < 3000) return;
  last = millis();
  if (WiFi.status() == WL_CONNECTED) { String n = WiFi.SSID(); strncpy(uiInfo.wifi, n.c_str(), sizeof(uiInfo.wifi) - 1); uiInfo.wifi[sizeof(uiInfo.wifi) - 1] = 0; }
  else uiInfo.wifi[0] = 0;
  uiInfo.rssi = WiFi.status() == WL_CONNECTED ? (int)WiFi.RSSI() : 0;
  uiInfo.heapKb = (int)(ESP.getFreeHeap() / 1024);
  uiInfo.fastKb = (int)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024);   // the fast memory Bluetooth needs (it ran out once)
  uiInfo.wifiSaved = wifiFromSettings ? 0 : wifiList.n;
  uiInfo.phoneOk = phoneKnown && !phoneRefused && !phoneNoNet && !(bleMemoryReleased && !phoneRunning);   // good news in the accent colour; problems and "Not set up" in grey
  uiInfo.phoneKnown = phoneKnown;
  uiPhoneLinked = phoneKnown;
  uiInfo.phone = onPhone ? "Talking through it" : !phoneKnown ? "Not set up" : (bleMemoryReleased && !phoneRunning) ? "Restart to use" :
                 phoneRefused ? "Pair watch again" : wsUp ? "Linked, on Wi-Fi" : phoneNoNet ? "Can't reach Neddy" :
                 phoneSec.ready ? "Linked" : phoneRunning ? "Waiting for phone" : "Linked";
  uiInfo.psramKb = (int)(ESP.getFreePsram() / 1024);
}

static void micPowerLoop() {
  if (!batterySaver) { if (micAsleep) micWake(); return; }
  if (micAsleep || held || recState != RS_IDLE) { micUsedAt = millis(); return; }
  if (millis() - micUsedAt >= MIC_SLEEP_AFTER_MS) micSleep();
}

// ---- all-day sleep (see napEnabled above)
// No Wi-Fi in range, and not in the middle of a look: the radio is off anyway, so with the screen dark the watch naps like the all-day sleep.
static bool awayResting() { return wifiAway && wj == WJ_IDLE && batterySaver && !phoneRunning; }   // (not while Bluetooth waits for the phone)
static void napHwDown() {
  if (napHw) return;
  i2s.end();                    // an I2S port that is switched on keeps the processor from sleeping
  codecSleep();                 // and the speaker chip goes into its standby (no sound can play without the port)
  setCpuFrequencyMhz(80);
  napHw = true;
}
static void napHwUp() {
  if (!napHw) return;
  setCpuFrequencyMhz(batterySaver ? 160 : 240);
  codecWake();
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, I2S_STD_SLOT_BOTH)) LOGLN("[nap] I2S did not restart");
  i2s.setTimeout(100);
  napHw = false;
}
static void napWake(const char *why) {
  if (!napWifiOff) return;
  napWifiOff = false;
  if (napSinceUs) {           // how much of the time since Wi-Fi went off the processor really slept (sent to Neddy with the next report)
    unsigned long long span = (unsigned long long)esp_timer_get_time() - napSinceUs;
    lastNapPct = span ? (int)(napAsleepUs * 100ULL / span) : 0;
    lastNapRefused = napRefused;
  }
  napSinceUs = 0; napAsleepUs = 0; napRefused = 0;
  socketStarted = false;      // the connection starts again from the beginning once Wi-Fi is back
  wsFailures = 0;
  napDarkSince = 0;
  napWakes++;
  uiActivity(millis());       // the screen comes on while it joins
  LOGF("[nap] Wi-Fi back (%s)\n", why);
}
static void napSleepWifi() {
  napWifiOff = true;          // first: the disconnect below must not change what the screen shows
  if (socketStarted) ws.disconnect();
  wsUp = false;
  socketStarted = false;
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  napSleeps++;
  LOGLN("[nap] screen dark for a minute: Wi-Fi off, sleeping");
}
// Looked at every turn: should Wi-Fi go off, or come back?
static void napCheck() {
  unsigned long now = millis();
  if (napHw && !((napWifiOff || awayResting()) && uiScreenOff)) napHwUp();   // the screen came on or Wi-Fi is coming back: the audio port and the full speed return
  bool plugged = statUsb || statCharging;
  if (napWifiOff) {
    if (digitalRead(BUTTON) == LOW) napWake("BOOT pressed");
    else if (uiTouchTalk) napWake("touch and hold");
    else if (recState == RS_SEND) napWake("a recording to send");
    else if (!batterySaver || !napEnabled) napWake("setting changed");
    else if (plugged) napWake("USB power");
    else if (settingsPending()) napWake("a setting to tell Neddy");
    return;
  }
  if (uiScreenOff) { if (!napDarkSince) napDarkSince = now; } else napDarkSince = 0;
  bool idle = !held && recState == RS_IDLE && uiRec.state == UI_RECS_OFF && mode == M_READY && wsUp && !plugged && batterySaver && napEnabled && !uiTouchTalk && problemUntil == 0 && pendingDo == DO_NONE;
  if (napDarkSince && idle && !onPhone && now - napDarkSince >= NAP_WIFI_OFF_AFTER_MS) napSleepWifi();   // (on the phone: Wi-Fi is already off)
}
// With Wi-Fi off and the screen dark the processor sleeps between 100 ms naps (a BOOT press wakes it at once). Returns true if it slept.
static bool napSleep() {
  if (!(napWifiOff || awayResting()) || !uiScreenOff || held || recState != RS_IDLE || uiRec.state != UI_RECS_OFF || statUsb || statCharging) return false;
  if (digitalRead(BUTTON) == LOW) return false;
  if (uiDarkWaiting(millis())) return false;                // a first tap on the dark screen: stay awake for the second
  napHwDown();
  // Raise-to-wake reads the motion chip between naps, so it needs the short ones. Otherwise every wake-up costs more than the look it
  // makes: the small button, the big button's pin and a touch wake it at once, and the power chip keeps its note of a press until read.
  esp_sleep_enable_timer_wakeup(uiIdle.raise && uiWantsRaise() ? NAP_TICK_US : NAP_TICK_LONG_US);
  gpio_wakeup_enable((gpio_num_t)BUTTON, GPIO_INTR_LOW_LEVEL);
  const bool pwrWake = digitalRead(PIN_PWR_KEY) == LOW;     // (a button still held would wake it over and over)
  if (pwrWake) gpio_wakeup_enable((gpio_num_t)PIN_PWR_KEY, GPIO_INTR_HIGH_LEVEL);
#ifdef PIN_TP_INT
  // A touch wakes it at once too (a quick tap can be shorter than one nap). Only while no finger is down and the line is quiet:
  // a finger left on the glass (or a line held low) would wake it over and over, so then the 100 ms ticks carry on instead.
  const bool tpWake = !uiDark.down && digitalRead(PIN_TP_INT) == HIGH;
  if (tpWake) gpio_wakeup_enable((gpio_num_t)PIN_TP_INT, GPIO_INTR_LOW_LEVEL);
#endif
  esp_sleep_enable_gpio_wakeup();
  unsigned long long t0 = (unsigned long long)esp_timer_get_time();
  if (!napSinceUs) napSinceUs = t0;
  CLEAR_PERI_REG_MASK(USB_SERIAL_JTAG_CONF0_REG, USB_SERIAL_JTAG_USB_PAD_ENABLE);   // (no USB cable here: checked above) or it would not sleep
  esp_err_t e = esp_light_sleep_start();
  SET_PERI_REG_MASK(USB_SERIAL_JTAG_CONF0_REG, USB_SERIAL_JTAG_USB_PAD_ENABLE);
  if (e == ESP_OK) napAsleepUs += (unsigned long long)esp_timer_get_time() - t0; else napRefused++;
#ifdef PIN_TP_INT
  if (tpWake) gpio_wakeup_disable((gpio_num_t)PIN_TP_INT);
#endif
  if (pwrWake) gpio_wakeup_disable((gpio_num_t)PIN_PWR_KEY);
  return true;
}

// ---- alarms (owner, 2026-12-09; neddy_alarm.h, the ringing screen in neddy_ui.h). The watch rings its own alarms from its own clock:
// with Wi-Fi off, in a nap, after a restart, and from deep rest (its timer wakes the watch half a minute before). The sound is a
// rising phrase of soft notes that gets louder for half a minute, at least at 70% volume even on a muted watch (it's an alarm), and the
// amplifier stays awake while it rings. A quick tap or the big button snoozes it for 9 minutes; a hold stops it; 5 minutes of
// ringing stop it by themselves. It waits while the person is talking with Neddy (up to two minutes), and can't ring in the middle of
// a recording (the recorder has the watch to itself): it rings when the recording stops, if that's within the hour.
static uint32_t alarmFrom = 0;            // alarms are looked for after this moment (UTC seconds): the start, then the last one rung
static uint32_t alarmNextAt = 0;          // the next one (0 = none)
static int alarmNextIdx = -1;
static uint32_t alarmSnoozeAt = 0;        // a snoozed one rings again then
static AlItem alarmSnoozed = {};
static AlItem alarmNow = {};              // the one ringing (for its snooze)
static uint32_t alarmDueSince = 0;        // waiting for a conversation to end (millis)
static uint32_t alarmSoundAt = 0;
static int alarmPhrase = 0;
static bool alarmLoud = false;            // the speaker chip's volume is raised for it
static uint32_t alarmChipCheckAt = 0;
static void alarmRecalc() {
  if (!uiIdle.have) { alarmNextAt = 0; alarmNextIdx = -1; return; }
  if (!alarmFrom) alarmFrom = (uint32_t)uiUtcNow(millis());
  alarmNextIdx = alNext(alarmList, alarmFrom, uiIdle.off, &alarmNextAt);
}
static void alarmSave() {
  char buf[AL_MAX * 64];
  alSave(alarmList, buf, sizeof(buf));
  prefs.putString("alarms", buf);
}
static void alarmsFromServer(const String &text) {
  AlList l = {};
  int n = jsonInt(text, "n", 0);
  for (int k = 0; k < n && k < AL_MAX; k++) {
    char key[6];
    AlItem a = {};
    snprintf(key, sizeof(key), "i%d", k); snprintf(a.id, sizeof(a.id), "%s", jsonString(text, key).c_str());
    snprintf(key, sizeof(key), "h%d", k); int h = jsonInt(text, key, -1);
    snprintf(key, sizeof(key), "m%d", k); int m = jsonInt(text, key, -1);
    snprintf(key, sizeof(key), "d%d", k); int d = jsonInt(text, key, 0);
    snprintf(key, sizeof(key), "a%d", k); a.at = (uint32_t)jsonInt(text, key, 0);
    snprintf(key, sizeof(key), "l%d", k); alCleanLabel(a.label, sizeof(a.label), plain(jsonString(text, key)).c_str());
    if (h < 0 || h > 23 || m < 0 || m > 59 || d < 0 || d > 127 || (!d && !a.at)) continue;
    a.h = (uint8_t)h; a.m = (uint8_t)m; a.days = (uint8_t)d;
    l.a[l.n++] = a;
  }
  if (alarmSnoozeAt) {                           // a snoozed one that was cancelled or paused meanwhile doesn't come back
    bool still = false;
    for (int i = 0; i < l.n; i++) if (strcmp(l.a[i].id, alarmSnoozed.id) == 0) still = true;
    if (!still) alarmSnoozeAt = 0;
  }
  alarmList = l;
  alarmSave();
  alarmRecalc();
  String ok = "{\"type\":\"alarms.ok\",\"ids\":\"";       // tell Neddy which it keeps now ("on your watch" in the app)
  for (int i = 0; i < alarmList.n; i++) { if (i) ok += ","; ok += alarmList.a[i].id; }
  ok += "\"}";
  if (wsUp) netText(ok.c_str());
  LOGF("[alarm] %d alarm%s from Neddy\n", alarmList.n, alarmList.n == 1 ? "" : "s");
}
static void alarmVolume(bool loud) {
  if (loud == alarmLoud || !codecHandle) return;
  alarmLoud = loud;
  es8311_voice_volume_reg_set(codecHandle, (uint8_t)audioVolumeReg(loud ? (speakerVolume > 70 ? speakerVolume : 70) : speakerVolume));
}
static void alarmStart(const AlItem &a) {
  alarmNow = a;
  napHwUp();                                    // (the audio port and the speaker chip, if the watch was napping)
  uiAlarmRing(millis(), a.h, a.m, a.label);
  alarmSoundAt = 0; alarmPhrase = 0;
  flushPlayback = true;
  alarmVolume(true);
  LOGF("[alarm] ringing %02d:%02d %s\n", a.h, a.m, a.label);
}
// One phrase of the alarm every 2.4 s: four soft notes going up, louder each time for the first half minute.
static void alarmSound(uint32_t ms) {
#if PLAY_ANSWERS
  if (!playBuffer || (alarmSoundAt && ms - alarmSoundAt < 2400)) return;
  alarmSoundAt = ms;
  paOnUntil = ms + 6000UL;
  if (!paState) { digitalWrite(PIN_SPEAKER_AMP, HIGH); paState = true; }
  static const float notes[4] = { 1047.0f, 1319.0f, 1568.0f, 2093.0f };
  const int n = SAMPLE_RATE * 11 / 10;
  int16_t *w = (int16_t *)heap_caps_malloc(n * 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!w) return;
  const float peak = 2600.0f + 600.0f * (alarmPhrase < 12 ? alarmPhrase : 12);
  sfxNotes(w, n, (float)SAMPLE_RATE, peak, notes, 4, 0.16f);
  xStreamBufferSend(playBuffer, w, n * 2, 0);
  free(w);
  alarmPhrase++;
#else
  (void)ms;
#endif
}
// The 2.06's clock chip (a PCF85063 at 0x51 with its own crystal, kept running in deep rest): set from Neddy's time, read at the start
// and now and then, so the time and the alarms stay right however long the watch slept. The round 1.75C has none (its chip's own clock
// keeps the time asleep, less exactly; clockSkewWorst shows by how much).
#if NEDDY_BOARD != 175
static uint8_t toBcd(int v) { return (uint8_t)(((v / 10) << 4) | (v % 10)); }
static int fromBcd(uint8_t v) { return (v >> 4) * 10 + (v & 15); }
static int64_t civilDays(int y, int m, int d) {                    // days since 1970-01-01 (Howard Hinnant's days_from_civil)
  y -= m <= 2;
  const int64_t era = (y >= 0 ? y : y - 399) / 400;
  const int64_t yoe = y - era * 400, doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1, doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}
static void clockChipSet(uint32_t utc) {
  static uint32_t lastSet = 0;
  if (lastSet && utc - lastSet < 3600 && utc >= lastSet) return;   // once an hour is plenty
  lastSet = utc;
  time_t tt = (time_t)utc;
  struct tm t;
  gmtime_r(&tt, &t);
  Wire.beginTransmission(0x51);
  Wire.write(0x04);
  Wire.write(toBcd(t.tm_sec)); Wire.write(toBcd(t.tm_min)); Wire.write(toBcd(t.tm_hour)); Wire.write(toBcd(t.tm_mday));
  Wire.write((uint8_t)t.tm_wday); Wire.write(toBcd(t.tm_mon + 1)); Wire.write(toBcd(t.tm_year % 100));
  if (Wire.endTransmission() != 0) lastSet = 0;
}
static uint32_t clockChipRead() {
  Wire.beginTransmission(0x51);
  Wire.write(0x04);
  if (Wire.endTransmission(false) != 0) return 0;
  if (Wire.requestFrom(0x51, 7) != 7) return 0;
  uint8_t b[7];
  for (int i = 0; i < 7; i++) b[i] = Wire.read();
  if (b[0] & 0x80) return 0;                                       // its oscillator stopped once: the time isn't to be trusted
  const int sec = fromBcd(b[0] & 0x7F), mi = fromBcd(b[1] & 0x7F), h = fromBcd(b[2] & 0x3F), d = fromBcd(b[3] & 0x3F), mo = fromBcd(b[5] & 0x1F), y = 2000 + fromBcd(b[6]);
  if (sec > 59 || mi > 59 || h > 23 || d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2025) return 0;
  return (uint32_t)(civilDays(y, mo, d) * 86400 + h * 3600 + mi * 60 + sec);
}
// Takes the chip's time when it differs from the watch's own by a second or more.
static void clockFromChip(const char *why) {
  const uint32_t c = clockChipRead();
  if (!c) return;
  const int64_t mine = uiIdle.have ? uiUtcNow(millis()) : 0;
  if (uiIdle.have && llabs(mine - (int64_t)c) < 1) return;
  if (uiIdle.have && llabs(mine - (int64_t)c) > abs(clockSkewWorst)) clockSkewWorst = (int)(mine - (int64_t)c);
  struct timeval tv = { (time_t)c, 0 };
  settimeofday(&tv, nullptr);
  if (!uiIdle.have && prefs.isKey("tzoff")) { uiIdle.have = true; uiIdle.off = prefs.getInt("tzoff", 0); }
  if (!uiIdle.have) return;
  uiIdle.baseUtc = c; uiIdle.baseMs = millis();
  LOGF("[clock] the clock chip's time taken (%s)\n", why);
}
#else
static void clockChipSet(uint32_t) {}
static void clockFromChip(const char *) {}
#endif
// Every turn (also while napping): rings what's due, plays the sound while it rings, and handles how it ended.
static void alarmLoop() {
  const uint32_t ms = millis();
  if (uiAlarm.on) { alarmSound(ms); return; }
  const int ended = uiAlarmTake();
  if (ended != UI_ALARM_NONE) {
    alarmVolume(false);
    flushPlayback = true;
    if (ended == UI_ALARM_SNOOZED && uiIdle.have) { alarmSnoozed = alarmNow; alarmSnoozeAt = (uint32_t)uiUtcNow(millis()) + AL_SNOOZE_S; }
    LOGF("[alarm] %s\n", ended == UI_ALARM_SNOOZED ? "snoozed" : ended == UI_ALARM_STOPPED ? "stopped" : "stopped by itself after 5 minutes");
  }
  if (ms - alarmChipCheckAt > 600000UL || !alarmChipCheckAt) { alarmChipCheckAt = ms | 1; clockFromChip("a look every 10 minutes"); }
  if (!uiIdle.have) return;
  if (!alarmNextAt && alarmList.n) alarmRecalc();
  const uint32_t now = (uint32_t)uiUtcNow(ms);
  const bool snoozeDue = alarmSnoozeAt && now >= alarmSnoozeAt;
  const bool due = alarmNextAt && now >= alarmNextAt && alarmNextIdx >= 0 && alarmNextIdx < alarmList.n;
  if (!snoozeDue && !due) { alarmDueSince = 0; return; }
  const bool busy = held || uiTouchTalk || mode == M_LISTEN || mode == M_THINK || mode == M_SPEAK;
  if (busy && (!alarmDueSince || ms - alarmDueSince < 120000UL)) { if (!alarmDueSince) alarmDueSince = ms | 1; return; }   // after the conversation
  alarmDueSince = 0;
  if (snoozeDue) { alarmSnoozeAt = 0; alarmStart(alarmSnoozed); return; }
  const AlItem a = alarmList.a[alarmNextIdx];
  const bool fresh = now - alarmNextAt < 3600;                     // (a watch that was off at the time doesn't ring it an hour late)
  alarmFrom = alarmNextAt;
  if (!a.days) { alRemove(alarmList, alarmNextIdx); alarmSave(); }
  alarmRecalc();
  if (fresh) alarmStart(a);
  else LOGF("[alarm] %02d:%02d was missed (the watch couldn't ring it then)\n", a.h, a.m);
}
// Seconds until the next ring (alarm or snooze), or -1 for none: deep rest sets its timer from this.
static int64_t alarmSecondsLeft() {
  if (!uiIdle.have) return -1;
  const int64_t now = uiUtcNow(millis());
  int64_t best = -1;
  if (alarmNextAt) best = (int64_t)alarmNextAt - now;
  if (alarmSnoozeAt && (best < 0 || (int64_t)alarmSnoozeAt - now < best)) best = (int64_t)alarmSnoozeAt - now;
  return best;
}

// ---- deep rest (see deepRestOn above)
static void imuPowerDown() {                     // the motion chip's power-down (CTRL7 all off, CTRL1 bit 0: its own clock off), found even if never started
  static const uint8_t addrs[2] = { 0x6B, 0x6A };
  for (int i = 0; i < 2; i++) {
    uint8_t id = 0;
    if (!imuReadAt(addrs[i], 0x00, &id, 1) || id != 0x05) continue;
    for (uint8_t r : { (uint8_t)0x08, (uint8_t)0x02 }) {
      Wire.beginTransmission(addrs[i]);
      Wire.write(r);
      Wire.write(r == 0x08 ? 0x00 : 0x41);
      Wire.endTransmission();
    }
  }
  imuOn = false;
}
static void deepRestNow() {
  LOGLN("[rest] dark for 20 minutes: deep rest until a button press");
  restCount++;
  time_t t = time(nullptr);
  restAt = t > 1700000000 ? (uint32_t)t : 0;
  if (socketStarted) ws.disconnect();
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  touchHibernate();
  imuPowerDown();
  micSleep();
  napHwDown();                                   // the I2S port stopped and the speaker chip in its standby
  digitalWrite(PIN_SPEAKER_AMP, LOW);            // the amplifier off, and held off: a pin left floating in deep sleep could switch it on
  gpio_hold_en((gpio_num_t)PIN_SPEAKER_AMP);
  digitalWrite(TP_RESET_PIN, HIGH);              // the touch chip's reset held released, so it stays in its sleep
  gpio_hold_en((gpio_num_t)TP_RESET_PIN);
  gpio_deep_sleep_hold_en();
  // The naps leave their own wake-ups set (a 100-500 ms timer, the light-sleep pin wake-ups). Left on, the timer ended every deep
  // rest after half a second and the watch restarted, Wi-Fi and all, every 20 minutes (the owner's overnight log, 2026-12-09:
  // 22 deep rests, 0 minutes in them). Clear them all, then set only deep rest's own.
  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
  gpio_wakeup_disable((gpio_num_t)BUTTON);
  esp_sleep_enable_ext0_wakeup((gpio_num_t)BUTTON, 0);                     // the small button (low while pressed)
  rtc_gpio_pullup_en((gpio_num_t)BUTTON);
  rtc_gpio_pulldown_dis((gpio_num_t)BUTTON);
  esp_sleep_enable_ext1_wakeup(1ULL << PIN_PWR_KEY, ESP_EXT1_WAKEUP_ANY_HIGH);   // the big button's pin (high while pressed)
  rtc_gpio_pulldown_en((gpio_num_t)PIN_PWR_KEY);                           // held low while asleep, so a floating pin can't wake it
  rtc_gpio_pullup_dis((gpio_num_t)PIN_PWR_KEY);
  const int64_t ring = alarmSecondsLeft();                                     // its own timer, half a minute before an alarm
  if (ring > 0) esp_sleep_enable_timer_wakeup((uint64_t)(ring - 30) * 1000000ULL);
  Serial.flush();
  delay(20);
  esp_deep_sleep_start();
}
// Looked at every turn: 20 minutes dark, on battery, asleep with Wi-Fi off and nothing waiting.
static void deepRestCheck() {
  static unsigned long darkSince = 0;
  unsigned long now = millis();
  if (!uiScreenOff) { darkSince = 0; return; }
  if (!darkSince) { darkSince = now; return; }
  if (now - darkSince < DEEP_REST_AFTER_MS) return;
  if (!deepRestOn || !napEnabled || !batterySaver || !statRead || statUsb || statCharging) return;
  if (!(napWifiOff || awayResting())) return;
  if (held || recState != RS_IDLE || uiRec.state != UI_RECS_OFF || uiTouchTalk || settingsPending() || noticePending.length() || pendingDo != DO_NONE) return;
  if (digitalRead(BUTTON) == LOW || digitalRead(PIN_PWR_KEY) == HIGH) return;   // a button already down would wake it straight away
  const int64_t ring = alarmSecondsLeft();
  if (ring >= 0 && ring < 120) return;                                         // an alarm in the next two minutes: stay up for it
  deepRestNow();
}

// A problem screen (shown for a few seconds) gives the screen back when its time is up.
// Neddy said three times in a row that it doesn't know this watch's key (it was removed in the app): forget it and start pairing
// again by itself, so the person only types the new code. No button to hold, nothing to guess.
static void pairAgainNow() {
  prefs.remove("token");
  prefs.remove("name");
  screenProblem("Pairing again", "This watch was removed from your devices in the app. A new code to add it again comes next.");
  LOGLN("[pair] Neddy no longer knows this watch: pairing again");
  delay(4000);
  ESP.restart();
}
// Neddy refused this watch's key (it was removed in the app, or its pairing is gone). Holding the small button for 3 seconds
// forgets the pairing and restarts into a new pairing code, any time until Neddy lets it in again. (Not at power-on: BOOT is
// the chip's start-up pin, and held while the watch powers on it starts the chip's programming mode with a dark screen.)
#define REFUSED_TEXT "I may have been removed from your devices. Hold the " BTN_TALK " for 3 seconds to pair me again."
static bool pairRefused = false;
static unsigned long pairHoldAt = 0;
static void pairAgainCheck() {
  if (!pairRefused || wsUp) { pairRefused = pairRefused && !wsUp; pairHoldAt = 0; return; }
  if (digitalRead(BUTTON) != LOW) { pairHoldAt = 0; return; }
  if (!pairHoldAt) { pairHoldAt = millis() | 1; return; }
  if (millis() - pairHoldAt < 3000) return;
  prefs.remove("token");
  prefs.remove("name");
  screenBoot("Pairing cleared");
  LOGLN("[pair] cleared after a refusal");
  delay(1200);
  ESP.restart();
}
static void problemTurn() {
  pairAgainCheck();
  if (problemUntil && millis() > problemUntil) {
    problemUntil = 0;
    mode = M_BOOT;
    setMode(wsUp ? M_READY : M_LINK);
  }
}

// ---------------------------------------------------------------- Phone link (docs/WATCH-BLUETOOTH-PLAN.md, "Version 2")
// With no Wi-Fi that reaches Neddy, the watch talks to Neddy through the "Neddy watch link" app on the person's Android phone: the app holds
// a Bluetooth link to the watch and the same websocket the watch opens on Wi-Fi (with the watch's own token, which the watch hands over
// only inside the encrypted link). Messages travel as neddy_link.h packets; sound as 20 ms ADPCM blocks (the app turns them into the
// 16-bit sound the server expects).
// There is no Bluetooth pairing (owner, 2026-12-08: the old pairing broke after going out of range and couldn't be fixed without wiping
// everything). The watch and the app share a key from the person's Neddy account and prove it to each other on every connection
// (neddy_secure.h), so a phone that comes back into range just reconnects: no pop-ups, no codes, nothing to get out of step.
#define PHONE_SERVICE "4e656464-7900-4c69-6e6b-000000000021"
#define PHONE_TO_PHONE "4e656464-7900-4c69-6e6b-000000000022"
#define PHONE_TO_WATCH "4e656464-7900-4c69-6e6b-000000000023"
static volatile uint16_t phoneConnId = 0;
static volatile int phoneRoom = 20;              // bytes one packet may carry (the agreed MTU - 3)
static volatile bool phoneSubscribed = false;    // the app has turned notifications on (NimBLE reports it; Bluedroid reads the 0x2902 descriptor)
static bool phoneSentToken = false;
static BLECharacteristic *phoneTx = nullptr;
#if !defined(CONFIG_NIMBLE_ENABLED)
static BLE2902 *phoneCccd = nullptr;
#endif
static MessageBufferHandle_t phoneInbox = nullptr;
static LinkSplitter phoneSplit = { 0 };
static LinkJoiner phoneJoin;
static uint8_t *phoneSealBuf = nullptr;         // an encrypted message on its way out (in PSRAM: the small fast memory is Bluetooth's)
static RecAdpcm phoneEnc = { 0, 0 };
static int16_t phoneMic[LINK_BLOCK_SAMPLES];
static int phoneMicFill = 0;
static unsigned long phoneLostAt = 0;
static bool phoneAppReady = false;               // the app has said it's listening on this connection
static unsigned long phoneWifiLookAt = 0;        // when the watch last looked for Wi-Fi while on the phone
static unsigned long phoneWifiEvery = 300000UL;  // how often it looks (doubles when a return to Wi-Fi came to nothing, up to an hour)
static bool phoneBackTried = false;              // it left the phone for a Wi-Fi it saw; cleared once Neddy answers over Wi-Fi
static bool phoneScanning = false;               // a look for Wi-Fi is running (in the background)
static unsigned long noNeddySince = 0;           // since when Neddy hasn't been reachable over Wi-Fi (0: it is)
static unsigned long phoneGraceMs = 15000UL;     // how long without Neddy over Wi-Fi before the phone takes over (45 s after a return to Wi-Fi)
static bool phoneHiSent = false;                 // this connection got the watch's hello (the handshake's first step)
static unsigned long phoneHiAt = 0;
static unsigned long phoneHangUpAt = 0;          // a phone that failed the handshake is let go a moment after it heard "no"
// How long without Neddy over Wi-Fi before the phone takes over: 45 s on a Wi-Fi that's joined (it may only be slow, or a sign-in page)
// and after a return to Wi-Fi; 15 s with no Wi-Fi at all.
static bool wifiReachedForGrace();
static unsigned long phoneGraceNow() {
  if (WiFi.status() != WL_CONNECTED) return phoneGraceMs;
  return wifiReachedForGrace() ? 120000UL : 45000UL;     // a Wi-Fi that reached Neddy before is probably only a blip (a deploy): wait longer
}

class NeddyPhoneServerCb : public BLEServerCallbacks {
#if defined(CONFIG_NIMBLE_ENABLED)
  void onConnect(BLEServer *, ble_gap_conn_desc *d) override { phoneConnId = d->conn_handle; phoneConnected = true; }
  void onDisconnect(BLEServer *, ble_gap_conn_desc *d) override {
    if (d->conn_handle == phoneConnId) { phoneConnected = false; phoneSubscribed = false; }
    BLEDevice::startAdvertising();                // findable again at once: the app reconnects by itself
  }
  void onMtuChanged(BLEServer *, ble_gap_conn_desc *, uint16_t mtu) override { int r = (int)mtu - 3; phoneRoom = r < 20 ? 20 : r > 512 ? 512 : r; }
#else
  void onConnect(BLEServer *, esp_ble_gatts_cb_param_t *param) override { phoneConnId = param->connect.conn_id; phoneConnected = true; }
  void onDisconnect(BLEServer *, esp_ble_gatts_cb_param_t *param) override { if (param->disconnect.conn_id == phoneConnId) phoneConnected = false; BLEDevice::startAdvertising(); }
  void onMtuChanged(BLEServer *, esp_ble_gatts_cb_param_t *param) override { int r = (int)param->mtu.mtu - 3; phoneRoom = r < 20 ? 20 : r > 512 ? 512 : r; }
#endif
};
#if defined(CONFIG_NIMBLE_ENABLED)
class NeddyPhoneTxCb : public BLECharacteristicCallbacks {
  void onSubscribe(BLECharacteristic *, ble_gap_conn_desc *d, uint16_t sub) override {
    (void)d; phoneSubscribed = (sub & 1) != 0;          // one connection at a time, so no need to match it
  }
};
#endif
class NeddyPhoneWriteCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {    // (Bluetooth's own task: the packet waits in the inbox for the loop)
    auto v = c->getValue();
    if (phoneInbox && v.length() && v.length() <= 512) xMessageBufferSend(phoneInbox, v.c_str(), v.length(), 0);
  }
};

// Bonds from the old Bluetooth pairing (before 2026-12-08): none are kept. A phone that still remembers one and finds the watch
// without it would show a pairing box, so the app forgets its side too; the watch forgets every bond each time Bluetooth starts.
static void phoneClearBonds() {
#if defined(CONFIG_NIMBLE_ENABLED)
  ble_addr_t list[8]; int n = 0;
  if (ble_store_util_bonded_peers(list, &n, 8) == 0)
    for (int i = 0; i < n; i++) ble_store_util_delete_peer(&list[i]);
#else
  int n = esp_ble_get_bond_device_num();
  if (n <= 0) return;
  esp_ble_bond_dev_t *list = (esp_ble_bond_dev_t *)malloc(sizeof(esp_ble_bond_dev_t) * n);
  if (list && esp_ble_get_bond_device_list(&n, list) == ESP_OK)
    for (int i = 0; i < n; i++) esp_ble_remove_bond_device(list[i].bd_addr);
  free(list);
#endif
}

// Why the last phoneStart() failed, for the screen: the small fast memory free and its biggest piece, in KB (a photo of the
// screen tells us whether it was memory). Empty when Bluetooth's memory was given back after the Wi-Fi setup.
static char phoneStartNote[48] = "";

// Starts the Bluetooth service. False when it can't: the Wi-Fi setup by Bluetooth gave its memory back (phoneStartNote empty), or
// the stack didn't start (phoneStartNote says how much memory there was). The automatic starts wait a minute after a failed try, so
// a watch whose Bluetooth can't start doesn't retry it on every turn of the loop.
static uint32_t phoneFailedAt = 0;
static bool phoneSlept = false;                  // Bluetooth was put to sleep with the screen dark: waking the watch starts it again
static bool phoneStart(bool asked = false) {
  if (phoneRunning) return true;
  if (phoneSlept && !asked) return false;
  if (!asked && phoneFailedAt && millis() - phoneFailedAt < 60000UL) return false;
  phoneStartNote[0] = 0;
  if (bleMemoryReleased) return false;
  if (!phoneInbox) phoneInbox = xMessageBufferCreate(6144);
  if (!phoneSealBuf) phoneSealBuf = (uint8_t *)heap_caps_malloc(LINK_MAX_MESSAGE, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  linkJoinReset(phoneJoin);
  char name[24];
  snprintf(name, sizeof(name), "Neddy %s", deviceName.length() ? deviceName.c_str() : "watch");
  const unsigned freeKb = (unsigned)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024);
  const unsigned bigKb = (unsigned)(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL) / 1024);
  if (!BLEDevice::init(name)) {
    snprintf(phoneStartNote, sizeof(phoneStartNote), "BT init: %uK free, %uK max", freeKb, bigKb);
    LOGLN(String("[phone] ") + phoneStartNote);
    phoneFailedAt = millis() | 1;
    return false;
  }
  BLEDevice::setMTU(517);
  phoneClearBonds();
  BLEServer *server = BLEDevice::createServer();
  if (!server) {
    snprintf(phoneStartNote, sizeof(phoneStartNote), "BT server: %uK free, %uK max", freeKb, bigKb);
    LOGLN(String("[phone] ") + phoneStartNote);
    phoneFailedAt = millis() | 1;
    return false;
  }
  server->setCallbacks(new NeddyPhoneServerCb());
  BLEService *svc = server->createService(PHONE_SERVICE);
  if (!svc) {
    snprintf(phoneStartNote, sizeof(phoneStartNote), "BT service: %uK free, %uK max", freeKb, bigKb);
    LOGLN(String("[phone] ") + phoneStartNote);
    phoneFailedAt = millis() | 1;
    return false;
  }
  // Plain characteristics (no Bluetooth security, so no pairing box can ever appear): the handshake and the encryption are the link's own.
#if defined(CONFIG_NIMBLE_ENABLED)
  phoneTx = svc->createCharacteristic(PHONE_TO_PHONE, BLECharacteristic::PROPERTY_NOTIFY | BLECharacteristic::PROPERTY_READ);
  phoneTx->setCallbacks(new NeddyPhoneTxCb());
#else
  phoneTx = svc->createCharacteristic(PHONE_TO_PHONE, BLECharacteristic::PROPERTY_NOTIFY);
  phoneCccd = new BLE2902();
  phoneTx->addDescriptor(phoneCccd);
#endif
  BLECharacteristic *rx = svc->createCharacteristic(PHONE_TO_WATCH, BLECharacteristic::PROPERTY_WRITE_NR | BLECharacteristic::PROPERTY_WRITE);
  rx->setCallbacks(new NeddyPhoneWriteCb());
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(PHONE_SERVICE);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  phoneRunning = true;
  LOGLN("[phone] Bluetooth link waiting");
  return true;
}

static bool phoneCanNotify() {
#if defined(CONFIG_NIMBLE_ENABLED)
  return phoneConnected && phoneTx && phoneSubscribed;
#else
  return phoneConnected && phoneTx && phoneCccd && phoneCccd->getNotifications();
#endif
}
// As it is: only the handshake ("hi", "ok", "no") goes this way.
static void phoneSendRaw(char type, const uint8_t *msg, int length) {
  if (!phoneCanNotify()) return;
  linkSplit(phoneSplit, type, msg, length, phoneRoom, [](const uint8_t *p, int n) {
    phoneTx->setValue(p, n);
    phoneTx->notify();
    return true;
  });
}
// Everything else is encrypted, and nothing goes before the phone has proved it holds the key.
static void phoneSend(char type, const uint8_t *msg, int length) {
  if (!phoneSec.ready || !phoneSealBuf || length > LINK_MAX_MESSAGE - LS_OVERHEAD || !phoneCanNotify()) return;
  int n = lsSeal(phoneSec, LS_TO_APP, type, msg, length, phoneSealBuf);
  if (n > 0) phoneSendRaw('E', phoneSealBuf, n);
}
static void phoneControl(const String &json) { phoneSend('C', (const uint8_t *)json.c_str(), json.length()); }

static void netText(const char *text) {
  if (onPhone) phoneSend('T', (const uint8_t *)text, strlen(text));
  else ws.sendTXT(text);
}
static void netAudio(const int16_t *mono, size_t frames) {
  if (!onPhone) { ws.sendBIN((uint8_t *)mono, frames * 2); return; }
  for (size_t i = 0; i < frames; i++) {                     // whole 20 ms blocks to the phone
    phoneMic[phoneMicFill++] = mono[i];
    if (phoneMicFill == LINK_BLOCK_SAMPLES) {
      uint8_t block[LINK_BLOCK_BYTES];
      linkEncodeBlock(phoneEnc, phoneMic, block);
      phoneSend('A', block, LINK_BLOCK_BYTES);
      phoneMicFill = 0;
    }
  }
}

// Leaving the phone: back to looking for Wi-Fi. `giveBack`: tell the app to close its connection and forget the token (the watch is
// taking over itself), so no retry of the app's takes Neddy's connection back from the watch.
static const char *phoneByeWhy = nullptr;        // "asleep": the "bye" tells the app the watch is sleeping (not back on Wi-Fi)
static void phoneDrop(const char *why, bool giveBack) {
  if (onPhone) {
    onPhone = false;
    phoneLostAt = millis();
    LOGF("[phone] link to Neddy lost (%s)\n", why);
    onSocket(WStype_DISCONNECTED, nullptr, 0);
    if (!phoneOnly) WiFi.mode(WIFI_STA);                   // look for Wi-Fi again (not with Phone only on: the phone is awaited instead)
    wj = WJ_IDLE; wjQuick = true;
    noNeddySince = millis();                               // Wi-Fi gets its turn before the phone may take over again
    if (phoneScanning) { WiFi.scanDelete(); phoneScanning = false; }
    if (giveBack) wjNext = 0;                              // join at once (no back-off left over from before)
  }
  if (giveBack && phoneSentToken && phoneConnected) phoneControl(phoneByeWhy ? "{\"c\":\"bye\",\"why\":\"asleep\"}" : "{\"c\":\"bye\"}");
  if (giveBack) phoneSentToken = false;
}

// Settings > Phone only. phoneOnlyApply changes the state only: linkTurn does the switching on its next turn (this can run inside the
// connection's own message handler, where closing that connection isn't safe).
static bool phoneOnlyOff = false;        // just turned off: linkTurn goes back to Wi-Fi
static unsigned long phoneOnlyWantAt = 0;
static void phoneOnlyApply(bool on) {
  if (on && !phoneKnown) return;
  if (on == phoneOnly) return;
  phoneOnly = on;
  uiPhoneOnly = on;
  uiAll = true;                                              // an open Settings or Info page shows it at once
  prefs.putBool("ponly", on);
  if (!on) { phoneOnlyOff = true; if (recPending()) recAutoArmed = true; }   // a recording kept for Wi-Fi goes up once it's back
  LOGF("[phone] phone only %s\n", on ? "on: Wi-Fi off" : "off: Wi-Fi first again");
}
// From the server: with no phone linked it is turned down (and the server hears so, or its next push would repeat it);
// otherwise it waits for quiet, like the other voice actions (switching the link mid-answer would cut Neddy off).
static void phoneOnlySet(bool on, bool fromServer) {
  if (!fromServer) { phoneOnlyApply(on); return; }
  if (on && !phoneKnown) { if (uiOut.setting) uiOut.setting(UI_SET_PHONE, 0); return; }
  phoneOnlyWant = on ? 1 : 0;
  phoneOnlyWantAt = millis();
}
static void phoneOnlyWantTurn() {
  if (phoneOnlyWant < 0) return;
  unsigned long waited = millis() - phoneOnlyWantAt;
  if (held || uiTouchTalk) { phoneOnlyWantAt = millis(); return; }
  bool quiet = mode != M_SPEAK && mode != M_THINK && mode != M_LISTEN && (!playBuffer || xStreamBufferIsEmpty(playBuffer));
  if (waited < 1500 || (!quiet && waited < 20000)) return;
  bool on = phoneOnlyWant == 1;
  phoneOnlyWant = -1;
  phoneOnlyApply(on);
}

// A name for JSON: quotes and backslashes would break the message the app reads.
static String phoneJsonSafe(const String &s) {
  String out;
  for (size_t i = 0; i < s.length() && out.length() < 40; i++) { char ch = s[i]; if (ch == '"' || ch == '\\' || (uint8_t)ch < 0x20) continue; out += ch; }
  return out;
}

static void phoneMessage(char type, uint8_t *msg, int length) {
  if (type == 'A') {
    static int16_t pcm[LINK_BLOCK_SAMPLES];
    if (onPhone && linkDecodeBlock(msg, length, pcm)) onSocket(WStype_BIN, (uint8_t *)pcm, sizeof(pcm));
    return;
  }
  static char text[LINK_MAX_MESSAGE + 1];
  memcpy(text, msg, length);
  text[length] = 0;
  if (type == 'T') { if (onPhone) onSocket(WStype_TEXT, (uint8_t *)text, length); return; }
  String body(text);
  String c = jsonString(body, "c");
  if (c == "phone") {                                       // the app is listening (a new connection): the token goes once Wi-Fi can't reach Neddy
    phoneAppReady = true;
    phoneSentToken = false;
  } else if (c == "forget") {                              // (an old app's "forget": nothing is paired any more, so only this connection ends)
    phoneDrop("the phone app let go", false);
    phoneSentToken = false;
  } else if (c == "server") {
    bool up = body.indexOf("\"up\":true") >= 0;
    if (up) {
      phoneNoNet = false;
      if (!onPhone && (!phoneSentToken || wsUp)) {           // the watch didn't ask (or reaches Neddy itself): the app stands down
        phoneControl("{\"c\":\"bye\"}");
        phoneSentToken = false;
      } else if (!onPhone) {                                // the watch asked, and Neddy isn't reachable over Wi-Fi (none, or one that joins but goes nowhere)
        if (socketStarted) ws.disconnect();
        socketStarted = false;
        WiFi.disconnect(true, false);                       // the phone carries the link: Wi-Fi off (battery, and the memory Bluetooth needs)
        WiFi.mode(WIFI_OFF);
        onPhone = true;
        phoneWifiLookAt = millis();
        phoneMicFill = 0; phoneEnc = { 0, 0 };
        LOGLN("[phone] talking to Neddy through the phone");
        onSocket(WStype_CONNECTED, nullptr, 0);
        uiSetNet(UI_NET_OK);
      }
    } else if (body.indexOf("\"refused\":true") >= 0) {     // Neddy doesn't know this watch any more: say so, and stop handing the token over
      phoneRefused = true;
      phoneDrop("Neddy refused the watch", false);
      if (WiFi.status() == WL_CONNECTED) pairAgainNow();    // with Wi-Fi, pairing again can start at once (it needs Wi-Fi for the code)
      screenProblem("Neddy won't let me in", REFUSED_TEXT);
      pairRefused = true;
      mode = M_PROBLEM;
      problemUntil = millis() + 15000;
    } else {                                                // the phone can't reach Neddy (no internet, or Neddy restarting): Wi-Fi again meanwhile; the app keeps trying
      if (!wsUp) phoneNoNet = true;                         // (not when the watch itself is back on Wi-Fi: that "up:false" is only the app standing down)
      phoneDrop("the phone has no internet", false);
    }
  }
}

// The phone link sleeps like Wi-Fi does (owner, 2026-12-07): with the screen dark for a minute and nothing going on, Bluetooth stops
// (keeping its memory, so it can start again without a restart) and the watch can nap. Waking the watch (a double tap or a button)
// starts it again, and the phone app reconnects by itself. A conversation through the phone is handed back first ("bye"); what Neddy
// says meanwhile waits until the watch is woken, as on Wi-Fi.
static unsigned long phoneDarkSince = 0;
static bool phoneSleptOnPhone = false;           // it was talking through the phone when Bluetooth went to sleep
static void phoneSleepCheck() {
  const unsigned long now = millis();
  if (phoneSlept) {                                       // woken properly (the small button, or a double tap then a hold): linkTurn starts it
    if (!uiScreenOff && !napWifiOff) {
      phoneSlept = false;
      if (phoneSleptOnPhone && now > 130000UL) noNeddySince = now - 125000UL;   // it was talking through the phone: go back to it at once
      phoneSleptOnPhone = false;
      LOGLN("[phone] awake: Bluetooth comes back");
    }
    return;
  }
  if (!phoneRunning || !uiScreenOff) { phoneDarkSince = 0; return; }
  if (!phoneDarkSince) phoneDarkSince = now;
  const bool plugged = statUsb || statCharging;
  const bool idle = !held && recState == RS_IDLE && uiRec.state == UI_RECS_OFF && !plugged && batterySaver && napEnabled && !uiTouchTalk &&
                    pendingDo == DO_NONE && mode != M_LISTEN && mode != M_THINK && mode != M_SPEAK;
  if (!idle || now - phoneDarkSince < NAP_WIFI_OFF_AFTER_MS) return;
  // As with Wi-Fi's nap: napWifiOff first, so dropping the phone doesn't light the screen (that woke it in a pocket and started it all
  // again), and Wi-Fi sleeps too (away from it, looking for it would only spend the battery). Waking it takes the small button.
  phoneSleptOnPhone = onPhone;
  napWifiOff = true;
  if (onPhone) { phoneByeWhy = "asleep"; phoneDrop("the watch is asleep", true); phoneByeWhy = nullptr; delay(200); }
  else if (phoneSec.ready) { phoneControl("{\"c\":\"bye\",\"why\":\"asleep\"}"); delay(200); }   // (standing by: the app says asleep, not out of reach)   // (the "bye" goes out first)
  napWifiOff = false;
  napSleepWifi();
  BLEDevice::deinit(false);
  phoneRunning = false; phoneConnected = false; phoneSubscribed = false; phoneSec.ready = false; phoneHiSent = false;
  phoneAppReady = false; phoneSentToken = false; phoneTx = nullptr;
  phoneSlept = true; phoneDarkSince = 0;
  LOGLN("[phone] screen dark for a minute: Bluetooth off, sleeping");
}

// The handshake (neddy_secure.h): a new connection gets the watch's hello; the app answers with its proof; the watch says ok (and
// everything is encrypted from then on) or no (and lets it go). A phone that doesn't finish in 10 s is let go too, so a stranger's
// phone or an old app can't hold the watch's one connection.
static void phoneHandshake(uint8_t *msg, int length) {
  static char text[300];
  if (length <= 0 || length >= (int)sizeof(text)) return;
  memcpy(text, msg, length); text[length] = 0;
  String body(text);
  if (jsonString(body, "c") != "auth" || phoneSec.ready || !phoneHiSent) return;
  char proof[65];
  String np = jsonString(body, "n"), mac = jsonString(body, "m");
  if (lsAccept(phoneSec, np.c_str(), mac.c_str(), proof)) {
    String ok = String("{\"c\":\"ok\",\"m\":\"") + proof + "\"}";
    phoneSendRaw('C', (const uint8_t *)ok.c_str(), ok.length());
    if (!phoneEverLinked) { phoneEverLinked = true; prefs.putBool("lkok", true); }
    phoneTurnedAway = 0;
    phoneKnown = true;
    LOGLN("[phone] the phone holds the key: linked");
  } else {
    phoneTurnedAway++;
    const char no[] = "{\"c\":\"no\"}";
    phoneSendRaw('C', (const uint8_t *)no, sizeof(no) - 1);
    phoneHangUpAt = millis() | 1;
    LOGLN("[phone] a phone without this watch's key: turned away");
  }
}
static void phoneIncoming(char type, uint8_t *msg, int length) {
  if (type == 'E') {
    char inner; uint8_t *m; int n;
    if (lsOpen(phoneSec, LS_TO_WATCH, msg, length, &inner, &m, &n)) phoneMessage(inner, m, n);
    return;
  }
  if (type == 'C') phoneHandshake(msg, length);              // anything else unencrypted is ignored
}

// Every turn: packets from the phone, the handshake, losing the link, Wi-Fi coming back, and when to hand over.
static void phoneTurn() {
  // Since when Neddy hasn't answered over Wi-Fi: counted every turn (even before Bluetooth runs), from the moment it was lost.
  if (wsUp && !onPhone) {
    noNeddySince = 0; phoneNoNet = false; phoneRefused = false;   // Neddy answers over Wi-Fi: the token is good, and a return to Wi-Fi worked
    phoneGraceMs = 15000UL;
    if (phoneBackTried) { phoneBackTried = false; phoneWifiEvery = 300000UL; }
  } else if (!noNeddySince) noNeddySince = millis();
  if (!phoneRunning) return;
  if (!phoneConnected) {
    phoneHiSent = false; phoneSec.ready = false; phoneHangUpAt = 0; phoneAppReady = false; phoneNoNet = false;
    if (onPhone || phoneSentToken) { phoneDrop("out of reach", false); phoneSentToken = false; }
    return;
  }
  // (never in the middle of a conversation: it waits until the answer is over)
  if (phoneRekey && !held && !uiTouchTalk && mode != M_LISTEN && mode != M_THINK && mode != M_SPEAK) {
    phoneRekey = false;
    if (phoneSec.ready || phoneHiSent) { BLEDevice::getServer()->disconnect(phoneConnId); return; }
  }
  if (phoneHangUpAt && millis() - phoneHangUpAt > 400) { phoneHangUpAt = 0; BLEDevice::getServer()->disconnect(phoneConnId); return; }
  if (!phoneHiSent && phoneCanNotify()) {                     // a new connection: the hello, with a fresh random number
    uint8_t nw[LS_NONCE];
    esp_fill_random(nw, sizeof(nw));
    lsBegin(phoneSec, nw);
    char id[13] = "", nwHex[2 * LS_NONCE + 1];
    if (phoneSec.haveKey) lsLinkId(phoneSec, id);
    lsHex(nw, LS_NONCE, nwHex);
    String hi = String("{\"c\":\"hi\",\"v\":2,\"id\":\"") + id + "\",\"n\":\"" + nwHex + "\",\"name\":\"" + phoneJsonSafe(deviceName) + "\"}";
    phoneSendRaw('C', (const uint8_t *)hi.c_str(), hi.length());
    phoneHiSent = true;
    phoneHiAt = millis();
  }
  if (phoneHiSent && !phoneSec.ready && !phoneHangUpAt && millis() - phoneHiAt > 10000UL) {
    BLEDevice::getServer()->disconnect(phoneConnId);
    LOGLN("[phone] no handshake in 10 s: let go");
    return;
  }
  static uint8_t packet[520];
  for (int i = 0; i < 16; i++) {                            // a few packets a turn, so sound keeps flowing without starving the loop
    size_t n = xMessageBufferReceive(phoneInbox, packet, sizeof(packet), 0);
    if (n == 0) break;
    if (linkFeed(phoneJoin, packet, (int)n)) phoneIncoming(phoneJoin.type, phoneJoin.msg, phoneJoin.want);
  }
  // On the phone, Wi-Fi first still: now and then (every 5 minutes, every minute while a recording waits) a quick look for a saved
  // Wi-Fi; if one is near, the phone gets "bye" and the watch joins it. Never while talking.
  // (In the background, so the screen and buttons never freeze; a return that comes to nothing makes the next look wait twice as long.)
  if (onPhone && !phoneOnly && !phoneScanning && !held && mode == M_READY && recState == RS_IDLE &&
      millis() - phoneWifiLookAt > (recPending() ? (phoneWifiEvery < 60000UL ? phoneWifiEvery : 60000UL * (phoneWifiEvery / 300000UL)) : phoneWifiEvery)) {
    phoneWifiLookAt = millis();
    WiFi.mode(WIFI_STA);
    WiFi.scanNetworks(true, true);
    phoneScanning = true;
  }
  if (phoneScanning && !onPhone) { WiFi.scanDelete(); phoneScanning = false; }
  if (phoneScanning) {
    int found = WiFi.scanComplete();
    if (found == WIFI_SCAN_RUNNING && millis() - phoneWifiLookAt < 15000UL) return;
    phoneScanning = false;
    static const char *seen[24]; static int rssi[24]; static String names[24];
    int n = 0;
    for (int i = 0; i < found && n < 24; i++) { names[n] = WiFi.SSID(i); seen[n] = names[n].c_str(); rssi[n] = WiFi.RSSI(i); n++; }
    int near = found > 0 ? wlInRange(wifiList, seen, n) : 0;
    WiFi.scanDelete();
    if (near > 0 && onPhone && (held || mode != M_READY || recState != RS_IDLE)) {
      phoneWifiLookAt = millis() - phoneWifiEvery + 30000UL;   // busy (Neddy answering): look again in half a minute
      return;
    }
    if (near > 0 && onPhone) {
      LOGLN("[phone] a saved Wi-Fi is near: back to Wi-Fi");
      phoneBackTried = true;
      phoneGraceMs = 45000UL;                                // the time a Wi-Fi gets to reach Neddy (a sign-in page never does)
      phoneDrop("Wi-Fi is back", true);
      return;
    }
    if (onPhone) WiFi.mode(WIFI_OFF);
  }
  // Wi-Fi first: the phone carries the link only after about 15 s with no Neddy over Wi-Fi (two connections for one watch would
  // keep replacing each other on the server). Then the app gets who we are, where Neddy is, and the token (once per connection).
  if (wsUp && !onPhone && phoneSentToken) { phoneControl("{\"c\":\"bye\"}"); phoneSentToken = false; }
  // A Wi-Fi that joins but never reaches Neddy (a sign-in page, a hotspot with no data, the internet down at home) gets 45 s.
  if (phoneAppReady && !phoneSentToken && !phoneRefused && deviceToken.length() && !onPhone && !wsUp && noNeddySince &&
      (phoneOnly || millis() - noNeddySince > phoneGraceNow()) && recState != RS_SEND && recState != RS_REC) {   // (Phone only: no wait for Wi-Fi)
    if (phoneBackTried) {                                    // that Wi-Fi didn't reach Neddy: look less often (up to once an hour)
      phoneBackTried = false;
      phoneWifiEvery = phoneWifiEvery >= 1800000UL ? 3600000UL : phoneWifiEvery * 2;
    }
    phoneGraceMs = 15000UL;
    phoneControl(String("{\"c\":\"hello\",\"server\":\"") + NEDDY_SERVER + "\",\"name\":\"" + phoneJsonSafe(deviceName) + "\",\"fw\":\"" + FIRMWARE_VERSION + "\"}");
    phoneControl(String("{\"c\":\"token\",\"t\":\"") + deviceToken + "\"}");
    phoneSentToken = true;
    LOGLN("[phone] no Wi-Fi to Neddy: asking the phone to carry the link");
  }
}

static bool wifiReachedForGrace() { return wifiReached; }
// Bluetooth for the phone: with a phone linked, as soon as Neddy can't be reached over Wi-Fi; with only a key (no phone heard of yet), after
// 5 minutes without Neddy, in case a phone was linked while the watch was away (without one, it would only spend the battery).
static bool phoneWorthStarting() {
  if (!phoneSec.haveKey) return false;
  return phoneKnown || (noNeddySince && millis() - noNeddySince > 300000UL);
}

// One turn of the link to Neddy: Wi-Fi, pairing and the connection. Returns false when this turn of the loop should end here.
static bool linkTurn() {
  // 0. The phone, when it carries the link (Wi-Fi is off meanwhile; it comes back if the phone goes)
  phoneTurn();
  phoneOnlyWantTurn();
  // Phone only ends when the phone is forgotten or Add Wi-Fi is asked for (both need Wi-Fi), or when it's turned off.
  if (phoneOnly && (!phoneKnown || wifiAddAsked) && uiOut.setting) uiOut.setting(UI_SET_PHONE, 0);
  if (phoneOnlyOff) {
    phoneOnlyOff = false;
    if (onPhone) phoneDrop("Phone only turned off", true);
    else { WiFi.mode(WIFI_STA); wj = WJ_IDLE; wjQuick = true; wjNext = 0; }
  }
  if (onPhone) {
    if (recState == RS_SEND && !phoneOnly) { phoneDrop("a recording to send over Wi-Fi", true); return true; }   // recordings go over Wi-Fi (not through the phone yet)
    uiSetNet(UI_NET_OK);
    problemTurn();
    return true;
  }
  // Phone only, and the phone isn't carrying the link yet: Wi-Fi stays off, and the phone's Bluetooth service waits for the app
  // (phoneTurn hands it the link as soon as it is there).
  if (phoneOnly) {
    if (socketStarted || wsUp) { ws.disconnect(); wsUp = false; socketStarted = false; }
    if (WiFi.getMode() != WIFI_OFF) { WiFi.disconnect(true, false); WiFi.mode(WIFI_OFF); wj = WJ_IDLE; }
    if (!phoneRunning) phoneStart();
    uiSetNet(!phoneRunning ? UI_NET_PHONE_NOBT : phoneNoNet ? UI_NET_PHONE_NONET : UI_NET_PHONE);
    if (mode != M_PROBLEM) setMode(M_LINK);
    problemTurn();
    return true;
  }
  // 1. Wi-Fi
  if (WiFi.status() != WL_CONNECTED || wj != WJ_IDLE || wifiAway || !wifiEverJoined) {
    wsUp = false;
    step("Wi-Fi");
    if (wifiList.n == 0 || wifiAddAsked) {     // none saved yet (a new watch, or they were forgotten), or "Add Wi-Fi": the QR code setup
      bool adding = wifiAddAsked && wifiList.n > 0;
      wifiAddAsked = false;
      wifiSetupRun(adding);
      mode = M_BOOT;
      return false;
    }
    if (!wifiTurn()) {
      if (!wifiEverJoined && !wifiAway) {      // the first look since starting: the "Joining Wi-Fi" screen (unless a recording's screen is up)
        if (recState == RS_SEND) recShowSending("Joining Wi-Fi, please wait");
        else setMode(M_WIFI);
        delay(20);
        return false;
      }
      // Not joined: the watch carries on without Wi-Fi (menu, clock, Record). The screen says so; talking waits for Wi-Fi, or for the
      // linked phone (its Bluetooth service starts here, so the app can find the watch).
      if (phoneWorthStarting() && !phoneRunning) phoneStart();
      uiSetNet(wifiAway ? UI_NET_NONE : UI_NET_LOOKING);
      if (mode != M_PROBLEM) setMode(M_LINK);
      problemTurn();
      return true;
    }
    uiSetNet(UI_NET_OK);
    if (mode == M_WIFI || mode == M_BOOT) setMode(M_LINK);
  }
  // Joined, but Neddy never answered in 45 s (a café's sign-in page, a hotspot with its mobile data off): if another saved Wi-Fi is around, try that
  // instead (at most once every 10 minutes, so a short outage of Neddy's own doesn't make it hop about).
  // A Wi-Fi that joined but hasn't reached Neddy for half a minute: the linked phone's Bluetooth service starts, so the phone can take over.
  if (!wsUp && phoneWorthStarting() && !phoneRunning && noNeddySince && millis() - noNeddySince > 30000UL && recState != RS_SEND) phoneStart();
  if (wsUp) wifiReached = true;
  else if (!wifiReached && wifiJoinedAt && millis() - wifiJoinedAt > 45000UL && wifiList.n > 1 && recState != RS_SEND &&
           (wjLastHop == 0 || millis() - wjLastHop > 600000UL) && deviceToken.length()) {
    wjSkip = wlFind(wifiList, WiFi.SSID().c_str());
    wjLastHop = millis(); wifiJoinedAt = 0;
    LOGF("[wifi] %s joined but Neddy can't be reached: trying another\n", WiFi.SSID().c_str());
    if (socketStarted) ws.disconnect();
    socketStarted = false;
    WiFi.disconnect();
    wj = WJ_IDLE; wjQuick = true;                     // (a scan next, not the quick retry of the same one)
    return true;
  }

  // 2. Pairing (only until it works once; it's remembered after that)
  if (deviceToken.length() == 0) {
    step("pairing");
    setMode(M_PAIR);
    if (!pairWithNeddy()) return false;
    socketStarted = false;  // the connection below starts with the new key
    return false;
  }

  // 3. The connection to Neddy
  const bool uploading = recState == RS_SEND;                    // the upload gets the memory to itself: no connection to Neddy until it is done
  if (!socketStarted && !uploading) {
    step("connect");
    setMode(M_LINK);
    startSocket();
    socketStarted = true;
  }
  unsigned long wsAt = millis();
  step("connection");
  if (socketStarted) ws.loop();
  if (millis() - wsAt > maxWs) maxWs = millis() - wsAt;

  // A key that doesn't work any more (removed in the app): the connection never opens.
  if (!wsUp && wsRefused >= 3) pairAgainNow();
  if (!wsUp && wsFailures >= 12) {
    wsFailures = 0;
    screenProblem("Neddy won't let me in", REFUSED_TEXT);
    pairRefused = true;
    mode = M_PROBLEM;
    for (unsigned long t = millis(); millis() - t < 15000;) { pairAgainCheck(); delay(20); }   // the small button still works here
    mode = M_BOOT;
    setMode(M_LINK);
  }

  problemTurn();
  return true;
}

void loop() {
  unsigned long turnAt = millis();
  if (loopPrev && turnAt - loopPrev > maxLoop) maxLoop = turnAt - loopPrev;
  loopPrev = turnAt;
  // 0. Recording: the recorder has the loop to itself (no Wi-Fi, no talking) until Stop
  if (recState == RS_REC) { step("recording"); recLoop(); return; }
  // 1-3. Wi-Fi, pairing and the connection to Neddy (skipped while the watch sleeps with Wi-Fi off)
  step("sleep check");
  napCheck();
  phoneSleepCheck();
  alarmLoop();
  // A phone was linked after the Wi-Fi setup took Bluetooth's memory: restart when nobody is using the watch (screen dark), or
  // straight away once Neddy can't be reached over Wi-Fi for half a minute (that's when the phone is needed).
  if (bleMemoryReleased && phoneSec.haveKey && linkPhones > 0 && !held && !uiTouchTalk && recState == RS_IDLE && uiRec.state == UI_RECS_OFF && pendingDo == DO_NONE &&
      mode != M_LISTEN && mode != M_THINK && mode != M_SPEAK &&
      (uiScreenOff || (!wsUp && noNeddySince && millis() - noNeddySince > 30000UL))) {
    LOGLN("[phone] restarting to give Bluetooth its memory back");
    prefs.putBool("qstart", true);
    delay(100);
    ESP.restart();
  }
  if (!napWifiOff && !uiAlarm.on && !linkTurn()) return;   // (an alarm ringing: Wi-Fi's own work waits)

  // 4. The touch screen and the button: holding Neddy (or a double tap) counts as holding the button
  step("touch read");
  touchLoop();
  step("battery");
  batteryLoop();
  batteryMomentLoop();
  chargeMomentLoop();
  tourLoop();
  noticeIntroLoop();
  demoLoop();
  step("status");
  statusLoop();
  infoLoop();
  step("PWR button");
  pwrLoop();
  doLoop();
  step("motion chip");
  rotateLoop();
  raiseLoop();
  gadMotionLoop();
  step("gadgets");
  gadSoundLoop();
  gadFetchLoop();
  step("recorder tick");
  recTick();
  step("buttons");
  bool boot = uiBoot(millis(), buttonDown());       // held a quarter second: talk; double-clicked: the launcher
  bool down = (boot || uiTouchTalk) && uiRec.state == UI_RECS_OFF;
  if (down && !held) {
    if (wsUp && mode != M_PROBLEM) {
      unsigned long startAt = millis();
      startTalking();
      maxStart = millis() - startAt;
      blockedPrev = 0;
    } else {
      blockedWhy = wsUp ? 'P' : 'L';
      const bool phoneSays = phoneKnown && (phoneNoNet || (phoneConnected && phoneAppReady && deviceToken.length() && !phoneRefused));
      if (!blockedPrev && !wsUp && (uiNet != UI_NET_OK || phoneSays)) {   // the first moment of a press with no Neddy: say why, and look again at once
        wjNext = 0; wjWide = true;
        if (phoneOnly && phoneRefused)
          uiShowFact(millis(), "Phone only", "Can't talk yet", "Neddy won't let me in.", "Pair the watch again", 0);
        else if (phoneOnly && !phoneRunning)
          uiShowFact(millis(), "Phone only", "Can't talk yet", "Bluetooth didn't start.", "Restart, or turn it off", 0);
        else if (phoneOnly && phoneNoNet)
          uiShowFact(millis(), "Phone only", "Can't talk yet", "Your phone can't reach Neddy.", "Turn it off in Settings", 0);
        else if (phoneOnly && !(phoneConnected && phoneAppReady))
          uiShowFact(millis(), "Phone only", "Can't talk yet", "Waiting for your phone.", "Turn it off in Settings", 0);
        else if (phoneKnown && phoneNoNet)
          uiShowFact(millis(), "No Wi-Fi", "Can't talk yet", "Your phone can't reach Neddy.", "Looking for Wi-Fi now", 0);
        else if (phoneKnown && phoneConnected && phoneAppReady && deviceToken.length() && !phoneRefused)
        {
          unsigned long gone = noNeddySince ? millis() - noNeddySince : 0, grace = phoneGraceNow();
          unsigned long n = gone < grace ? (grace - gone) / 1000 + 1 : 1;
          char left[24]; snprintf(left, sizeof(left), n == 1 ? "About 1 second" : "About %lu seconds", n);
          uiShowFact(millis(), "No Wi-Fi", "Wait", "Switching to your phone...", left, 0);
        }
        else
          uiShowFact(millis(), "No Wi-Fi", uiNet == UI_NET_NONE ? "Can't talk yet" : "Wait", uiNet == UI_NET_NONE ? (phoneKnown ? "I need Wi-Fi or your phone." : "I need Wi-Fi to talk.") : "Looking for Wi-Fi...",
                     uiNet == UI_NET_NONE ? "Looking again now" : "", 0);
      }
      unsigned long t = millis();
      if (blockedPrev) blockedMs += t - blockedPrev;
      blockedPrev = t;
    }
  } else if (!down) {
    blockedPrev = 0;
  }
  if (held) {
    if (!down || millis() - pressStart > (unsigned long)MAX_TALK_SECONDS * 1000UL) stopTalking();
    else sendMicChunk();
  } else if (wsUp && !micAsleep) {
    // The microphone only needs emptying now and then between presses (each read waits 20 ms, which held the animation at about 17 frames a second).
    static unsigned long lastIdleRead = 0;
    if (IDLE_MIC_EVERY_MS == 0 || millis() - lastIdleRead >= IDLE_MIC_EVERY_MS) {
      lastIdleRead = millis();
      unsigned long idleAt = millis();
      idleMic();
      if (millis() - idleAt > maxIdle) maxIdle = millis() - idleAt;
    }
  }

  // Neddy's screen: draws only what changed (and the moving parts if motion is on).
  step("drawing");
  if (uiActive) {
    if (mode == M_READY && millis() - lastDiag > 5000) {   // Wi-Fi strength and the like
      lastDiag = millis();
      buildDiag();
    }
    uiTick(millis());
  }
  // With the battery saver on the processor rests between turns of the loop instead of spinning: nothing here needs more than ~250 turns a second (not while talking).
  step("mic power");
  micPowerLoop();
  deepRestCheck();
  if (napSleep()) return;
  if (batterySaver && !held && uiRec.state == UI_RECS_OFF) delay(4);
}
