// Tests of the watch's touch behaviour on a computer: scripted fingers go through uiTouch (the same code the watch runs)
// and the results are checked. Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/touch_test.cpp -o /tmp/touch_test && /tmp/touch_test
#include <cstdio>
#include <cstdlib>
#include "neddy_ui.h"

static uint16_t fb[UI_W * UI_H];
static void simBlit(int x, int y, int w, int h, uint16_t *px) {
  for (int r = 0; r < h; r++) for (int c = 0; c < w; c++) if (x + c >= 0 && x + c < UI_W && y + r >= 0 && y + r < UI_H) fb[(y + r) * UI_W + x + c] = px[r * w + c];
}
static long fillsAbove = 0;   // fills that start above the diagnostic band (y < UI_DIAG_Y)
static void simFill(int x, int y, int w, int h, uint16_t col) {
  if (y < UI_DIAG_Y - 2) fillsAbove++;
  for (int r = 0; r < h; r++) for (int c = 0; c < w; c++) if (x + c >= 0 && x + c < UI_W && y + r >= 0 && y + r < UI_H) fb[(y + r) * UI_W + x + c] = col;
}
static int failures = 0, checks = 0;
#define CHECK(cond, what) do { checks++; if (!(cond)) { failures++; printf("FAIL: %s\n", what); } } while (0)

static uint32_t now = 1000;
static void frame() { uiTick(now); }
// A finger: touches at (x,y), stays for `ms` (sampled every 16 ms), lifts.
static void finger(int x, int y, uint32_t ms, int x2 = -1, int y2 = -1) {
  if (x2 < 0) { x2 = x; y2 = y; }
  uint32_t steps = ms / 16 + 1;
  for (uint32_t i = 0; i < steps; i++) {
    int cx = x + (x2 - x) * (int)i / (int)steps, cy = y + (y2 - y) * (int)i / (int)steps;
    uiTouch(now, true, cx, cy); frame(); now += 16;
  }
  uiTouch(now, false, 0, 0); frame(); now += 16;   // the touch chip gives no position once the finger is up (the sketch passes 0,0)
}
static void pause(uint32_t ms) { for (uint32_t i = 0; i < ms / 16; i++) { uiTouch(now, false, 0, 0); frame(); now += 16; } }

int main() {
  uiOut.blit = simBlit; uiOut.fill = simFill;
  uiMotion = true; uiMode = UI_READY; uiAll = true; uiNextBlink = 999999; uiNextGlance = 999999;
  frame();
  int nx = uiStageX + uiStageW / 2, ny = uiStageY + uiStageH / 2;      // the middle of Neddy (big layout)

  // A tap on Neddy: he giggles, nothing else.
  finger(nx, ny, 100);
  CHECK(now < uiReactUntil + 200 && uiReactUntil > 0, "tap makes him giggle");
  CHECK(!uiTouchTalk, "a single tap doesn't talk");
  UiPose p; uiPoseNow(uiReactUntil - 500, &p);
  CHECK(p.eye == EYE_HAPPY, "giggling eyes are the happy ones");
  pause(1300);
  CHECK(!uiTouchTalk, "still not talking after the giggle");

  // Hold Neddy: talking while held, stops when the finger lifts.
  uiTouch(now, true, nx, ny); frame(); uint32_t t0 = now;
  while (now - t0 < 300) { now += 16; uiTouch(now, true, nx, ny); frame(); }
  CHECK(!uiTouchTalk, "not yet at 300 ms");
  while (now - t0 < 520) { now += 16; uiTouch(now, true, nx, ny); frame(); }
  CHECK(uiTouchTalk, "holding Neddy talks");
  uiTouch(now, false, nx, ny); frame(); now += 16;
  CHECK(!uiTouchTalk, "letting go stops talking");
  pause(600);

  // A finger that moves while down is not a hold.
  uiTouch(now, true, nx, ny); t0 = now;
  while (now - t0 < 700) { now += 16; uiTouch(now, true, nx + (int)((now - t0) / 8), ny); frame(); }
  CHECK(!uiTouchTalk, "a moving finger doesn't talk");
  uiTouch(now, false, nx + 90, ny); now += 16; pause(600);

  // Double tap: talks hands-free until the next touch.
  finger(nx, ny, 60); now += 150;
  finger(nx, ny, 60);
  CHECK(uiTouchTalk, "double tap starts hands-free talking");
  pause(2000);
  CHECK(uiTouchTalk, "and keeps listening with no finger down");
  finger(nx, ny, 50);
  CHECK(!uiTouchTalk, "the next touch ends it");
  pause(700);
  // That ending touch isn't also a tap that starts something.
  CHECK(!uiTouchTalk, "and doesn't start another");

  // The sketch ending talking (the time limit) lets go too.
  finger(nx, ny, 60); now += 150; finger(nx, ny, 60);
  CHECK(uiTouchTalk, "hands-free again");
  uiTouchTalkEnded();
  CHECK(!uiTouchTalk, "the sketch can end it");
  pause(700);

  // Eyes follow a finger on Neddy.
  uiTouch(now, true, nx + 80, ny - 60); frame(); now += 16; uiTouch(now, true, nx + 80, ny - 60); frame();
  uiPoseNow(now, &p);
  CHECK(p.eyeDx > 2.0f, "eyes look toward a finger on the right");
  uiTouch(now, false, nx + 80, ny - 60); frame(); now += 16;
  pause(900);

  // Cards: tap dismisses; touches elsewhere do nothing.
  uiShowWeather(now, "Houston", 72, UI_NONE, "Sunny", UI_ICON_SUN, 80, 65, 0, "");
  frame();
  CHECK(uiCard.on, "card is up");
#if NEDDY_ROUND
  finger(UI_CX, UI_H - 60, 50);
  CHECK(!uiCard.on, "(round) a card fills the circle, so a tap anywhere closes it");
  uiShowFromHistory(now, uiHistN - 1); frame();               // (the same card back, without remembering it twice)
#else
  finger(30, 480, 50);
  CHECK(uiCard.on, "a touch outside the card and Neddy does nothing");
#endif
  finger(205, 150, 60);
  CHECK(!uiCard.on, "tap on the card dismisses it");
  pause(300);

  // Swipes: three cards, browse back and forward, and bring one back when none is up.
  uiShowScore(now, "NBA", "Final", "Lakers", 98, "Suns", 101); frame(); pause(100);
  uiShowFact(now, "AAPL", "$187.42", "+1.2%", "", 1); frame(); pause(100);
  CHECK(uiCard.kind == UI_CARD_FACT && uiHistN == 3, "three cards remembered, the fact is up");
  finger(100, 200, 120, 300, 205);                                   // swipe right
  CHECK(uiCard.on && uiCard.kind == UI_CARD_SCORE, "swipe right shows the earlier card");
  finger(100, 200, 120, 300, 205);
  CHECK(uiCard.kind == UI_CARD_WEATHER, "again: the one before that");
  finger(100, 200, 120, 300, 205);
  CHECK(uiCard.kind == UI_CARD_WEATHER, "at the oldest it stays");
  finger(300, 200, 120, 100, 205);                                   // swipe left
  CHECK(uiCard.kind == UI_CARD_SCORE, "swipe left goes forward");
  finger(205, 150, 60);                                              // dismiss
  CHECK(!uiCard.on, "dismissed");
  pause(300);
  finger(100, 200, 120, 300, 205);
  CHECK(uiCard.on, "a swipe with no card up brings one back");
  // A short drag is not a swipe, and a slow long one is neither.
  int before = uiCard.kind;
  finger(150, 200, 100, 180, 205);
  CHECK(uiCard.kind == before, "a short drag changes nothing");
  // Only the last five are kept.
  for (int i = 0; i < 7; i++) { uiShowFact(now, "N", "1", "", "", 0); uiCard.rows = i; uiRemember(); }
  CHECK(uiHistN == UI_HIST, "only five are kept");

  // A new press (listening) clears the card, as before.
  uiShowWeather(now, "Houston", 72, UI_NONE, "Sunny", UI_ICON_SUN, 80, 65, 0, "");
  uiSetMode(UI_LISTEN);
  CHECK(!uiCard.on, "listening clears the card");

  // The watch's own diagnostic lines (Wi-Fi strength, timings) change every second; that must not count as someone using it,
  // or the idle face never comes (found on the real board: the quiet timer kept restarting).
  static int level = -1;
  uiOut.brightness = [](int l) { level = l; };
  uiClearCard(); uiSetMode(UI_READY);
  uiIdle.have = true; uiIdle.after = 20; uiIdle.dim = true; uiIdle.baseUtc = 1800000000; uiIdle.baseMs = now; uiIdle.off = 0;
  uiSetWords(""); uiSetHeard(""); uiActivity(now);
  for (int sec = 0; sec < 25; sec++) {
    char a[40]; snprintf(a, sizeof(a), "Wi-Fi -%d dBm", 40 + sec);
    uiSetDiag(a, "line two"); pause(1000);
  }
  CHECK(uiIdleOn, "the idle face comes even while the diagnostic lines keep changing");
  for (int sec = 0; sec < 70; sec++) {
    char a[40]; snprintf(a, sizeof(a), "Wi-Fi -%d dBm", 40 + sec % 9);
    uiSetDiag(a, "line two"); pause(1000);
  }
  CHECK(uiDimmed && level == UI_DIM_LEVEL, "it dims a minute after the idle face came");
  uiTouch(now, true, 100, 100); frame(); now += 16; uiTouch(now, false, 100, 100); frame();
  CHECK(!uiIdleOn && !uiDimmed && level == 255, "a touch wakes it and restores the brightness");

  // Raise-to-wake: a raised wrist brightens a dimmed idle face and keeps it (the clock stays), starts the dimming wait again,
  // does nothing to a screen that is already bright, and never turns on a screen that was switched off from the menu.
  for (int sec = 0; sec < 95; sec++) pause(1000);
  CHECK(uiIdleOn && uiDimmed && level == UI_DIM_LEVEL, "(raise) the idle face is up and dimmed again");
  CHECK(uiWantsRaise(), "a dimmed idle face wants a raise");
  int raisesBefore = uiRaises;
  uiRaise(now);
  CHECK(!uiDimmed && uiIdleOn && level == 255 && uiRaises == raisesBefore + 1, "a raise brightens the dimmed idle face and the clock stays");
  CHECK(!uiWantsRaise(), "a bright screen wants nothing");
  level = 99; uiRaise(now);
  CHECK(level == 99 && uiRaises == raisesBefore + 1, "a raise on a bright screen changes nothing");
  for (int sec = 0; sec < 55; sec++) pause(1000);
  CHECK(!uiDimmed, "still bright 55 s after a raise");
  for (int sec = 0; sec < 10; sec++) pause(1000);
  CHECK(uiDimmed && level == UI_DIM_LEVEL, "it dims again a minute after the raise");
  uiScreenOff = true; level = 7;
  CHECK(!uiWantsRaise(), "a screen switched off wants no raise");
  uiRaise(now);
  CHECK(uiScreenOff && level == 7, "a raise never turns on a screen that was switched off");
  uiActivity(now); uiDimmed = false; uiIdleOn = false; pause(100);

  // "Dim after N seconds" (here 5 of quiet, the idle face coming after 20): it dims the moment the idle face is up, a raise brightens it,
  // and it dims again 5 s after that. 0 goes back to the usual minute after the idle face came.
  uiIdle.dimAfter = 5; uiActivity(now);
  for (int sec = 0; sec < 22; sec++) pause(1000);
  CHECK(uiIdleOn && uiDimmed && level == UI_DIM_LEVEL, "with dim-after 5 the idle face comes up dimmed");
  uiRaise(now);
  CHECK(!uiDimmed && uiIdleOn && level == 255, "a raise brightens it");
  for (int sec = 0; sec < 4; sec++) pause(1000);
  CHECK(!uiDimmed, "still bright 4 s later");
  for (int sec = 0; sec < 2; sec++) pause(1000);
  CHECK(uiDimmed, "dimmed again after 5 s of quiet");
  uiIdle.dimAfter = 0; uiActivity(now); uiDimmed = false; uiIdleOn = false; pause(100);
  for (int sec = 0; sec < 40; sec++) pause(1000);
  CHECK(uiIdleOn && !uiDimmed, "with dim-after 0 it keeps the usual minute (idle face up, not dimmed yet)");
  uiActivity(now); uiDimmed = false; uiIdleOn = false; pause(100);

  // Battery saver: the idle face dims after 15 s to a much lower level, goes fully dark 45 s later by itself, and a touch, words or a raise of the wrist wake it.
  uiSaver = true; uiIdle.dimAfter = 0; uiActivity(now); uiDimmed = false; uiIdleOn = false; level = 255; pause(100);
  for (int sec = 0; sec < 22; sec++) pause(1000);                    // the idle face comes after 20 s of quiet
  CHECK(uiIdleOn && !uiDimmed, "(saver) the idle face is up and still bright just after it came");
  for (int sec = 0; sec < 15; sec++) pause(1000);
  CHECK(uiDimmed && level == UI_SAVER_DIM_LEVEL && !uiScreenOff, "(saver) it dims about 15 s after the idle face, to the low level");
  for (int sec = 0; sec < 40; sec++) pause(1000);
  CHECK(uiDimmed && !uiScreenOff && level == UI_SAVER_DIM_LEVEL, "(saver) still dim 40 s later");
  for (int sec = 0; sec < 10; sec++) pause(1000);
  CHECK(uiScreenOff && uiScreenOffAuto && level == 0, "(saver) 45 s after dimming the screen goes dark by itself");
  CHECK(uiWantsRaise(), "(saver) while dark by itself the watch still listens for a raise");
  uiRaise(now);
  CHECK(!uiScreenOff && !uiScreenOffAuto && !uiDimmed && level == 255, "(saver) a raise of the wrist wakes a screen that went dark by itself");
  for (int sec = 0; sec < 70; sec++) pause(1000);
  CHECK(uiScreenOff && uiScreenOffAuto, "(saver) and it goes dark again after the same waits");
  uiTouch(now, true, 100, 100); frame(); now += 16; uiTouch(now, false, 100, 100); frame(); now += 16;
  CHECK(uiScreenOff, "(saver) one touch on a dark screen does nothing (a pocket)");
  for (int i = 0; i < 40; i++) { uiTouch(now, true, 100, 100); frame(); now += 16; }
  uiTouch(now, false, 0, 0); frame(); now += 16;
  CHECK(uiScreenOff && !uiTouchTalk, "(saver) nor does holding it (no talking from a pocket)");
  pause(700);
  finger(100, 100, 60); pause(120); finger(110, 104, 60);
  CHECK(!uiScreenOff && level == 255, "(saver) a double tap wakes it");
  pause(600); uiTouch(now, false, 0, 0);
  for (int sec = 0; sec < 140 && !uiScreenOff; sec++) pause(1000);
  CHECK(uiScreenOff, "(saver) dark again after the waits");
  finger(100, 100, 60); pause(700); finger(100, 100, 60);
  CHECK(uiScreenOff, "(saver) two taps too far apart don't");
  pause(700); finger(100, 100, 60); pause(120); finger(300, 300, 60, 100, 100);
  CHECK(uiScreenOff, "(saver) nor does a tap and a swipe");
  uiWakeDouble = false;
  finger(100, 100, 60);
  CHECK(!uiScreenOff, "(saver) with double tap to wake turned off, one touch wakes it, as before");
  uiWakeDouble = true;
  uiScreenOff = true; uiScreenOffAuto = false; level = 7; uiDimmed = true;
  CHECK(!uiWantsRaise(), "(saver) the menu's Screen off is not woken by a raise");
  uiRaise(now);
  CHECK(uiScreenOff && level == 7, "(saver) a raise never wakes the menu's Screen off");
  uiActivity(now);
  uiSaver = false; uiDimmed = false; uiIdleOn = false; level = 255; pause(100);
  for (int sec = 0; sec < 40; sec++) pause(1000);
  CHECK(uiIdleOn && !uiDimmed && !uiScreenOff, "(saver off) the old timing: nothing dims 20 s after the idle face, and the screen never goes dark by itself");
  uiActivity(now); uiDimmed = false; uiIdleOn = false; pause(100);

  // The diagnostic lines change every second. They must never make the words blink (the whole text area redrawn), shown or not.
  uiOut.brightness = nullptr;
  uiIdle.have = false; uiIdleOn = false; uiClearCard(); uiSetMode(UI_READY); uiSetWords("Hold BOOT to talk"); pause(500);
  for (int shown = 0; shown < 2; shown++) {
    uiShowDiag = shown == 1;
    pause(1000);
    long before = fillsAbove;
    for (int sec = 0; sec < 10; sec++) {
      char a[40]; snprintf(a, sizeof(a), "Wi-Fi -%d dBm", 50 + sec);
      uiSetDiag(a, "line two"); pause(1000);
    }
    CHECK(fillsAbove == before, shown ? "changing diagnostic lines don't redraw the words (shown)" : "changing diagnostic lines don't redraw the words (hidden)");
  }
  uiShowDiag = false;

  // A card stays as long as the idle wait (10 s by default), then the face comes back right away; with the face off it lasts a minute.
  uiIdle.have = true; uiIdle.after = 10; uiIdle.dim = true; uiIdle.baseUtc = 1800000000; uiIdle.baseMs = now; uiIdle.off = 0;
  uiClearCard(); uiSetMode(UI_READY); uiSetWords(""); uiSetHeard(""); uiActivity(now); pause(300);
  uiShowFact(now, "Fact", "1", "", "", 0);
  pause(9000);
  CHECK(uiCard.on && !uiIdleOn, "the card is still up at 9 s");
  pause(1500);
  CHECK(!uiCard.on && uiIdleOn, "at 10 s the card goes and the face is back at once");
  uiActivity(now); uiIdle.after = 0; uiClearCard();
  uiShowFact(now, "Fact", "1", "", "", 0);
  pause(30000);
  CHECK(uiCard.on, "with the face off a card still lasts a minute");
  pause(31000);
  CHECK(!uiCard.on, "and goes after a minute");
  uiIdle.after = 10;

  // The launcher (the PWR button, or a swipe up from the bottom edge): Neddy in the middle, icons round him; tap one.
  static int setKey = -1, setVal = -1, recAsked = 0, actAsked = 0;
  uiOut.setting = [](int k, int v) { setKey = k; setVal = v; };
  uiOut.brightness = [](int l) { level = l; };
  uiOut.record = [](int a) { if (a == UI_REC_START) recAsked++; };
  uiOut.action = [](int a) { actAsked = a; };
  auto icon = [](int i, int *x, int *y) { float fx, fy; uiLauncherPos(i, &fx, &fy); *x = (int)fx; *y = (int)fy; };
  auto arcPoint = [](float deg, int *x, int *y) { *x = (int)(UI_CX + UI_ARC_R * cosf(deg * 0.0174533f)); *y = (int)(uiArcCY() + UI_ARC_R * sinf(deg * 0.0174533f)); };
  int tx, ty;
  uiIdle.have = false; uiIdleOn = false; uiDimmed = false; uiClearCard(); uiSetMode(UI_READY); uiSetWords(""); uiSetHeard(""); uiMotion = true; uiActivity(now); pause(300);
  uiDoublePress = 2;                                               // (no double-press action: a single press acts at once)
  uiPwrPress(now);
  CHECK(uiMenuOn() && uiShl == UI_SHL_HOME, "the PWR button opens the launcher");
  uiPwrPress(now);
  CHECK(!uiCard.on, "the PWR button again closes it");
  uiClearCard(); uiHistN = 0;
  finger(UI_CX, UI_H - 40, 200, UI_CX, UI_H - 180);                // a swipe up from the bottom edge
  CHECK(uiMenuOn(), "a swipe up from the bottom edge opens the launcher");
  finger(UI_CX, UI_CY, 60);
  CHECK(!uiCard.on, "tapping Neddy in the middle closes it");
  // Settings: the sliders icon; one setting a page, swiped sideways.
  uiMenuOpen(now); icon(UI_L_SETTINGS, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiMenuOn() && uiShl == UI_SHL_SET && uiShlPage == UI_PG_BRIGHT, "the sliders icon opens Settings on Brightness");
  setKey = -1; int ax, ay, bx, by;
  uiBright = 100; arcPoint(90, &ax, &ay); arcPoint(100, &bx, &by);
  finger(ax, ay, 300, bx, by);
  CHECK(uiBright == 100 && setKey == -1 && uiShlPage == UI_PG_BRIGHT, "a finger that starts away from the knob doesn't move it");
  arcPoint(30, &ax, &ay); arcPoint(90, &bx, &by);                  // the knob at 100% sits at the arc's right end
  finger(ax, ay, 300, bx, by);
  CHECK(uiBright >= 45 && uiBright <= 55 && setKey == UI_SET_BRIGHT && setVal == uiBright, "dragging along the arc to its bottom sets about half brightness, told once on lifting");
  CHECK(level == uiFullLevel(), "and the screen follows as it moves");
  finger(UI_CX + 100, UI_CY - 60, 200, UI_CX - 100, UI_CY - 60);   // swipe left: the next page
  CHECK(uiShl == UI_SHL_SET && uiShlPage == UI_PG_VOLUME, "a swipe to the left shows the next setting (Volume)");
  uiVolume = 50; arcPoint(90, &ax, &ay); arcPoint(30, &bx, &by);   // the knob at 50% is at the bottom
  finger(ax, ay, 400, bx, by);
  CHECK(uiVolume == 100 && setKey == UI_SET_VOLUME && setVal == 100, "dragging to the end of the arc: volume 100");
  finger(UI_CX - 100, UI_CY - 60, 200, UI_CX + 100, UI_CY - 60);   // swipe right: back
  CHECK(uiShlPage == UI_PG_BRIGHT, "a swipe to the right goes back");
  finger(UI_CX - 100, UI_CY - 60, 200, UI_CX + 100, UI_CY - 60);
  CHECK(uiShlPage == UI_PG_BRIGHT, "and stops at the first page");
  uiShellGo(UI_SHL_SET, UI_PG_DIM); uiIdle.dim = true; uiIdle.dimAfter = 30;
  finger(UI_CX + 150, UI_CY, 60);
  CHECK(uiIdle.dimAfter == 60 && setKey == UI_SET_DIM && setVal == 60, "Dim after: plus goes 30 s -> 1 min");
  for (int i = 0; i < 6; i++) finger(UI_CX - 150, UI_CY, 60);
  CHECK(!uiIdle.dim && setVal == 0, "minus down to Never turns dimming off");
  uiShellGo(UI_SHL_SET, UI_PG_OFF); uiIdle.offAfter = 0;
  finger(UI_CX + 150, UI_CY, 60);
  CHECK(uiIdle.offAfter == 60 && setKey == UI_SET_OFF && setVal == 60, "Screen off after: plus goes Never -> 1 min");
  uiShellGo(UI_SHL_SET, UI_PG_COLOUR); uiAccentIdx = 0;
  finger(UI_CX + 48, UI_CY + 66, 60);
  CHECK(uiAccentIdx == 2 && setKey == UI_SET_ACCENT && setVal == 2, "Colour: tapping the third dot picks green");
  uiAccentIdx = 0;
  uiShellGo(UI_SHL_SET, UI_PG_SAVER); bool was = uiSaver;
  finger(UI_CX, UI_CY + 10, 60);
  CHECK(uiSaver != was && setKey == UI_SET_SAVER && setVal == (uiSaver ? 1 : 0), "Battery saver: a tap on the switch turns it over");
  finger(UI_CX, UI_CY + 10, 60);
  CHECK(uiSaver == was, "and back");
  uiShellGo(UI_SHL_SET, UI_PG_ANIM); uiFpsLevel = 1;
  finger(UI_CX + 120, UI_CY + 66, 60);
  CHECK(uiFpsLevel == 2 && setKey == UI_SET_ANIM && setVal == 2, "Animation: the right-hand choice is Smooth");
  uiShellGo(UI_SHL_SET, UI_PG_DOUBLE); uiDoublePress = 2;
  finger(UI_CX, UI_CY + 66, 60);
  CHECK(uiDoublePress == 1 && setKey == UI_SET_DOUBLE && setVal == 1, "Double press: the middle choice is Talk");
  uiDoublePress = 2;
  // Phone only: with no phone linked a tap says so and leaves it off; with one, it turns on and the server is told.
  uiShellGo(UI_SHL_SET, UI_PG_PHONE); uiPhoneOnly = false; uiPhoneLinked = false; setKey = -1;
  finger(UI_CX, UI_CY + 10, 60);
  CHECK(!uiPhoneOnly && uiPhoneOnlyNoPhone && setKey == -1, "Phone only: no phone linked, so it stays off and says why");
  uiPhoneLinked = true;
  finger(UI_CX, UI_CY + 10, 60);
  CHECK(uiPhoneOnly && !uiPhoneOnlyNoPhone && setKey == UI_SET_PHONE && setVal == 1, "Phone only: a tap turns it on");
  finger(UI_CX, UI_CY + 10, 60);
  CHECK(!uiPhoneOnly && setKey == UI_SET_PHONE && setVal == 0, "Phone only: a second tap turns it off");
  uiPhoneLinked = false;
  finger(UI_CX + 100, UI_CY - 60, 200, UI_CX - 100, UI_CY - 60);
  CHECK(uiShlPage == UI_PG_N - 1, "the last page stays the last");
  uiPwrPress(now);
  CHECK(uiMenuOn() && uiShl == UI_SHL_HOME, "PWR on a settings page goes back to the launcher");
  uiPwrPress(now);
  CHECK(!uiCard.on, "and again closes it");
  // Record: the microphone icon; swipe between the four modes; HOLD the circle a second to start (a tap or PWR never starts one).
  uiRecAvailable = true; uiRecMode = 2; recAsked = 0;
  uiMenuOpen(now); icon(UI_L_RECORD, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiShl == UI_SHL_REC && uiShlPage == 2, "the microphone opens Record on the mode used last (Meeting)");
  finger(UI_CX + 100, UI_CY - 160, 200, UI_CX - 100, UI_CY - 160);
  CHECK(uiShlPage == 3, "a swipe shows Dream");
  finger(UI_CX, uiRecCircleY(), 60);
  CHECK(recAsked == 0 && uiMenuOn() && uiShl == UI_SHL_REC, "a tap on the circle starts nothing (a pocket can't start a recording)");
  CHECK(uiRecHintUntil > 0, "but HOLD TO START lights up, so the tap isn't met with nothing");
  pause(800);
  CHECK(uiRecHintUntil == 0 && uiMenuOn(), "and goes back after a moment");
  finger(UI_CX, uiRecCircleY(), 600);
  CHECK(recAsked == 0 && uiMenuOn(), "nor does letting go after half a second");
  finger(UI_CX, uiRecCircleY(), 1100);
  CHECK(recAsked == 1 && uiRecMode == 3 && !uiCard.on, "holding the circle a full second starts a Dream recording");
  uiMenuOpen(now); icon(UI_L_RECORD, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiShlPage == 3, "Record opens on the mode used last");
  finger(UI_CX - 100, UI_CY - 160, 200, UI_CX + 100, UI_CY - 160); finger(UI_CX - 100, UI_CY - 160, 200, UI_CX + 100, UI_CY - 160);
  CHECK(uiShlPage == 1, "two swipes back show Idea");
  uiPwrPress(now);
  CHECK(recAsked == 1 && uiMenuOn() && uiShl == UI_SHL_HOME, "PWR on the Record page goes back, never starts a recording");
  uiShellGo(UI_SHL_REC, 1); finger(UI_CX + 40, uiRecCircleY() + 20, 1100);
  CHECK(recAsked == 2 && uiRecMode == 1, "holding anywhere on the circle starts an Idea recording");
  uiMenuOpen(now); uiShellGo(UI_SHL_REC, 0);
  finger(UI_CX, uiRecCircleY(), 1100, UI_CX + 20, uiRecCircleY() + 6);
  CHECK(recAsked == 3 && uiRecMode == 0, "a thumb that drifts a little (20 px) while holding still starts it");
  uiMenuOpen(now); uiShellGo(UI_SHL_REC, 2);
  finger(UI_CX + 100, uiRecCircleY(), 1100, UI_CX - 100, uiRecCircleY());
  CHECK(recAsked == 3 && uiShlPage == 3, "a slow swipe that starts on the circle turns the page, it doesn't start a recording");
  uiRecAvailable = false; recAsked = 0;
  uiMenuOpen(now); icon(UI_L_RECORD, &tx, &ty); finger(tx, ty, 60); finger(UI_CX, uiRecCircleY(), 60);
  CHECK(recAsked == 0, "without recording storage nothing starts");
  uiClearCard();
  // A double press of PWR: the chosen action; a single press waits to see whether a second comes.
  uiRecAvailable = true; uiDoublePress = 0; recAsked = 0; uiRecMode = 0;
  uiPwrPress(now); now += 150; uiPwrPress(now); pause(500);
  CHECK(recAsked == 1 && !uiMenuOn(), "two quick presses start a recording in the mode used last");
  uiPwrPress(now); pause(200);
  CHECK(!uiMenuOn(), "one press waits a moment");
  pause(300);
  CHECK(uiMenuOn() && recAsked == 1, "then opens the launcher");
  uiClearCard(); uiDoublePress = 1;
  uiPwrPress(now); now += 150; uiPwrPress(now); pause(50);
  CHECK(uiTouchTalk, "with Talk chosen, two quick presses start hands-free talk");
  finger(UI_CX, 60, 60); uiTouchTalkEnded();
  uiDoublePress = 2; uiRecAvailable = false; uiClearCard();
  // Info: the battery at the top and the i icon both open it; pages up and down; Restart on the last.
  uiMenuOpen(now); icon(UI_L_INFO, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiShl == UI_SHL_INFO && uiShlPage == 0, "the i icon opens Info");
  uiClearCard(); uiMenuOpen(now); icon(UI_L_BATTERY, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiShl == UI_SHL_INFO && uiShlPage == 0, "the battery at the top opens Info too");
  finger(UI_CX, UI_CY + 100, 200, UI_CX, UI_CY - 60);
  CHECK(uiShlPage == 1, "a swipe up shows the next Info page");
  finger(UI_CX, UI_CY + 100, 200, UI_CX, UI_CY - 60);
  CHECK(uiShlPage == UI_INFO_WIFI, "the third Info page is Wi-Fi");
  actAsked = 0; finger(UI_CX, UI_CY - 20, 60);
  CHECK(actAsked == 0 && uiMenuOn(), "a tap away from Add Wi-Fi does nothing");
  finger(UI_CX + 100, UI_CY + UI_ADDWIFI_DY, 60);
  CHECK(actAsked == UI_ACT_ADDWIFI && !uiMenuOn(), "a tap on Add Wi-Fi (even near its edge) opens the Wi-Fi setup");
  uiMenuOpen(now); uiShellGo(UI_SHL_INFO, UI_INFO_WIFI); actAsked = 0;
  finger(UI_CX, UI_CY + UI_ADDWIFI_DY, 200, UI_CX, UI_CY - 60);
  CHECK(uiShlPage == UI_INFO_PHONE && actAsked == 0, "a swipe up that starts on Add Wi-Fi turns the page instead (to Phone)");
  actAsked = 0; finger(UI_CX + 100, UI_CY + UI_ADDWIFI_DY, 60);
  CHECK(actAsked == 0 && uiMenuOn() && uiShlPage == UI_INFO_PHONE, "the Phone page has no button (a phone is linked in the Neddy app): a tap does nothing");
  finger(UI_CX, UI_CY + UI_ADDWIFI_DY, 200, UI_CX, UI_CY - 60);
  CHECK(uiShlPage == UI_INFO_ACTIONS && actAsked == 0, "a swipe up on the Phone page turns to Actions");
  actAsked = 0; finger(UI_CX, UI_RESTART_Y, 60);
  CHECK(uiShlPage == UI_INFO_ACTIONS && actAsked == 0, "a tap on Restart does nothing (it's a hold)");
  finger(UI_CX, UI_RESTART_Y, 500);
  CHECK(actAsked == 0, "let go after half a second: still nothing");
  finger(UI_CX, UI_RESTART_Y, 1100);
  CHECK(uiShlPage == UI_INFO_ACTIONS && actAsked == UI_ACT_RESTART, "holding Restart a full second asks the watch to restart");
  uiClearCard(); uiMenuOpen(now); uiShellGo(UI_SHL_INFO, UI_INFO_ACTIONS); actAsked = 0;
  finger(UI_CX, UI_POWEROFF_Y, 60);
  CHECK(actAsked == 0, "a tap on Turn off does nothing");
  finger(UI_CX, UI_POWEROFF_Y, 1100);
  CHECK(actAsked == 0, "Turn off held one second: still nothing (it takes two)");
  finger(UI_CX, UI_POWEROFF_Y, 2100);
  CHECK(actAsked == UI_ACT_POWEROFF, "holding Turn off two full seconds turns the watch off");
  uiClearCard(); uiMenuOpen(now); uiShellGo(UI_SHL_INFO, UI_INFO_ACTIONS); actAsked = 0;
  finger(UI_CX, (UI_RESTART_Y + UI_POWEROFF_Y) / 2, 2100);
  CHECK(actAsked == 0, "a hold between the two buttons does nothing");
  finger(UI_CX, UI_POWEROFF_Y, 2100, UI_CX, UI_POWEROFF_Y - 200);
  CHECK(actAsked == 0, "a swipe that starts on Turn off doesn't turn it off");
  uiClearCard();
  // Without Wi-Fi: the line says so, the menu mark stays (talking doesn't), and the idle face still comes.
  {
    uiIdle.have = true; uiIdle.after = 10; uiIdle.baseUtc = 1800000000; uiIdle.baseMs = now;
    uiSetNet(UI_NET_NONE); uiSetMode(UI_LINK); pause(100);
    CHECK(!strcmp(uiModeLabel(), "No Wi-Fi"), "no Wi-Fi: the line under him says so");
#if NEDDY_ROUND
    int sm, bg; uiMarksFor(&sm, &bg);
    CHECK(sm == UI_MK_NONE && bg == UI_MK_MENU, "no Wi-Fi: MENU at the big button, no TALK mark");
#endif
    pause(11000);
    CHECK(uiIdleOn, "no Wi-Fi: the idle face comes after the quiet wait, as usual");
    uiActivity(now);
    uiSetNet(UI_NET_LOOKING);
    CHECK(!strcmp(uiModeLabel(), "Looking for Wi-Fi..."), "looking: the line says so");
    pause(11000);
    CHECK(!uiIdleOn, "while it looks for Wi-Fi the face waits");
    uiSetNet(UI_NET_OK);
    CHECK(!strcmp(uiModeLabel(), "Connecting to Neddy..."), "Wi-Fi back: connecting, as before");
    uiSetMode(UI_READY);
  }
  // The Watch face icon opens the picker on the face in use; a sideways swipe shows the next or the one before; a tap chooses it (the
  // server is told) and the face shows at once; the big button leaves without changing anything.
  uiIdle.have = true; uiIdle.after = 10; uiIdle.baseUtc = 1800000000; uiIdle.baseMs = now; uiSetMode(UI_READY); uiFace = 0; setKey = -1;
  uiMenuOpen(now); icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiMenuOn() && uiShl == UI_SHL_FACE && uiShlPage == 0, "the clock icon opens the face picker on the face in use");
  CHECK(setKey == -1 && uiFace == 0, "opening it changes nothing yet");
  finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY);
  CHECK(uiShl == UI_SHL_FACE && uiShlPage == 1, "a swipe to the left shows the next face (Analog)");
  finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY); finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY);
  CHECK(uiShlPage == 3, "two more swipes reach the Neddy face");
  finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY);
  CHECK(uiShlPage == 3, "it stops at the last face");
  finger(UI_CX - 120, UI_CY, 200, UI_CX + 120, UI_CY);
  CHECK(uiShlPage == 2 && uiFace == 0 && setKey == -1, "a swipe to the right goes back one, still without choosing");
  uiPwrPress(now); pause(50);
  CHECK(uiMenuOn() && uiShl == UI_SHL_HOME && uiFace == 0 && setKey == -1, "the big button goes back to the launcher without changing the face");
  icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60);
  for (int i = 0; i < 3; i++) finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY);
  // A quick flick straight after a swipe, seen down only once (the chip read while the face was being drawn), is not a tap.
  uiTouch(now, true, UI_CX + 40, UI_CY); frame(); now += 16; uiTouch(now, false, 0, 0); frame(); now += 16;
  CHECK(uiFace == 0 && setKey == -1 && uiShl == UI_SHL_FACE, "a one-sample flick doesn't choose a face");
  finger(UI_CX, UI_CY - 40, 60);
  CHECK(uiFace == 0 && setKey == -1 && uiShl == UI_SHL_FACE, "a tap within a moment of a page turn (a second quick swipe) doesn't choose");
  pause(400);
#if NEDDY_ROUND
  finger(UI_CX + 165, UI_CY - 140, 60);                                   // on the BACK mark, by the big button
  CHECK(uiFace == 0 && setKey == -1 && uiShl == UI_SHL_FACE, "a tap on the rim (the BACK mark) doesn't choose");
  pause(400);
#endif
  finger(UI_CX, UI_CY - 40, 60);
  CHECK(uiFace == 3 && setKey == UI_SET_FACE && setVal == 3, "a tap chooses the face showing (Neddy) and tells the server");
  CHECK(!uiMenuOn() && uiIdleOn, "the picker closes and the chosen face shows at once");
  uiActivity(now);
  uiMenuOpen(now); icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiShl == UI_SHL_FACE && uiShlPage == 3, "next time the picker opens on the face in use");
  for (int i = 0; i < 3; i++) finger(UI_CX - 120, UI_CY, 200, UI_CX + 120, UI_CY);
  pause(400); finger(UI_CX, UI_CY, 60);
  CHECK(uiFace == 0 && setVal == 0, "and back to Info the same way");
  uiActivity(now); uiClearCard();
  // A choice always gets an answer: with the idle screen off, a card says when the face shows; while busy, its name, then the face.
  uiIdle.after = 0;
  uiMenuOpen(now); icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60); finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY); pause(400);
  finger(UI_CX, UI_CY, 60);
  CHECK(uiFace == 1 && uiCard.on && uiCard.kind == UI_CARD_FACT && !strcmp(uiCard.sub, "It shows when the idle screen is on"), "idle screen off: a card says so");
  uiClearCard(); uiIdle.after = 10; uiSetMode(UI_LINK); uiSetNet(UI_NET_OK);
  uiMenuOpen(now); icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60); finger(UI_CX + 120, UI_CY, 200, UI_CX - 120, UI_CY); pause(400);
  finger(UI_CX, UI_CY, 60);
  CHECK(uiFace == 2 && uiCard.on && uiCard.thenFace && !strcmp(uiCard.sky, "NEON"), "while busy: the face's name, the face after");
  uiSetMode(UI_READY); pause(1500);
  CHECK(!uiCard.on && uiIdleOn && uiFace == 2, "then the face itself");
  // The arrows beside the name turn the page (nothing at the ends); the words under the name choose, on the round watch too.
  uiClearCard(); uiActivity(now); uiFace = 0; setKey = -1;
  uiMenuOpen(now); icon(UI_L_FACE, &tx, &ty); finger(tx, ty, 60);
  { const int by = UI_H - UI_FACE_BAND - (NEDDY_ROUND ? 6 : 0), ay = by + 8 + NFONT_MID.h / 2;
    finger(UI_CX + 110, ay, 60);
    CHECK(uiShl == UI_SHL_FACE && uiShlPage == 1 && setKey == -1, "a tap on the > arrow shows the next face without choosing");
    finger(UI_CX - 110, ay, 60);
    CHECK(uiShlPage == 0 && setKey == -1, "a tap on the < arrow goes back one");
    finger(UI_CX - 110, ay, 60);
    CHECK(uiShlPage == 0 && setKey == -1 && uiShl == UI_SHL_FACE, "at the first face a tap where < would be does nothing");
    for (int i = 0; i < 3; i++) finger(UI_CX + 110, ay, 60);
    finger(UI_CX + 110, ay, 60);
    CHECK(uiShlPage == 3 && setKey == -1 && uiShl == UI_SHL_FACE, "at the last face a tap where > would be does nothing (it doesn't choose)");
    pause(400);
    finger(UI_CX + 75, by + 8 + NFONT_MID.h + 4 + 6, 60);
    CHECK(uiFace == 3 && setKey == UI_SET_FACE, "a tap on the edge of TAP TO CHOOSE (wider than a short name) chooses, it doesn't turn"); }
  uiFace = 0; uiActivity(now); uiClearCard();
  CHECK(uiFaceFromFact(3) == 3 && uiFaceFromFact(9) == 3 && uiFaceFromFact(-1) == 0, "a face from the server keeps the Neddy face (3) and stays in range");
  uiFace = 0; uiActivity(now); uiClearCard();
  // The sun shows today's weather from the face's facts (or says to ask).
  uiIdle.haveW = true; uiIdle.wt = 71; uiIdle.wi = UI_ICON_SUN; strcpy(uiIdle.ws, "Sunny");
  uiMenuOpen(now); icon(UI_L_WEATHER, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiCard.on && uiCard.kind == UI_CARD_WEATHER && uiCard.temp == 71, "the sun shows today's weather card");
  uiClearCard(); uiIdle.haveW = false;
  uiMenuOpen(now); finger(tx, ty, 60);
  CHECK(uiCard.on && uiCard.kind == UI_CARD_FACT, "with no weather yet it says to ask");
  uiClearCard();
  // The calendar shows the next meeting from the face's facts (or says to ask).
  uiIdle.haveM = false; uiIdle.mc = 0;
  uiMenuOpen(now); icon(UI_L_MEETING, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiCard.on && uiCard.kind == UI_CARD_FACT && !strcmp(uiCard.place, "Next meeting"), "the calendar shows the next meeting (here: ask me)");
  uiClearCard();
  // Screen off: dark at once; a touch wakes it at the person's brightness.
  uiBright = 70;
  uiMenuOpen(now); icon(UI_L_OFF, &tx, &ty); finger(tx, ty, 60);
  CHECK(!uiCard.on && !uiScreenOff, "Screen off first says so (and how to wake it) for a second");
  pause(1100);
  CHECK(uiScreenOff && level == 0, "then the screen goes dark");
  finger(UI_CX, UI_CY, 60); pause(120); finger(UI_CX, UI_CY, 60);
  CHECK(!uiScreenOff && level == uiFullLevel() && level < 255, "a double tap wakes it at the chosen brightness (70%)");
  uiBright = 100;
  // The BOOT button: a quarter-second hold talks, a tap doesn't, a double-click opens the launcher (not while recording).
  uiClearCard();
  auto boot = [](uint32_t ms) { bool talked = false; for (uint32_t t = 0; t <= ms; t += 16) { talked |= uiBoot(now, true); frame(); now += 16; } uiBoot(now, false); frame(); now += 16; return talked; };
  CHECK(!boot(120), "a short press of BOOT doesn't talk");
  pause(500);
  CHECK(!uiMenuOn(), "and one press on its own opens nothing");
  CHECK(boot(400), "holding BOOT a little talks");
  pause(500);
  boot(80); now += 100; boot(80);
  CHECK(uiMenuOn() && uiShl == UI_SHL_HOME, "a double-click of BOOT opens the launcher");
  boot(80); now += 100; boot(80);
  CHECK(!uiCard.on, "and again closes it");
  pause(500);
  boot(80); pause(600); boot(80);
  CHECK(!uiMenuOn(), "two presses far apart are two single presses");
  pause(500);
  // The flashlight (owner, 2026-12-08): the menu's flashlight icon makes the screen white at full brightness; a tap or either
  // button turns it off (and does nothing else); it turns itself off after 5 minutes; a heads-up waits until it's off.
  uiBright = 70;
  uiClearCard(); uiMenuOpen(now); icon(UI_L_TORCH, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiTorch.on && !uiCard.on && level == 255, "the flashlight icon: on, menu closed, full brightness");
  CHECK(fb[UI_CY * UI_W + UI_CX] == uiRgb(255, 255, 255) && fb[10 * UI_W + UI_CX] == uiRgb(255, 255, 255), "the whole screen is white");
  pause(UI_TORCH_MS - 60000);
  CHECK(uiTorch.on && !uiIdleOn && !uiScreenOff && level == 255, "it stays on and bright: no clock face, dimming or screen-off meanwhile");
  uiShowNotice(now, "n-torch", "A heads-up", "While the light is on", false);
  pause(200);
  CHECK(uiTorch.on && !(uiCard.on && uiCard.kind == UI_CARD_NOTICE), "a heads-up waits while the flashlight is on");
  finger(UI_CX, UI_CY, 60);
  CHECK(!uiTorch.on && level == uiFullLevel() && level < 255, "a tap turns it off, back to their brightness");
  pause(200);
  CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "and then the heads-up shows");
  uiNoticeClear("n-torch"); uiClearCard(); pause(200);
  uiMenuOpen(now); icon(UI_L_TORCH, &tx, &ty); finger(tx, ty, 60);
  CHECK(uiTorch.on, "on again");
  CHECK(!boot(400) && !uiTorch.on, "the small button turns it off, and that press doesn't talk");
  pause(500);
  CHECK(!uiMenuOn(), "nor open anything");
  uiMenuOpen(now); icon(UI_L_TORCH, &tx, &ty); finger(tx, ty, 60);
  uiPwrPress(now); pause(600);
  CHECK(!uiTorch.on && !uiMenuOn(), "the big button turns it off, and doesn't open the menu");
  uiMenuOpen(now); icon(UI_L_TORCH, &tx, &ty); finger(tx, ty, 60);
  pause(UI_TORCH_MS + 500);
  CHECK(!uiTorch.on, "after 5 minutes it turns itself off");
  uiTorchOn(now); pause(100);
  for (int i = 0; i < UI_W * UI_H; i++) fb[i] = 0;
  uiAll = true; pause(100);
  CHECK(fb[UI_CY * UI_W + UI_CX] == uiRgb(255, 255, 255), "drawn over (a problem screen): it puts itself back");
  uiTorchOff(now); pause(100);
  uiTorchOn(now); pause(100);
  CHECK(uiTorch.on, "it can be turned on directly (by voice)");
  uiTorchOff(now); pause(100);
  CHECK(!uiTorch.on, "and off");
  uiBright = 100; uiClearCard(); pause(300);
  // Holding Neddy in the launcher talks, as on his own screen.
  uiClearCard(); uiMenuOpen(now);
  for (int i = 0; i < 40; i++) { uiTouch(now, true, UI_CX, UI_CY); frame(); now += 16; }
  CHECK(uiTouchTalk && !uiMenuOn(), "holding Neddy in the launcher talks (and the launcher steps aside)");
  uiTouch(now, false, 0, 0); frame(); now += 16;
  CHECK(!uiTouchTalk, "letting go stops");
  uiMenuOpen(now);
  pause(19000);
  CHECK(uiCard.on, "the launcher is still there at 19 s");
  pause(1500);
  CHECK(!uiCard.on, "and goes after 20 s of quiet");
  uiIdle.have = false; uiIdleOn = false;
  // The animation level sets how often Neddy is drawn (the test loop runs about 60 times a second).
  uiClearCard(); uiIdle.have = false; uiMotion = true; uiNextBlink = 999999; uiNextGlance = 999999;
  for (int lv = 0; lv < 3; lv++) {
    uiFpsLevel = lv; pause(2200);
    int f = uiFpsNow;
    if (lv == 0) CHECK(f >= 5 && f <= 9, "saver draws about 8 frames a second");
    if (lv == 1) CHECK(f >= 13 && f <= 17, "normal draws about 16 frames a second");
    if (lv == 2) CHECK(f >= 19, "smooth draws more");
  }
  uiFpsLevel = 1;

  // Looking something up: the book and flames show while a look-up runs, and stop when the server says so, when he is spoken to, or after 45 s.
  uiClearCard(); uiIdle.have = false; uiSetMode(UI_THINK); uiMotion = false; uiActivity(now); pause(300);
  uiLookup(now, true);
  long fillsBefore = fillsAbove; pause(1000);
  CHECK(uiLookupOn && fillsBefore >= 0, "the look-up starts");
  uiSetMode(UI_SPEAK); pause(100);
  CHECK(uiLookupOn, "it carries on while he says 'let me check' (speaking doesn't end it)");
  uiSetMode(UI_THINK); pause(500);
  CHECK(uiLookupOn, "and when he goes back to thinking");
  uiLookup(now, false); pause(100);
  CHECK(!uiLookupOn, "it stops when the server says the look-up is over");
  uiLookup(now, true); uiSetMode(UI_LISTEN); pause(100);
  CHECK(!uiLookupOn, "or when he is spoken to again");
  uiSetMode(UI_THINK); uiLookup(now, true); pause(46000);
  CHECK(!uiLookupOn, "and after 45 s whatever happens");
  uiSetMode(UI_READY); uiMotion = true;

  // Recording: the Record tile asks to start; the recording screen shows the time and a Stop; it dims, wakes, and the info screen has a button.
  static int recWhat = 0;
  uiOut.record = [](int a) { recWhat = a; };
  uiOut.brightness = [](int l) { level = l; };
  uiIdle.have = true; uiIdle.after = 10; uiClearCard(); uiSetMode(UI_READY); uiActivity(now); pause(300);
  uiRecAvailable = true;
  uiMenuOpen(now); icon(UI_L_RECORD, &tx, &ty); finger(tx, ty, 60); finger(UI_CX, uiRecCircleY(), 1100);
  CHECK(recWhat == UI_REC_START && !uiCard.on, "Record asks the sketch to start recording");
  uiRecRun(now, 1, 6000, 3); pause(100);
  CHECK(uiRec.state == UI_RECS_RUN, "the recording screen is up");
  pause(12000);
  CHECK(!uiIdleOn && !uiCard.on, "while recording the idle face never comes");
  CHECK(!uiRec.dimmed, "it is not dimmed yet at 12 s");
  uiRecRun(now, 14, 5990, 3);
  pause(9000);
  CHECK(uiRec.dimmed && level == 40, "the screen dims after 20 s without a touch");
  recWhat = 0;
  finger(UI_CX, uiStopY(), 60);
  CHECK(!uiRec.dimmed && level == uiFullLevel() && recWhat == 0, "the touch that wakes the screen only wakes it (it doesn't stop the recording)");
  pause(21000);
  CHECK(uiRec.dimmed && level == 40 && uiWantsRaise(), "(raise) the recording screen dims again and wants a raise");
  recWhat = 0; uiRaise(now);
  CHECK(!uiRec.dimmed && level == uiFullLevel() && uiRec.state == UI_RECS_RUN && recWhat == 0, "a raise brightens the recording screen and the recording carries on");
  finger(UI_CX, uiStopY(), 60);
  CHECK(recWhat == 0, "a quick tap on Stop doesn't stop (a pocket can't end a recording)");
  finger(UI_CX, uiStopY(), 400);
  CHECK(recWhat == 0, "nor does letting go half way");
  finger(UI_CX, uiStopY(), 900);
  CHECK(recWhat == UI_REC_STOP, "holding Stop asks to stop");
  recWhat = 0; finger(UI_CX, UI_CY - 160, 60);
  CHECK(recWhat == 0, "a tap anywhere else does nothing");
  uiRecInfo(now, "Saved on the watch", "42 min", "Sending to your phone...", 60, "");
  pause(100);
  CHECK(uiRec.state == UI_RECS_INFO && uiRec.pct == 60, "the sending screen shows its progress");
  uiRecInfo(now, "Not sent", "", "No Wi-Fi. It will send later.", -1, "OK");
  pause(100); recWhat = 0; finger(UI_CX, uiRecBtnY(), 60);
  CHECK(recWhat == UI_REC_OK, "its button answers OK");
  uiRecInfo(now, "A recording is waiting", "1 minute", "Send it before a new one", -1, "Send now", UI_REC_RETRY);
  pause(100); recWhat = 0; finger(UI_CX, uiRecBtnY(), 60);
  CHECK(recWhat == UI_REC_RETRY, "Send now asks to send (not just close)");
  uiRecInfo(now, "Couldn't send (it's safe)", "", "No answer", -1, "Try again", UI_REC_RETRY);
  pause(100); recWhat = 0; finger(UI_CX, uiRecBtnY(), 60);
  CHECK(recWhat == UI_REC_RETRY, "Try again asks to send again");
  uiRecEnd(); pause(100);
  CHECK(uiRec.state == UI_RECS_OFF && !uiScreenOff, "ending the recorder gives the screen back");
  uiRecAvailable = false; uiIdle.have = false;

  {
    // One press of the big button, reported twice (its pin and the power chip's own note): counted once, so it opens the menu and never
    // reads as a double press (which starts a recording). Owner, 2026-11-28: "pressing the big button still starts recording immediately".
    static int starts = 0;
    uiOut.record = [](int a) { if (a == UI_REC_START) starts++; };
    auto press = [](uint32_t ms, int src) { if (uiPwrAccept(ms, src)) uiPwrPress(ms); };
    uiPwrPinSeen = false; uiPwrLastSrc = -1; uiPwrLastAt = 0; uiPwrFirst = 0;
    uiClearCard(); uiRec.state = UI_RECS_OFF; uiRecAvailable = true; uiDoublePress = 0;
    int before = starts;
    uint32_t t = 900000;
    press(t, UI_PWR_CHIP); press(t + 60, UI_PWR_PIN);                // the chip's note first, then the pin: one press
    uiPwrTick(t + 500);
    CHECK(uiMenuOn() && starts == before, "one big-button press reported twice opens the menu and starts no recording");
    uiClearCard();
    t += 5000;
    press(t, UI_PWR_PIN); press(t + 80, UI_PWR_CHIP);                // the pin first: from now on the pin is the only source
    uiPwrTick(t + 500);
    CHECK(uiMenuOn() && starts == before, "pin first, then the chip's note: still one press");
    uiClearCard();
    t += 5000;
    press(t, UI_PWR_PIN); press(t + 40, UI_PWR_CHIP); press(t + 220, UI_PWR_PIN); press(t + 260, UI_PWR_CHIP);   // two real presses, each reported twice
    CHECK(starts == before + 1, "a real double press still starts a recording (once)");
    uiRecEnd(); uiClearCard();
    // A board whose button reaches only the power chip: its notes are the presses.
    uiPwrPinSeen = false; uiPwrLastSrc = -1; uiPwrFirst = 0; uiDoublePress = 2;
    t += 5000;
    press(t, UI_PWR_CHIP);
    CHECK(uiMenuOn(), "on a board where only the power chip sees the button, its note opens the menu");
    uiClearCard(); uiDoublePress = 0;
  }
  // ---- Heads-ups on the wrist: a notice card. Tap it: cleared. Later / Not useful: the buttons at its foot. Hold it: ask about it.
  {
    static char gotId[16]; static int gotAction = -1;
    uiOut.notice = [](const char *id, int a) { strncpy(gotId, id, sizeof(gotId) - 1); gotAction = a; };
    uiClearCard(); uiSetMode(UI_READY); uiIdleOn = false; uiScreenOff = false; uiTouchTalk = false; uiTchLatched = false; pause(200);
    uiShowNotice(now, "abc123", "Time to leave for SFO", "It's 45 minutes away with traffic.", true);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "a notice shows at once when nothing else is up");
    finger(UI_NB_LATER_X, UI_NB_SCREEN_Y, 60);
    CHECK(gotAction == -1 && uiNotice.on, "a tap in its first 600 ms is ignored (the card slid in under the finger)");
    pause(700);
    frame();
    {   // The touch areas are where the buttons are drawn (a round card is drawn on a shifted canvas: easy to get wrong).
      auto px = [](int x, int y) { return fb[y * UI_W + x]; };
      uint16_t bg = px(UI_NB_LATER_X, UI_NB_SCREEN_Y - UI_NB_HH - 14);
      int drawnL = 0, drawnR = 0;
      for (int dx = -50; dx <= 50; dx += 10) {
        if (px(UI_NB_LATER_X + dx, UI_NB_SCREEN_Y + 12) != bg) drawnL++;
        if (px(UI_NB_NOTUSEFUL_X + dx, UI_NB_SCREEN_Y + 12) != bg) drawnR++;
      }
      CHECK(drawnL == 11 && drawnR == 11, "the Later and Not useful buttons are drawn where they are touched");
#if NEDDY_ROUND
      float r = UI_W / 2.0f;
      float ex = UI_NB_NOTUSEFUL_X + UI_NB_HW - r, ey = UI_NB_SCREEN_Y + UI_NB_HH - r;
      CHECK(ex * ex + ey * ey < (r - 10) * (r - 10), "the buttons sit inside the round screen");
#endif
    }
    finger(UI_NB_LATER_X, UI_NB_SCREEN_Y, 60);
    CHECK(gotAction == UI_NOTICE_LATER && strcmp(gotId, "abc123") == 0 && !uiCard.on && !uiNotice.on, "Later: told, and the card goes");
    uiShowNotice(now, "n2", "Receipt?", "Add the lunch receipt.", false); pause(700);
    finger(UI_NB_NOTUSEFUL_X, UI_NB_SCREEN_Y, 60);
    CHECK(gotAction == UI_NOTICE_NOT_USEFUL && strcmp(gotId, "n2") == 0, "Not useful: the right-hand button");
    uiShowNotice(now, "n3", "Overlap at 3", "Two meetings at 3 PM.", false); pause(700);
    finger(UI_CX, NEDDY_ROUND ? 140 : 120, 60);
    CHECK(gotAction == UI_NOTICE_DISMISS && strcmp(gotId, "n3") == 0 && !uiCard.on, "a tap on the card clears it");
    // Hold to ask: talking (the card makes way), then it comes back when the conversation ends.
    gotAction = -1;
    uiShowNotice(now, "n4", "Promise due", "You said you'd send the deck by 5.", false); pause(700);
    uiTouch(now, true, UI_CX, NEDDY_ROUND ? 140 : 120); frame(); now += 16;
    for (int i = 0; i < 40; i++) { uiTouch(now, true, UI_CX, NEDDY_ROUND ? 140 : 120); frame(); now += 16; }
    CHECK(uiTouchTalk, "holding the card talks (to ask about it)");
    uiSetMode(UI_LISTEN); frame();
    uiTouch(now, false, 0, 0); frame(); now += 16;
    CHECK(!uiTouchTalk && gotAction == -1, "letting go: talking stops, and the notice isn't answered");
    uiSetMode(UI_THINK); frame(); uiSetMode(UI_SPEAK); frame(); uiSetMode(UI_READY); pause(100);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "after the conversation the notice is back");
    // It gives way to the idle face like any card, and comes back when the watch is woken.
    uiIdle.have = true; uiIdle.after = 10;
    pause(12000);
    CHECK(!uiCard.on && uiIdleOn, "unanswered, it gives way to the idle face (so the screen can dim and sleep)");
    finger(UI_CX, UI_CY, 60);
    pause(100);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "waking the watch brings it back");
    // Taken back by the server (answered on another watch).
    uiNoticeClear("n4");
    CHECK(!uiCard.on && !uiNotice.on, "cleared from the server: gone");
    // A swipe on a notice doesn't flip to an old card.
    uiShowNotice(now, "n5", "Gap", "No break between meetings.", false); pause(700);
    finger(UI_CX + 100, UI_CY - 60, 200, UI_CX - 100, UI_CY - 60);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "a swipe leaves the notice where it is");
    uiNoticeAct(UI_NOTICE_DISMISS);
    // Between the two buttons: nothing happens (a near miss mustn't clear it or pick the other one).
    gotAction = -1;
    uiShowNotice(now, "n6", "Leave at 5", "Traffic is heavy.", false); pause(700);
    CHECK(UI_NB_NOTUSEFUL_X - UI_NB_HW - (UI_NB_LATER_X + UI_NB_HW) >= 24, "24 px or more between the two buttons");
    finger((UI_NB_LATER_X + UI_NB_NOTUSEFUL_X) / 2, UI_NB_SCREEN_Y, 60);
    CHECK(gotAction == -1 && uiCard.on && uiNotice.on, "a tap between the buttons does nothing");
    uiNoticeAct(UI_NOTICE_DISMISS);
    // No Later when it wouldn't come back: that button is Got it (clears it), never Not useful alone.
    gotAction = -1;
    uiShowNotice(now, "n7", "Boarding soon", "Gate 42.", true, "Neddy", false); pause(700);
    frame();
    {
      auto px = [](int x, int y) { return fb[y * UI_W + x]; };
      uint16_t bg = px(UI_NB_LATER_X, UI_NB_SCREEN_Y - UI_NB_HH - 14);
      CHECK(px(UI_NB_LATER_X - 40, UI_NB_SCREEN_Y + 12) != bg && px(UI_NB_NOTUSEFUL_X - 40, UI_NB_SCREEN_Y + 12) != bg, "both buttons drawn");
    }
    finger(UI_NB_LATER_X, UI_NB_SCREEN_Y, 60);
    CHECK(gotAction == UI_NOTICE_DISMISS && strcmp(gotId, "n7") == 0 && !uiNotice.on, "Got it clears it (it isn't Later)");
    // The server names the current notice on every connection: any other one here goes (it was answered elsewhere, or expired, while asleep).
    uiShowNotice(now, "s1", "Old", "From yesterday.", false); pause(700);
    uiNoticeSync("s1");
    CHECK(uiNotice.on, "sync naming this notice: it stays");
    uiNoticeSync("s9");
    CHECK(!uiNotice.on && !uiCard.on, "sync naming another: this one goes");
    uiShowNotice(now, "s2", "Old", "From yesterday.", false); pause(700);
    uiNoticeSync("");
    CHECK(!uiNotice.on && !uiCard.on, "sync naming none: it goes");
    // It goes by itself when its time is up, even with no connection.
    uiShowNotice(now, "t1", "Leave now", "For the 6:40 flight.", true, "Neddy", true, 30); pause(700);
    pause(20000);
    CHECK(uiNotice.on, "still there before its time is up");
    pause(11000);
    CHECK(!uiNotice.on && !uiCard.on, "gone when its time is up");
    // The menu over a notice: closing the menu brings the notice back.
    uiShowNotice(now, "m1", "Receipt?", "Add the lunch receipt.", false); pause(700);
    uiMenuOpen(now);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_MENU, "the menu opens over the notice");
    uiClearCard(); pause(100);
    CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "closing the menu brings the notice back");
    uiNoticeAct(UI_NOTICE_DISMISS);
    // Knocking again (on paper): a new heads-up is brought with three knocks; while it's unanswered he knocks again each time the
    // watch is woken, up to 3 times; and once 30 s after it came if the screen is still on (never a dark one).
    {
      void (*keepPeek)(int, int) = uiOut.peek;
      uiOut.peek = [](int, int) {};
      const int keepFps = uiFpsLevel; uiFpsLevel = 2;
      auto played = []() { bool was = uiNoticeIntro; uiNoticeIntro = false; return was; };   // what the sketch does: plays it, then clears it
      uiIdle.have = true; uiIdle.after = 10; uiIdle.offAfter = 0;
      uiShowNotice(now, "k1", "Leave at 5", "Traffic is heavy.", false);
      CHECK(uiNoticeIntro && !uiNoticeAgain, "a new heads-up on paper: Neddy brings it (its arrival, not a knock again)");
      played(); pause(700);
      pause(12000);
      CHECK(!uiCard.on && uiIdleOn, "unanswered: the clock face comes back");
      int knocks = 0;
      uiNoticeNudged = true;                                         // (the 30 s knock is tested below)
      for (int i = 0; i < 4; i++) {
        finger(UI_CX, UI_CY, 60); pause(50);
        CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE, "waking brings the card back");
        const bool again = uiNoticeAgain;
        if (played()) { CHECK(again, "it's a knock again"); knocks++; }
        uiNoticeAgain = false;
        pause(12000);
      }
      CHECK(knocks == 3, "he knocks again on the first three wakes, not the fourth");
      uiNoticeAct(UI_NOTICE_DISMISS);
      // The same heads-up sent again (Neddy reconnecting) wakes the screen, but that isn't them looking: no knock again for it.
      uiShowNotice(now, "k2", "Receipt?", "Add the lunch receipt.", false); played(); pause(700); pause(12000);
      uiShowNotice(now, "k2", "Receipt?", "Add the lunch receipt.", false); pause(50);
      CHECK(uiCard.on && !uiNoticeIntro, "resent while the clock showed: the card comes back without knocking");
      uiNoticeAct(UI_NOTICE_DISMISS);
      // 30 s after it came, on a lit clock face: the card comes back with a knock, once.
      uiShowNotice(now, "k3", "Promise due", "You said you'd send the deck by 5.", false); played(); pause(700);
      pause(12000);
      CHECK(!uiCard.on && uiIdleOn && !uiScreenOff, "the clock face, lit");
      pause(18000);
      CHECK(uiCard.on && uiCard.kind == UI_CARD_NOTICE && uiNoticeIntro && uiNoticeAgain, "30 s on: the card comes back and he knocks");
      played(); uiNoticeAgain = false;
      pause(12000); pause(30000);
      CHECK(!uiNoticeIntro && !uiCard.on, "only once (no knock every 30 s)");
      uiNoticeAct(UI_NOTICE_DISMISS);
      // A dark screen at 30 s: no knock (he never wakes a dark screen by himself).
      uiShowNotice(now, "k4", "Gap", "No break between meetings.", false); played(); pause(700);
      pause(12000);
      uiScreenOff = true; uiScreenOffAuto = true;
      pause(20000);
      CHECK(uiScreenOff && !uiNoticeIntro, "a dark screen stays dark at 30 s");
      uiWokeByPerson(now); uiActivity(now); pause(50);               // a press of the small button wakes it (as uiBoot does)
      CHECK(uiCard.on && uiNoticeIntro && uiNoticeAgain, "waking it later: he knocks again then");
      played(); uiNoticeAgain = false;
      uiNoticeAct(UI_NOTICE_DISMISS);
      // Something that isn't them (a Wi-Fi drop and back, a server card) brings the clock face to life: no knock for that.
      uiShowNotice(now, "k5", "Leave at 5", "Traffic is heavy.", false); played(); pause(700);
      uiNoticeNudged = true;
      pause(12000);
      uiActivity(now); pause(50);
      CHECK(uiCard.on && !uiNoticeIntro && uiNoticeKnocks == 0, "a wake that wasn't them: the card, but no knock (and none counted)");
      uiNoticeAct(UI_NOTICE_DISMISS);
      // Woken by a hold that becomes talking: their press is theirs; no knock, and it isn't counted.
      uiShowNotice(now, "k6", "Leave at 5", "Traffic is heavy.", false); played(); pause(700);
      uiNoticeNudged = true;
      pause(12000);
      uiTouch(now, true, UI_CX, UI_CY); frame(); now += 16;
      for (int i = 0; i < 40; i++) { uiTouch(now, true, UI_CX, UI_CY); frame(); now += 16; }
      CHECK(!uiNoticeIntro, "no knock while the finger is still down");
      uiTouch(now, true, UI_CX, UI_CY); uiTouchTalk = true; frame(); now += 16;   // it became talking
      uiTouch(now, false, 0, 0); frame(); now += 16; uiTouchTalk = false; pause(100);
      CHECK(!uiNoticeIntro && uiNoticeKnocks == 0, "it became talking: no knock afterwards, and none counted");
      uiNoticeAct(UI_NOTICE_DISMISS);
      uiOut.peek = keepPeek; uiFpsLevel = keepFps;
    }
    uiOut.notice = nullptr;
  }

  // Neddy's low-battery moment: once below 20%, once below 10%, again only after charging or getting back to 30%.
  {
    uiBatMo.did20 = uiBatMo.did10 = false;
    // The first-run tour: a tap moves on, the big button skips it on the hello, talking pauses it and "Nice one!" follows.
    {
      uiTourStart(1000, "Sam");
      CHECK(uiTourOwns() && uiTour.step == UI_TOUR_HELLO, "the tour starts on its hello");
      uiTourTick(5000, true, false, false);
      CHECK(uiTour.step == UI_TOUR_HELLO, "the hello stays a while");
      uiTourTick(11000, true, false, false);
      CHECK(uiTour.step == UI_TOUR_TALK, "then moves on to the small button by itself");
      uiTourTick(12000, true, true, true);
      CHECK(!uiTourOwns(), "while they talk, the usual screens draw");
      uiTourTick(15000, true, true, true);
      uiTourTick(16000, true, false, false);
      CHECK(uiTour.step == UI_TOUR_NICE && uiTourOwns(), "after talking: Nice one!");
      uiTourTick(16000 + UI_TOUR_NOTE_MS + 10, true, false, false);
      CHECK(uiTour.step == UI_TOUR_MENU, "then the big button");
      uiTourTick(20000, true, true, true);
      uiTourTick(21000, true, false, false);
      CHECK(uiTour.step == UI_TOUR_MENU, "talking on the big-button step doesn't skip it");
      uiTourTick(21000 + UI_TOUR_MENU_MS - 100, true, false, false);
      CHECK(uiTour.step == UI_TOUR_MENU, "its wait starts again after talking");
      uiTourPwr(52000);
      CHECK(uiTour.step == UI_TOUR_MENUNICE, "the big button: that's the menu");
      uiTourTick(52000 + UI_TOUR_MENUNICE_MS + 10, true, false, false);
      CHECK(uiTour.step == UI_TOUR_BYE && !uiTourOwns(), "then We did it (the sketch plays it)");
      uiTourEnd();
      uiTourStart(90000, "");
      uiTourTap(90500);
      uiTourTick(91000, true, true, false);
      uiTourTick(92000, true, false, false);
      CHECK(uiTour.step == UI_TOUR_TALK, "a card or notice on the small button's step is not talking: no Nice one");
      uiTourEnd();
      uiTourStart(100000, "");
      uiTourPwr(101000);
      CHECK(uiTour.step == UI_TOUR_OFF, "the big button on the hello skips the tour");
      uiTourStart(200000, "");
      uiTourTap(201000);
      CHECK(uiTour.step == UI_TOUR_TALK, "a tap on the hello: on to the small button");
      uiTourTap(202000);
      CHECK(uiTour.step == UI_TOUR_MENU, "a tap on the small button's step skips it");
      uiTourStart(300000, "");
      uiTourTap(301000);
      uiTourTick(302000, false, false, false);
      CHECK(uiTour.step == UI_TOUR_NONET, "no Wi-Fi on the talking step: it says so");
      uiTourTick(302000 + UI_TOUR_NOTE_MS + 10, false, false, false);
      CHECK(uiTour.step == UI_TOUR_MENU, "and moves on to the big button");
      uiTourStart(400000, "");
      uiTourTap(401000);
      uiTourTick(401000 + UI_TOUR_TALK_MS + 10, true, false, false);
      CHECK(uiTour.step == UI_TOUR_LATER, "nobody talks: No problem");
      uiTourEnd();
    }
    // Plugged in and full (the tea and the cheer).
    {
      const uint32_t M = 60000;
      CHECK(uiChargeMomentDue(true, 40, 1000) == UI_CHG_NONE, "starting on the cable isn't a plug-in: no tea at start-up");
      CHECK(uiChargeMomentDue(true, 41, 2000) == UI_CHG_NONE, "still on the cable: nothing");
      CHECK(uiChargeMomentDue(false, 41, 3000) == UI_CHG_NONE, "unplugged: nothing");
      CHECK(uiChargeMomentDue(false, 41, 3000 + 31000) == UI_CHG_NONE, "unplugged for good (over 30 s)");
      CHECK(uiChargeMomentDue(true, 41, 40000) == UI_CHG_PLUGGED, "the cable goes in: the tea is due");
      CHECK(uiChargeMomentDue(true, 41, 40000 + 4 * M) == UI_CHG_PLUGGED, "still due a few minutes later (they look at it then)");
      CHECK(uiChargeMomentDue(true, 42, 40000 + 5 * M + 1000) == UI_CHG_NONE, "after 5 minutes the moment has passed");
      CHECK(uiChargeMomentDue(true, 100, 20 * M) == UI_CHG_FULL, "full while plugged in: the cheer is due");
      uiChargeMomentDone(UI_CHG_FULL, 20 * M);
      CHECK(uiChargeMomentDue(true, 100, 21 * M) == UI_CHG_NONE, "the cheer only once per charge");
      CHECK(uiChargeMomentDue(true, 99, 22 * M) == UI_CHG_NONE, "a wobble to 99% and back doesn't cheer again");
      CHECK(uiChargeMomentDue(true, 100, 23 * M) == UI_CHG_NONE, "(and back to 100%: still not)");
      CHECK(uiChargeMomentDue(false, 100, 24 * M) == UI_CHG_NONE, "a flicker: one unplugged reading");
      CHECK(uiChargeMomentDue(true, 100, 24 * M + 1000) == UI_CHG_NONE, "back a second later: no second cheer");
      CHECK(uiChargeMomentDue(false, 100, 30 * M) == UI_CHG_NONE, "unplugged");
      CHECK(uiChargeMomentDue(false, 100, 31 * M) == UI_CHG_NONE, "for a minute");
      CHECK(uiChargeMomentDue(true, 100, 32 * M) == UI_CHG_FULL, "plugged in already full: the cheer, not the tea");
      uiChargeMomentDone(UI_CHG_FULL, 32 * M);
      CHECK(uiChargeMomentDue(true, 100, 32 * M + 1000) == UI_CHG_NONE, "and the tea doesn't follow it");
      uiChargeMomentDue(false, 80, 40 * M); uiChargeMomentDue(false, 80, 41 * M);
      CHECK(uiChargeMomentDue(true, 80, 42 * M) == UI_CHG_PLUGGED, "plugged in again: tea");
      uiChargeMomentDone(UI_CHG_PLUGGED, 42 * M);
      CHECK(uiChargeMomentDue(true, 81, 42 * M + 1000) == UI_CHG_NONE, "the tea only once");
      CHECK(uiChargeMomentDue(false, 81, 43 * M) == UI_CHG_NONE, "tea done, then unplugged...");
      CHECK(uiChargeMomentDue(true, 81, 43 * M + 2000) == UI_CHG_NONE, "...for 2 s and back: no tea again");
      uiChargeMomentDue(false, 81, 44 * M); uiChargeMomentDue(false, 81, 45 * M);
      CHECK(uiChargeMomentDue(true, 81, 46 * M) == UI_CHG_NONE, "unplugged a minute, back within 10 minutes of the last tea: no tea yet");
      CHECK(uiChargeMomentDue(true, 100, 50 * M) == UI_CHG_FULL, "but a cheer at 100%");
      uiChargeMomentDone(UI_CHG_FULL, 50 * M);
      uiChargeMomentDue(false, 90, 60 * M); uiChargeMomentDue(false, 90, 61 * M);
      CHECK(uiChargeMomentDue(true, 90, 62 * M) == UI_CHG_PLUGGED, "unplugged a while and back later: tea");
      uiChargeMomentDone(UI_CHG_PLUGGED, 62 * M);
      uiChargeMomentDue(false, -1, 80 * M); uiChargeMomentDue(false, -1, 81 * M);
      CHECK(uiChargeMomentDue(true, -1, 92 * M) == UI_CHG_NONE, "no battery (USB only): nothing to show");
      uiChgMo.known = false;                                       // a restart, on the cable and full
      CHECK(uiChargeMomentDue(true, 100, 1000) == UI_CHG_NONE, "starts on the cable at 100%: no cheer (a restart isn't news)");
      CHECK(uiChargeMomentDue(true, 100, 2000) == UI_CHG_NONE, "(not half a second later either)");
    }
    CHECK(uiBatteryMomentDue(-1, false) == 0, "an unknown battery says nothing");
    CHECK(uiBatteryMomentDue(45, false) == 0, "nothing above 20%");
    CHECK(uiBatteryMomentDue(20, false) == 20, "at 20% it's due");
    uiBatteryMomentDone(20);
    CHECK(uiBatteryMomentDue(19, false) == 0, "once: not again at 19%");
    CHECK(uiBatteryMomentDue(21, false) == 0, "a wobble back to 21% doesn't make it ready again");
    CHECK(uiBatteryMomentDue(20, false) == 0, "nor does coming back down to 20%");
    CHECK(uiBatteryMomentDue(10, false) == 10, "at 10% the second one is due");
    uiBatteryMomentDone(10);
    CHECK(uiBatteryMomentDue(5, false) == 0, "and only once");
    CHECK(uiBatteryMomentDue(6, true) == 0, "charging: nothing, and both ready again");
    CHECK(uiBatteryMomentDue(18, false) == 20, "unplugged and below 20% again: due again");
    uiBatteryMomentDone(20);
    CHECK(uiBatteryMomentDue(30, false) == 0 && uiBatteryMomentDue(19, false) == 20, "back to 30% makes it ready again");
    uiBatMo.did20 = uiBatMo.did10 = false;
    CHECK(uiBatteryMomentDue(8, false) == 10, "a watch already below 10% gets the 10% one");
    uiBatteryMomentDone(10);
    CHECK(uiBatteryMomentDue(8, false) == 0, "which counts for 20% too");
  }

  // Alarms (2026-12-09): a quick tap snoozes, a hold of 1.5 s stops, a hold let go early does nothing, the big button snoozes,
  // the small button held stops (and isn't talk, even after it stopped the alarm), and after 5 minutes it stops by itself.
  {
    pause(200);
    uiScreenOff = true; uiDimmed = true;                         // asleep in the dark
    uiAlarmRing(now, 6, 30, "Gym");
    CHECK(uiAlarm.on && !uiScreenOff && !uiDimmed, "an alarm lights the screen");
    frame(); now += 16;
    CHECK(uiAlarm.drawn, "it's drawn");
    finger(UI_CX, UI_CY, 120);
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_SNOOZED, "a quick tap snoozes");
    CHECK(uiAlarmTake() == UI_ALARM_NONE, "the result is read once");
    uiAlarmRing(now, 6, 39, "Gym");
    finger(UI_CX, UI_CY, 900);
    CHECK(uiAlarm.on, "a hold let go early (0.9 s) does nothing: it still rings");
    CHECK(uiAlarmTake() == UI_ALARM_NONE, "and says nothing");
    uiTouch(now, true, UI_CX, UI_CY); uint32_t t1 = now;
    while (now - t1 < 1550) { now += 16; uiTouch(now, true, UI_CX, UI_CY); frame(); }
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_STOPPED, "holding a finger 1.5 s stops it");
    uiTouch(now, false, 0, 0); frame(); now += 16;
    CHECK(!uiTouchTalk, "and the hold wasn't talk");
    pause(300);
    uiAlarmRing(now, 7, 0, "");
    uiPwrPress(now); frame(); now += 16;
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_SNOOZED, "the big button snoozes");
    CHECK(!uiMenuOn(), "and doesn't open the menu");
    pause(800);
    uiAlarmRing(now, 7, 9, "");
    bool talk = false;
    for (uint32_t t = 0; t < 1600; t += 16) { talk |= uiBoot(now, true); frame(); now += 16; }
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_STOPPED, "holding the small button stops it");
    for (uint32_t t = 0; t < 600; t += 16) { talk |= uiBoot(now, true); frame(); now += 16; }   // still held after it stopped
    talk |= uiBoot(now, false); frame(); now += 16;
    CHECK(!talk, "the small button never talks while it rings, nor for the rest of that press");
    uiAlarmRing(now, 7, 18, "");
    uiBoot(now, true); frame(); now += 100; uiBoot(now, false); frame(); now += 16;
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_SNOOZED, "a quick press of the small button snoozes");
    pause(800);
    CHECK(!uiMenuOn(), "(and isn't half a double-click for the menu)");
    uiAlarmRing(now, 7, 27, "");
    for (uint32_t t = 0; t <= UI_ALARM_RING_MS + 100; t += 1000) { frame(); now += 1000; }
    CHECK(!uiAlarm.on && uiAlarmTake() == UI_ALARM_TIMED_OUT, "after 5 minutes it stops by itself");
    uiAlarmRing(now, 7, 36, "");
    uiTorchOn(now);
    CHECK(!uiTorch.on || !uiAlarm.on, "(the flashlight and an alarm never share the screen)");
    uiTorchOff(now); uiAlarmEnd(now, UI_ALARM_STOPPED); uiAlarmTake();
    uiTorchOn(now);
    uiAlarmRing(now, 7, 45, "");
    CHECK(uiAlarm.on && !uiTorch.on, "an alarm turns the flashlight off");
    uiAlarmEnd(now, UI_ALARM_STOPPED); uiAlarmTake();
    pause(300);
  }

  printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
