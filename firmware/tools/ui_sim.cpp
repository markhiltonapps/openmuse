// A test of the watch's screen on a computer: builds neddy_ui.h as it is, draws scenes into a picture of the
// screen, and writes them as .ppm files. Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/ui_sim.cpp -o /tmp/ui_sim && /tmp/ui_sim /tmp/frames
// With Neddy's animated scenes (the watch's own decoder), add -DSIM_SCENES and link neddy_jpg.c:
//   gcc -O2 -c firmware/neddy_device/neddy_jpg.c -o /tmp/njpg.o && g++ -O2 -std=c++17 -DSIM_SCENES -I firmware/neddy_device \
//     firmware/tools/ui_sim.cpp /tmp/njpg.o -o /tmp/ui_sim   (add -DNEDDY_ROUND=1 for the round watch)
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include "neddy_ui.h"
#ifdef SIM_SCENES
#include "neddy_scene.h"
#include "neddy_moment.h"
#endif

static uint16_t fb[UI_W * UI_H];
static long blits = 0, blitPixels = 0, oddWindows = 0;
static void checkEven(const char *what, int x, int y, int w, int h) {
  if ((x | y | w | h) & 1) { oddWindows++; fprintf(stderr, "ODD %s window x=%d y=%d w=%d h=%d\n", what, x, y, w, h); }
}

static void simBlit(int x, int y, int w, int h, uint16_t *px) {
  checkEven("blit", x, y, w, h);
  blits++; blitPixels += (long)w * h;
  for (int r = 0; r < h; r++) {
    if (y + r < 0 || y + r >= UI_H) continue;
    for (int c = 0; c < w; c++) if (x + c >= 0 && x + c < UI_W) fb[(y + r) * UI_W + x + c] = px[r * w + c];
  }
}
static void simFill(int x, int y, int w, int h, uint16_t col) {
  checkEven("fill", x, y, w, h);
  blits++; blitPixels += (long)w * h;
  for (int r = 0; r < h; r++) for (int c = 0; c < w; c++) {
    int xx = x + c, yy = y + r;
    if (xx >= 0 && xx < UI_W && yy >= 0 && yy < UI_H) fb[yy * UI_W + xx] = col;
  }
}
static void save(const char *dir, const char *name) {
  std::string path = std::string(dir) + "/" + name + ".ppm";
  FILE *f = fopen(path.c_str(), "wb");
  fprintf(f, "P6\n%d %d\n255\n", UI_W, UI_H);
  for (int i = 0; i < UI_W * UI_H; i++) {
    uint16_t c = fb[i];
    unsigned char rgb[3] = { (unsigned char)(((c >> 11) & 31) * 255 / 31), (unsigned char)(((c >> 5) & 63) * 255 / 63), (unsigned char)((c & 31) * 255 / 31) };
    fwrite(rgb, 1, 3, f);
  }
  fclose(f);
}
#define CHECK_IDLE(cond, what) do { if (!(cond)) { printf("IDLE CHECK FAILED: %s\n", what); } } while (0)
static double now() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

int main(int argc, char **argv) {
  const char *dir = argc > 1 ? argv[1] : ".";
  uiOut.blit = simBlit; uiOut.fill = simFill;
#ifdef SIM_SCENES
  uiOut.scene = scFrame;
#endif
#if NEDDY_ROUND
  frHwBlit = simBlit; frHwFill = simFill;                // the round watch's last step: turning and the button marks (neddy_frame.h)
  frInit([](size_t n) -> void * { return malloc(n); });
  uiOut.blit = frBlit; uiOut.fill = frFill;
#endif
  uiSetDiag("Wi-Fi -47 dBm  mic ok  drops 0  start 1", "answer 0.9 s  sent 4820 ms  peak 4605");
  uiSetName("Phone");
  uint32_t t = 1000;
  // 1. ready, still (blinking only)
  uiMotion = false; uiMode = UI_READY; uiAll = true; uiNextBlink = 999999;
  uiTick(t); save(dir, "s1_ready_still");
  // 1b. a blink
  uiNextBlink = 0; uiTick(t + 10); save(dir, "s1b_blink");
  uiNextBlink = 999999; uiBlinkUntil = 0;
  // 2. listening
  uiSetMode(UI_LISTEN); uiSetLevel(0.62f); uiTick(t + 20); save(dir, "s2_listen");
  // 3. thinking with what he heard
  uiSetMode(UI_THINK); uiSetHeard("What time is it in California?"); uiTick(t + 30); save(dir, "s3_think");
  // 4. speaking
  uiSetMode(UI_SPEAK); uiSetWords("Roughly 1,600 miles from New York to Houston, about a 24-hour drive or a three-hour flight.");
  uiTick(t + 40); save(dir, "s4_speak");
  // 5. back to ready, with words kept
  uiSetMode(UI_READY); uiTick(t + 50); save(dir, "s5_ready_words");
  // 5b. a long answer (shows the newest lines that fit)
  uiSetMode(UI_SPEAK); uiSetHeard("What is the population of New York City and how big is the metro area?");
  uiSetWords("New York City's population is about 8.3 million people, making it the largest city in the US. The greater metro area has over 20 million people, which makes it one of the biggest in the world. It is also the most densely populated major city in America.");
  uiTick(t + 55); save(dir, "s5b_long");
  // 6. connecting
  uiSetMode(UI_LINK); uiSetWords(""); uiSetHeard(""); uiTick(t + 60); save(dir, "s6_link");
  // 6b. no Wi-Fi in range (the watch carries on without it), and looking for one
  uiSetNet(UI_NET_NONE); uiTick(t + 62); uiAll = true; uiTick(t + 63); save(dir, "s6b_no_wifi");
  uiSetNet(UI_NET_LOOKING); uiAll = true; uiTick(t + 64); save(dir, "s6c_looking");
  uiSetNet(UI_NET_NONE); uiShowFact(t + 65, "No Wi-Fi", "Can't talk yet", "I need Wi-Fi to talk.", "Looking again now", 0); uiTick(t + 66); save(dir, "s6d_no_wifi_talk");
  uiClearCard();
  uiClearCard(); uiSetMode(UI_READY); uiSetNet(UI_NET_OK); uiSetWords(""); uiShowNotice(t + 66, "abc", "Time to head to the airport: Flight to SFO", "Sun, Dec 6, 6:40 PM - SFO - Airlines usually want you there about 2 hours before departure.", true); uiTick(t + 66); save(dir, "s7a_notice_urgent");
  uiNoticeClear("abc"); uiShowNotice(t + 66, "def", "Add the receipt for Blue Bottle Coffee?", "You spent a while there. If you ate, snap the receipt and I'll read it in.", false); uiTick(t + 66); save(dir, "s7b_notice");
  uiNoticeClear("def"); uiShowNotice(t + 66, "ghi", "Your flight to San Francisco boards at Gate 42 in an hour", "It is about 45 minutes away by car. Leave in the next ten minutes to be safe at security, and the bags.", true); uiTick(t + 66); save(dir, "s7c_notice_long");
  uiNoticeClear("ghi"); uiShowNotice(t + 66, "jkl", "Dentist at 3", "", false); uiTick(t + 66); save(dir, "s7d_notice_short");
  uiNoticeClear("jkl"); uiShowNotice(t + 66, "mno", "Boarding now at Gate 42", "Your 6:40 PM flight to San Francisco.", true, "Neddy", false); uiTick(t + 66); save(dir, "s7e_notice_no_later");
  uiNoticeClear("def"); uiSetMode(UI_LINK); uiSetNet(UI_NET_NONE);
  uiSetNet(UI_NET_PHONE); uiAll = true; uiTick(t + 67); save(dir, "s6e_phone_only_waiting");
  uiShowFact(t + 68, "Phone only", "Can't talk yet", "Waiting for your phone.", "Turn it off in Settings", 0); uiTick(t + 69); save(dir, "s6f_phone_only_talk");
  uiClearCard(); uiSetNet(UI_NET_PHONE_NONET); uiAll = true; uiTick(t + 70); save(dir, "s6g_phone_only_nonet");
  uiSetNet(UI_NET_PHONE_NOBT); uiAll = true; uiTick(t + 71); save(dir, "s6h_phone_only_nobt");
  uiClearCard(); uiSetNet(UI_NET_OK);
  uiRecInfo(t + 67, "Saved on the watch", "12 minutes", "Sends when there's Wi-Fi", -1, "OK"); uiTick(t + 68); save(dir, "s6e_rec_saved");
  uiRecInfo(t + 69, "A recording is waiting", "12 minutes", "Sends when there's Wi-Fi", -1, "OK"); uiTick(t + 70); save(dir, "s6f_rec_waiting");
  uiRecEnd(); uiTick(t + 71);
  // 7. motion: ready (big) at several moments, and small with words
  uiMotion = true; uiSetMode(UI_READY); uiNextBlink = 999999; uiNextGlance = 999999;
  uiTick(2000); 
  const uint32_t times[] = { 2000, 2700, 3400, 4100, 4800 };
  for (int i = 0; i < 5; i++) { uiTick(times[i]); char nm[40]; snprintf(nm, sizeof nm, "m1_big_%d", i); save(dir, nm); }
  uiSetMode(UI_SPEAK); uiSetWords("It's about 5:45 PM in California, three hours behind you.");
  uiTick(5000);
  for (int i = 0; i < 5; i++) { uiTick(5100 + i * 90); char nm[40]; snprintf(nm, sizeof nm, "m2_small_%d", i); save(dir, nm); }
  // 8. weather cards (and every picture)
  uiMotion = false; uiNextBlink = 999999; uiSetMode(UI_READY); uiSetWords(""); uiSetHeard("");
  {
    uiOut.fill(0, 0, UI_W, UI_H, UI_BLACK);
    uint16_t panel = uiRgb(20, 28, 36);
    for (int i = 0; i < 11; i++) {
      uiRenderIcon(i, panel);
      uiOut.blit(6 + (i % 3) * 132, 4 + (i / 3) * 124, UI_ICON, UI_ICON, uiIconBuf);
    }
    save(dir, "c0_icons");
  }
  uint32_t tc = 20000;
  uiShowWeather(tc, "Houston", 72, UI_NONE, "Partly cloudy", UI_ICON_PARTLY, 80, 65, 30, ""); uiTick(tc); save(dir, "c1_partly");
  uiShowWeather(tc, "Houston", 96, 108, "Chance showers and thunderstorms", UI_ICON_STORM, 99, 77, 70, "Heat Advisory"); uiTick(tc); save(dir, "c2_storm_alert");
  uiShowWeather(tc, "Fargo", -12, -25, "Snow", UI_ICON_SNOW, -4, -18, 90, ""); uiTick(tc); save(dir, "c3_snow_negative");
  uiShowWeather(tc, "San Francisco", 58, 55, "Mostly clear", UI_ICON_MOON, UI_NONE, 52, 0, ""); uiTick(tc); save(dir, "c4_night_no_high");
  uiShowWeather(tc, "Houston", 104, 110, "Sunny", UI_ICON_SUN, 106, 84, 0, ""); uiTick(tc); save(dir, "c5_sun_three_digit");
  uiShowWeather(tc, "Chicago", 41, 34, "Light rain", UI_ICON_RAIN, 45, 36, 80, ""); uiMotion = true; uiTick(tc); uiTick(tc + 90); save(dir, "c6_rain_motion");
  uiMotion = false;
  // words that arrive while the card is up wait behind it; the next press (listening) clears it
  uiSetWords("It's 41 degrees and raining."); uiTick(tc + 300); save(dir, "c7_words_behind_card");
  uiSetMode(UI_LISTEN); uiTick(tc + 400); save(dir, "c8_cleared_by_press");
  uiSetMode(UI_READY); uiShowWeather(tc + 500, "Houston", 72, UI_NONE, "Sunny", UI_ICON_SUN, 80, 65, 0, ""); uiTick(tc + 500);
  uiTick(tc + 500 + UI_CARD_MS + 10); save(dir, "c9_timed_out");
  // 9. the other cards
  uiMotion = false; uiSetMode(UI_READY);
  uint32_t tg = 40000;
  uiShowScore(tg, "NBA", "Q3 4:21", "Lakers", 78, "Warriors", 81); uiTick(tg); save(dir, "g1_score_live");
  uiShowScore(tg, "NFL", "Final", "Chiefs", 27, "Golden State Wa.", 24); uiTick(tg); save(dir, "g2_score_final_leader_away");
  uiShowScore(tg, "MLB", "7:05 PM tonight", "Astros", UI_NONE, "Texas Rangers", UI_NONE); uiTick(tg); save(dir, "g3_score_not_started");
  uiShowFact(tg, "AAPL", "$187.42", "+1.2% today", "As of 3:58 PM", 1); uiTick(tg); save(dir, "g4_fact_price_up");
  uiShowFact(tg, "Drive home", "24 min", "Heavy traffic on I-10", "", 2); uiTick(tg); save(dir, "g5_fact_words");
  uiShowFact(tg, "Bitcoin", "$101,234.50", "-0.8% in 24 hours", "", 2); uiTick(tg); save(dir, "g6_fact_long_number");
  uiShowFact(tg, "Oven", "350\x7f" "F", "Preheat for 15 minutes", "", 0); uiTick(tg); save(dir, "g7_fact_degrees");
  {
    const char *labels[5] = { "Standup", "Lunch with Sam", "Design review with the team", "Dentist", "Pick up kids" };
    const char *values[5] = { "9:00 AM", "12:30 PM", "2:00 PM", "4:15 PM", "5:30 PM" };
    uiShowList(tg, "Today", 5, labels, values); uiTick(tg); save(dir, "g8_list_five");
    uiShowList(tg, "Next up", 3, labels, values); uiTick(tg); save(dir, "g9_list_three");
  }
  // 10. touch: a giggle (frames while he hops) and his eyes following a finger
  uiClearCard(); uiMotion = true; uiSetMode(UI_READY); uiSetWords(""); uiSetHeard(""); uiAll = true; uiNextBlink = 999999; uiNextGlance = 999999;
  uint32_t th = 60000; uiTick(th);
  int gx = uiStageX + uiStageW / 2, gy = uiStageY + uiStageH / 2;
  uiTouch(th, true, gx, gy); uiTick(th); th += 60; uiTouch(th, false, gx, gy); uiTick(th);
  const uint32_t giggleAt[] = { 60, 160, 260, 380 };
  for (int i = 0; i < 4; i++) { uiTick(th + giggleAt[i]); char nm[40]; snprintf(nm, sizeof nm, "t%d_giggle", i); save(dir, nm); }
  th += 3000; uiTick(th);
  uiTouch(th, true, 380, 120); uiTick(th); th += 100; uiTouch(th, true, 380, 120); uiTick(th); save(dir, "t4_look_right");
  uiTouch(th, true, 40, 400); th += 100; uiTouch(th, true, 40, 400); uiTick(th); save(dir, "t5_look_left_down");
  // 11. the idle face: 4:15 PM on Monday 9 Nov 2026 in Chicago; a meeting in 25 minutes
  uiClearCard(); uiMotion = true; uiSetMode(UI_READY); uiAll = true; uiNextBlink = 999999; uiNextGlance = 999999;
  uiIdle.have = true; uiIdle.baseUtc = 1794262500u; uiIdle.baseMs = 200000; uiIdle.off = -360; uiIdle.after = 20;
  uiIdle.dim = true; uiIdle.showW = true; uiIdle.showM = true;
  uiIdle.haveW = true; uiIdle.wt = 72; uiIdle.wi = UI_ICON_PARTLY; strcpy(uiIdle.ws, "Partly cloudy"); uiIdle.wh = 80; uiIdle.wl = 65;
  uiIdle.mc = true; uiIdle.haveM = true; strcpy(uiIdle.mt, "Team sync"); uiIdle.ms = 1794264000u; uiIdle.me = 1794264000u + 1800;
  uiSetBattery(85, false, 0x28, 0x01);
  uiLastActive = 200000; uiTick(200100); uiTick(200000 + 20100);
  CHECK_IDLE(uiIdleOn, "the idle face comes after 20 s of quiet");
  save(dir, "i1_idle_meeting_soon");
  uiSetBattery(100, true, 0x28, 0x21); uiAll = true; uiTick(200000 + 20150); save(dir, "i1b_idle_battery_charging");
  uiSetBattery(12, false, 0x28, 0x41); uiAll = true; uiTick(200000 + 20160); save(dir, "i1c_idle_battery_low");
  uiSetBattery(-1, false, 0x00, 0x00); uiAll = true; uiTick(200000 + 20170); save(dir, "i1d_idle_no_battery");
  uiSetBattery(85, false, 0x28, 0x01); uiAll = true; uiTick(200000 + 20180);
  uiIdle.ms = 1794326400u; uiIdle.me = 1794326400u + 3600; strcpy(uiIdle.mt, "Amazon interview with Dana"); uiIdleMinute = -1; uiAll = true; uiTick(200000 + 20200); save(dir, "i2_idle_meeting_tomorrow");
  uiIdle.haveM = false; uiAll = true; uiTick(200000 + 20300); save(dir, "i3_idle_no_meetings");
  uiIdle.haveW = false; uiIdle.haveM = true; uiAll = true; uiTick(200000 + 20400); save(dir, "i4_idle_no_weather");
  uiIdle.haveW = true; uiIdle.wi = UI_ICON_MOON; strcpy(uiIdle.ws, "Mostly clear, chilly"); uiAll = true; uiTick(200000 + 20500); save(dir, "i5_idle_night_long_sky");
  uiTick(200000 + 20100 + 61000);
  CHECK_IDLE(uiDimmed, "dims after a minute");
  uiActivity(200000 + 90000); uiTick(200000 + 90100);
  CHECK_IDLE(!uiIdleOn && !uiDimmed, "any activity wakes it");
  uiIdle.after = 0; uiTick(200000 + 300000);
  CHECK_IDLE(!uiIdleOn, "with idle turned off it never comes");
  uiIdle.after = 20;
  // timing of one frame (host speed, not the watch's)
  UiPose p; uiPoseNow(7000, &p);
  double t0 = now(); for (int i = 0; i < 20; i++) uiRenderStage(p, uiStageX, uiStageY, uiStageW, uiStageH);
  printf("small-layout stage %dx%d: %.2f ms per frame on this computer\n", uiStageW, uiStageH, (now() - t0) / 20);
  uiSmall = false; UiPose big; uiBasePose(&big); int bx, by, bw, bh; uiStageRect(big, &bx, &by, &bw, &bh);
  t0 = now(); for (int i = 0; i < 20; i++) uiRenderStage(big, bx, by, bw, bh);
  printf("big-layout stage %dx%d: %.2f ms per frame on this computer\n", bw, bh, (now() - t0) / 20);
  // 12. the launcher (the PWR button): Neddy in the middle, icons round him
  uiIdleOn = false; uiClearCard(); uiSetMode(UI_READY); uiAll = true; uiFpsLevel = 1; uiRecAvailable = true; uiSetBattery(72, false, 0x28, 0x01);
  uiMotion = false;
  uiMenuOpen(500000); uiTick(500100); save(dir, "m1_launcher");
  // the Record pages: Voice note, Idea, Meeting, Dream
  for (int m = 0; m < 4; m++) { uiShellGo(UI_SHL_REC, m); uiTick(500200 + m); char nm[40]; snprintf(nm, sizeof nm, "n%d_record_%d", m, m); save(dir, nm); }
  // holding the circle to start: the ring half filled on Meeting, most of the way on Dream, and the page after letting go (drawn
  // directly, like Restart below, so the clock the later frames use isn't moved)
  uiShellGo(UI_SHL_REC, 2); uiTick(500204); uiDrawRecHold(0.5f); save(dir, "n2h_record_hold_half");
  uiDrawRecHold(0); uiTick(500205); save(dir, "n2r_record_let_go");
  uiShellGo(UI_SHL_REC, 3); uiTick(500206); uiDrawRecHold(0.8f); save(dir, "n3h_dream_hold_late");
  uiDrawRecHold(0); uiTick(500207);
  uiShellGo(UI_SHL_REC, 2); uiRecHintUntil = 500210 + 700; uiAll = true; uiTick(500210); save(dir, "n2t_record_tap_hint");   // a tap: HOLD TO START lights up
  uiRecHintUntil = 0; uiAll = true; uiTick(500211);

  // Settings, one a page
  uiBright = 70; uiVolume = 90; uiIdle.dim = true; uiIdle.dimAfter = 120; uiIdle.offAfter = 300;
  for (int pg = 0; pg < UI_PG_N; pg++) { uiShellGo(UI_SHL_SET, pg); uiTick(500300 + pg); char nm[40]; snprintf(nm, sizeof nm, "p%d_setting", pg); save(dir, nm); }
  uiPhoneOnly = true; uiShellGo(UI_SHL_SET, UI_PG_PHONE); uiTick(500390); save(dir, "p_phone_only_on");
  uiPhoneOnly = false; uiShellGo(UI_SHL_SET, UI_PG_PHONE); uiTick(500391); uiPhoneOnlyNoPhone = true; uiDrawSettingValue(); uiTick(500392); save(dir, "p_phone_only_nophone");
  uiPhoneOnlyNoPhone = false;
  uiAccentIdx = 1; uiShellGo(UI_SHL_SET, UI_PG_COLOUR); uiTick(500400); save(dir, "p4b_colour_blue");
  uiShellGo(UI_SHL_HOME, 0); uiTick(500410); save(dir, "m1b_launcher_blue");
  uiAccentIdx = 0;
  // Info, three pages
  strcpy(uiInfo.fw, "0.2.0"); strcpy(uiInfo.wifi, "Home Wi-Fi"); uiInfo.heapKb = 172; uiInfo.fastKb = 64; uiInfo.pwrOnWas = 0x26; uiInfo.board = "1.75C round";
  snprintf(uiInfo.wifi, sizeof(uiInfo.wifi), "%s", "Mark's iPhone"); uiInfo.wifiSaved = 3;
  for (int pg = 0; pg < UI_INFO_N; pg++) { uiShellGo(UI_SHL_INFO, pg); uiTick(500500 + pg); char nm[40]; snprintf(nm, sizeof nm, "q%d_info", pg); save(dir, nm); }
  uiInfo.phone = "Talking through it"; uiInfo.phoneOk = true; uiInfo.phoneKnown = true;
  uiShellGo(UI_SHL_INFO, UI_INFO_PHONE); uiTick(500560); save(dir, "q3b_info_phone_linked");
  uiInfo.phone = "Not set up"; uiInfo.phoneOk = false; uiInfo.phoneKnown = false;
  uiShellGo(UI_SHL_INFO, UI_INFO_PHONE); uiTick(500570); save(dir, "q3d_info_phone_none");
  { char was[sizeof(uiInfo.wifi)]; memcpy(was, uiInfo.wifi, sizeof(was)); uiInfo.wifi[0] = 0; uiPhoneOnly = true;
    uiShellGo(UI_SHL_INFO, UI_INFO_WIFI); uiTick(500570); save(dir, "q2b_info_wifi_phone_only");
    uiPhoneOnly = false; memcpy(uiInfo.wifi, was, sizeof(was)); }
  uiInfo.phone = nullptr; uiInfo.phoneOk = false; uiInfo.phoneKnown = false;
  uiShellGo(UI_SHL_INFO, UI_INFO_ACTIONS); uiTick(500570);
  save(dir, "q3a_actions");
  for (int k = 1; k <= 2; k++) { uiDrawRestart(k * 0.5f); char nm[40]; snprintf(nm, sizeof nm, "q3_restart_hold_%d", k * 50); save(dir, nm); }
  uiDrawRestart(0); uiDrawPowerOff(0.6f); save(dir, "q3c_poweroff_hold_60");
  uiScreenOffSoon(500600); save(dir, "q4_screen_off_notice");   // the menu's Screen off: what it says for a second before going dark
  uiOffNoticeTick(501700); uiScreenOff = false; uiAll = true;
  uiClearCard(); uiRecAvailable = false; uiMotion = true;
  // 13. looking something up: Neddy reads his book, flames flicker (thinking, no words yet)
  uiIdleOn = false; uiClearCard(); uiIdle.have = false; uiSetWords(""); uiSetHeard(""); uiSetMode(UI_THINK); uiMotion = true; uiNextBlink = 999999; uiNextGlance = 999999; uiAll = true;
  uiLookup(600000, true); uiTick(600050); save(dir, "l1_lookup");
  uiTick(600350); save(dir, "l2_lookup_flip");
  uiLookup(600400, false); uiSetMode(UI_READY); uiAll = true; uiTick(600450);
  // 14. the watch faces: 4:15 PM on Monday 9 Nov 2026 (analog, neon digital), with a battery and the weather
  uiClearCard(); uiSetMode(UI_READY); uiMotion = true; uiNextBlink = 999999; uiNextGlance = 999999;
  uiIdle.have = true; uiIdle.baseUtc = 1794262500u; uiIdle.baseMs = 700000; uiIdle.off = -360; uiIdle.after = 20; uiIdle.showW = true; uiIdle.showM = true;
  uiIdle.haveW = true; uiIdle.wt = 56; uiIdle.wi = UI_ICON_PARTLY; strcpy(uiIdle.ws, "Slight chance rain showers"); uiSetBattery(85, false, 0x28, 0x01);
  uiLastActive = 700000;
  for (int face = 1; face <= 3; face++) {
    uiFace = face; uiIdleOn = false; uiAll = true; uiTick(700100); uiTick(700000 + 20100); uiIdleMinute = -1; uiAll = true; uiTick(700000 + 20200);
    save(dir, face == 1 ? "f1_face_analog" : face == 2 ? "f2_face_neon" : "f3_face_neddy");
  }
  // The Neddy face at other times (his arms are the hands): 10:10, 2:45, 7:30 and 12:00, then times where the arms cross or point
  // down (both arms must be whole where they cross, and an arm pointing down goes behind him).
  {
    const uint32_t T = 1794219000u + 21600u;                         // 10:10
    const uint32_t at[11] = { T, T + 16500u, T + 33600u, T + 6600u, T + 10500u, T + 22200u, T + 37800u, T + 6300u, T + 28200u, T + 30000u, T + 26100u };
    const char *nm[11] = { "f3b_neddy_1010", "f3c_neddy_0245", "f3d_neddy_0730", "f3e_neddy_1200", "f3f_neddy_0105", "f3g_neddy_0420",
                           "f3h_neddy_0840", "f3i_neddy_1155", "f3j_neddy_0600", "f3k_neddy_0630", "f3l_neddy_0525" };
    for (int k = 0; k < 11; k++) {
      uiIdle.baseUtc = at[k]; uiIdle.baseMs = 700000; uiFace = 3; uiIdleOn = false; uiAll = true; uiTick(700100); uiTick(700000 + 20100); uiIdleMinute = -1; uiAll = true; uiTick(700000 + 20200);
      save(dir, nm[k]);
    }
    uiIdle.baseUtc = 1794262500u;
  }
  // The face picker: each face full size with its name and dots in the band at the bottom.
  for (int pg = 0; pg < UI_FACES; pg++) {
    uiFace = 1; uiIdleOn = false; uiActivity(730000 + pg * 100); uiClearCard(); uiNowMs = 730000 + pg * 100; uiMenuOpen(uiNowMs); uiShellGo(UI_SHL_FACE, pg); uiAll = true; uiTick(730010 + pg * 100);   // (the clock only moves forward)
    char nm[40]; snprintf(nm, sizeof nm, "p%d_face_picker", pg); save(dir, nm);
    uiClearCard();
  }
  uiFace = 0; uiIdleOn = false; uiIdle.have = false;
  // 15. the recording screens
  uiIdleOn = false; uiClearCard(); uiIdle.have = false; uiSetMode(UI_READY); uiAll = true; uiRecAvailable = true; uiFace = 0; uiRecMode = 3;
  uiRecRun(800200, 2530, 4680, 35); uiTick(800300); save(dir, "r1_recording");
  uiRecRun(800400, 2531, 4679, 35); uiTick(800500); save(dir, "r1b_recording_next_second");
  for (uint32_t e = 2546; e <= 2554; e++) { uiRecRun(800500 + e, e, 4680 - (e - 2530), 35); uiTick(800600 + e); }   // the bright dot passes under "Hold to stop"
  save(dir, "r1d_recording_dot_at_label");
  for (int k = 1; k <= 2; k++) { uiDrawStop(k * 0.5f); char nm[40]; snprintf(nm, sizeof nm, "r1c_stop_hold_%d", k * 50); save(dir, nm); }   // the hold's ring
  uiDrawStop(0);
  uiRecInfo(800500, "Sending to Neddy", "42 minutes", "Joining Wi-Fi, please wait", 0, ""); uiTick(800550); save(dir, "r2a_joining_wifi");
  uiRecInfo(800600, "Sending to Neddy", "42 minutes", "Please wait... 60%", 60, ""); uiTick(800700); save(dir, "r2_sending");
  uiRecInfo(800650, "Sending to Neddy", "42 minutes", "Finishing up... please wait", 100, ""); uiTick(800700); save(dir, "r2b_finishing");
  uiRecInfo(800800, "Sent", "42 minutes", "Your meeting is in Neddy", -1, "OK"); uiTick(800900); save(dir, "r3_sent");
  uiRecEnd(); uiRecAvailable = false;
#if NEDDY_ROUND
  // Auto-rotate: the same screen turned a quarter, half and three quarters; the marks stay next to the real buttons (small at 4, big at 1 o'clock).
  uiClearCard(); uiIdleOn = false; uiSetMode(UI_READY); uiSetWords(""); uiAll = true; uiTick(810000);
  for (int k = 1; k <= 3; k++) { uiTurn(k); uiTick(810000 + k); char nm[40]; snprintf(nm, sizeof nm, "t%d_turned_%d", k, k * 90); save(dir, nm); }
  uiTurn(0); uiTick(810010); save(dir, "t0_upright_again");
  // The busier screens, turned too, and a count of anything drawn under a mark (it must be 0): the launcher, Settings, a Record page,
  // and the recording screen, each at a quarter, half and three-quarter turn.
  {
    long under = 0;
    static uint32_t clk = 830000;                      // the watch's clock only moves forward (backwards reads as weeks of quiet)
    auto hidden = [&](const char *what) {              // draws the screen again without the marks and counts content where a mark sits
      bool was[FR_MARKS];
      for (int i = 0; i < FR_MARKS; i++) was[i] = frMarks[i].on;
      frHideMarks = true;
      uiAll = true; if (uiRec.state != UI_RECS_OFF) uiRec.full = true;
      uiTick(clk += 10);
      long n = 0;
      for (int i = 0; i < FR_MARKS; i++) {
        if (!was[i]) continue;
        const FrLayer *ls[2] = { &frMarks[i].arc, &frMarks[i].text };
        for (int j = 0; j < 2; j++) {
          const FrLayer &l = *ls[j];
          for (int y = 0; y < l.h; y++) for (int x = 0; x < l.w; x++) {
            if (l.a[y * l.w + x] < 40) continue;
            int gx, gy; frToGlass(frRot, l.x + x, l.y + y, &gx, &gy);
            uint16_t c = fb[gy * UI_W + gx];
            if (((c >> 11) & 31) + ((c >> 5) & 63) / 2 + (c & 31) > 6) n++;   // not black
          }
        }
      }
      frHideMarks = false;
      if (n) printf("UNDER A MARK: %s has %ld content pixels under a mark\n", what, n);
      under += n;
      uiAll = true; if (uiRec.state != UI_RECS_OFF) uiRec.full = true;
      uiTick(clk += 10);
    };
    struct Shot { const char *name; int kind; };
    const Shot shots[] = { { "launcher", 0 }, { "settings", 1 }, { "record", 2 }, { "recording", 3 }, { "info_wifi", 4 }, { "no_wifi", 5 } };
    for (const Shot &sh : shots) {
      for (int k = 0; k <= 3; k++) {
        uiTurn(k);
        uiRecEnd(); uiClearCard(); uiIdleOn = false; uiSetMode(UI_READY);
        uiActivity(clk += 10);
        if (sh.kind == 0) uiMenuOpen(clk);
        else if (sh.kind == 1) { uiMenuOpen(clk); uiShellGo(UI_SHL_SET, 0); }
        else if (sh.kind == 2) { uiMenuOpen(clk); uiShellGo(UI_SHL_REC, 2); }
        else if (sh.kind == 3) { uiRecAvailable = true; uiRecMode = 2; uiRecRun(clk += 10, 2530, 4680, 35); }
        else if (sh.kind == 4) { uiMenuOpen(clk); uiShellGo(UI_SHL_INFO, UI_INFO_WIFI); }
        else { uiSetNet(UI_NET_NONE); uiSetMode(UI_LINK); }
        uiAll = true; uiTick(clk += 10);
        char nm[48]; snprintf(nm, sizeof nm, "u%d_%s_turn%d", sh.kind, sh.name, k);
        save(dir, nm);
        hidden(nm);
      }
    }
    uiRecEnd(); uiClearCard(); uiSetNet(UI_NET_OK); uiSetMode(UI_READY); uiTurn(0); uiTick(clk += 10);
    // Adding a Wi-Fi: the setup screens with only BACK at the big button; nothing of the QR code or the words may sit under it.
    uiSetupAdding = true;
    const int stages[2] = { UI_SETUP_JOIN, UI_SETUP_BLE };
    const char *texts[2] = { "WIFI:T:WPA;S:Neddy-1A2B;P:k7m2q9xd;;", "https://neddy.neatoventures.com/watch-setup.html#n=5AFE&k=482913" };
    for (int i = 0; i < 2; i++) {
      uiSetupScreen(stages[i], "Neddy-1A2B", texts[i], "192.168.4.1");
      char nm[40]; snprintf(nm, sizeof nm, "w%d_add_%s", 6 + i, i ? "bluetooth" : "join"); save(dir, nm);
      frHideMarks = true;
      uiSetupScreen(stages[i], "Neddy-1A2B", texts[i], "192.168.4.1");
      frHideMarks = false;
      long n = 0;
      const FrLayer *ls[2] = { &frMarks[1].arc, &frMarks[1].text };
      for (int j = 0; j < 2 && frMarks[1].on; j++) {
        const FrLayer &l = *ls[j];
        for (int y = 0; y < l.h; y++) for (int x = 0; x < l.w; x++) {
          if (l.a[y * l.w + x] < 40) continue;
          int gx, gy; frToGlass(frRot, l.x + x, l.y + y, &gx, &gy);
          uint16_t c = fb[gy * UI_W + gx];
          if (((c >> 11) & 31) + ((c >> 5) & 63) / 2 + (c & 31) > 6) n++;
        }
      }
      if (!frMarks[1].on) printf("BACK MARK MISSING on %s\n", nm);
      if (n) printf("UNDER A MARK: %s has %ld content pixels under a mark\n", nm, n);
      under += n;
    }
    uiSetupAdding = false; uiMarksOff();
    printf("content under a mark: %ld\n", under);
  }
#endif
#ifdef SIM_SCENES
  // 16. Neddy's scenes: the recording screen in each mode, and the weather cards that get one; they move (frames go out as time passes).
  {
    uiFpsLevel = 2;                                          // Smooth, the default (an earlier part of this test chose Normal)
    static const char *const modes[4] = { "note", "idea", "meeting", "dream" };
    for (int m = 0; m < 4; m++) {
      uiRecEnd(); uiClearCard(); uiIdleOn = false; uiSetMode(UI_READY); uiRecAvailable = true; uiRecMode = m;
      uiRecRun(900000 + m * 10000, 2530, 4680, m == 3 ? 90 : 35); uiTick(900000 + m * 10000 + 5);
      int before = uiSceneFrames;
      for (int k = 1; k <= 40; k++) uiTick(900000 + m * 10000 + 5 + k * 25);   // a second of ticks
      char nm[48]; snprintf(nm, sizeof nm, "z%d_recording_%s", m, modes[m]); save(dir, nm);
      int got = uiSceneFrames - before;
      if (got < 6 || got > 9) printf("SCENE CHECK FAILED: recording %s showed %d frames in a second (the recorder plays at 8)\n", modes[m], got);
    }
    uiRecEnd(); uiRecAvailable = false;
    // `scene`: whether the card should get one. Storms and warnings keep the drawn picture, and so does a sky that would have to be
    // cut to fit beside the taller scene (a scene never costs words).
    struct W { const char *name, *place, *sky, *alert; int temp, feels, icon, hi, lo, rain; bool scene; };
    const W ws[] = {
      { "rain", "Chicago", "Light rain", "", 41, 34, UI_ICON_RAIN, 45, 36, 80, true },
      { "storm_alert", "Houston", "Chance showers and thunderstorms", "Flood Watch", 78, UI_NONE, UI_ICON_STORM, 84, 72, 70, false },
      { "long_sky_feels", "Tampa", "Slight chance rain showers then sunny", "", 88, 97, UI_ICON_SUN_RAIN, 91, 77, 20, false },
      { "long_sky_alone", "Tampa", "Slight chance rain showers then sunny", "", 88, UI_NONE, UI_ICON_SUN_RAIN, 91, 77, 20, true },
      { "cold", "Fargo", "Snow", "", -12, -25, UI_ICON_SNOW, -4, -18, 90, true },
      { "hot_warning", "Phoenix", "Sunny", "Excessive Heat Warning", 109, 112, UI_ICON_SUN, 114, 88, 0, false },
      { "hot", "Phoenix", "Sunny", "", 101, UI_NONE, UI_ICON_SUN, 104, 82, 0, true },
      { "sunny", "San Diego", "Sunny", "", 74, UI_NONE, UI_ICON_SUN, 77, 62, 0, true },
      { "cloudy_no_scene", "Seattle", "Cloudy", "", 55, UI_NONE, UI_ICON_CLOUD, 58, 49, 20, false },
    };
    uint32_t tw = 960000;
    for (const W &w : ws) {
      uiSetMode(UI_READY); uiSetWords("");
      uiShowWeather(tw, w.place, w.temp, w.feels, w.sky, w.icon, w.hi, w.lo, w.rain, w.alert); uiTick(tw);
      int before = uiSceneFrames;
      for (int k = 1; k <= 40; k++) uiTick(tw + k * 25);
      char nm[48]; snprintf(nm, sizeof nm, "z_weather_%s", w.name); save(dir, nm);
      int got = uiSceneFrames - before;
      bool wants = w.scene;
      if (wants && (got < 10 || got > 13)) printf("SCENE CHECK FAILED: weather %s showed %d frames in a second (Smooth plays at 12)\n", w.name, got);
      if (!wants && got) printf("SCENE CHECK FAILED: weather %s has no scene but showed %d frames\n", w.name, got);
      tw += 10000;
    }
    // Normal plays at 8; the battery saver keeps it still; a cleared card stops it.
    uiFpsLevel = 1; uiShowWeather(tw, "Chicago", 41, 34, "Light rain", UI_ICON_RAIN, 45, 36, 80, ""); uiTick(tw);
    { int b = uiSceneFrames; for (int k = 1; k <= 40; k++) uiTick(tw + k * 25); int got = uiSceneFrames - b;
      if (got < 6 || got > 9) printf("SCENE CHECK FAILED: Normal showed %d frames in a second (should be 8)\n", got); }
    tw += 10000; uiFpsLevel = 0; uiShowWeather(tw, "Chicago", 41, 34, "Light rain", UI_ICON_RAIN, 45, 36, 80, ""); uiTick(tw);
    { int b = uiSceneFrames; for (int k = 1; k <= 40; k++) uiTick(tw + k * 25); int got = uiSceneFrames - b;
      if (got) printf("SCENE CHECK FAILED: the battery saver showed %d frames (should keep the first, still)\n", got); }
    tw += 10000; uiFpsLevel = 2; uiShowWeather(tw, "Chicago", 41, 34, "Light rain", UI_ICON_RAIN, 45, 36, 80, ""); uiTick(tw);
    uiClearCard(); uiTick(tw + 10);
    { int b = uiSceneFrames; for (int k = 1; k <= 40; k++) uiTick(tw + 10 + k * 25); int got = uiSceneFrames - b;
      if (got) printf("SCENE CHECK FAILED: %d frames after the card went\n", got); }
    uiTick(tw + 2000);
    printf("scene frames shown: %d\n", uiSceneFrames);
  }
#endif
  // Wi-Fi setup screens
  uiSetupScreen(UI_SETUP_JOIN, "Neddy-1A2B", "WIFI:T:WPA;S:Neddy-1A2B;P:k7m2q9xd;;", "192.168.4.1"); save(dir, "w1_setup_join");
  uiSetupScreen(UI_SETUP_PAGE, "Neddy-1A2B", "http://192.168.4.1/", "192.168.4.1"); uiSetupDiag("reached watch: page 1  checks 3  other 2"); save(dir, "w2_setup_page");
  uiSetupScreen(UI_SETUP_BLE, "Neddy-5AFE", "https://neddy.neatoventures.com/watch-setup.html#n=5AFE&k=482913", ""); save(dir, "w0_setup_bluetooth");
  uiSetupScreen(UI_SETUP_BLE_PHONE, "Neddy-5AFE", "", ""); save(dir, "w0b_setup_bluetooth_phone");
  uiSetupScreen(UI_SETUP_TRYING, "Home Wi-Fi", "", ""); save(dir, "w3_setup_trying");
  uiSetupScreen(UI_SETUP_DONE, "Home Wi-Fi", "", ""); save(dir, "w4_setup_done");
  uiSetupScreen(UI_SETUP_FAIL, "Home Wi-Fi", "", ""); save(dir, "w5_setup_fail");
  uiSetupScreen(UI_SETUP_SAVED, "Mark's iPhone", "", ""); save(dir, "w8_setup_saved");
#if !NEDDY_ROUND
  uiSetupAdding = true;                               // adding another Wi-Fi from the menu (the round watch's are drawn above, with the BACK mark checked)
  uiSetupScreen(UI_SETUP_JOIN, "Neddy-1A2B", "WIFI:T:WPA;S:Neddy-1A2B;P:k7m2q9xd;;", "192.168.4.1"); save(dir, "w6_add_join");
  uiSetupScreen(UI_SETUP_BLE, "Neddy-5AFE", "https://neddy.neatoventures.com/watch-setup.html#n=5AFE&k=482913", ""); save(dir, "w7_add_bluetooth");
  uiSetupAdding = false;
#endif
#ifdef SIM_SCENES
  // 17. The start-up entrance: drawn at 30 frames a second of its own time, a few frames saved, the time each takes on this computer.
  {
    for (int i = 0; i < UI_W * UI_H; i++) fb[i] = 0;
    moEntranceStart();
    const uint32_t len = moEntranceLength();
    static const uint32_t keep[] = { 0, 300, 700, 1100, 1500, 2100, 2600, 3200, 3900 };
    int shown = 0; long px0 = blitPixels;
    auto t0 = std::chrono::steady_clock::now();
    for (uint32_t t = 0; t < len; t += 33) {
      if (!moEntranceDraw(t)) { printf("ENTRANCE CHECK FAILED: stopped at %u ms of %u\n", t, len); break; }
      shown++;
      for (uint32_t k : keep) if (t <= k && k < t + 33) { char nm[40]; snprintf(nm, sizeof nm, "e_entrance_%04u", k); save(dir, nm); }
    }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    printf("entrance: %u ms, %d frames, %.2f ms a frame here, %.0f KB sent a frame on average\n", len, shown, ms / shown,
           (blitPixels - px0) * 2.0 / 1024 / shown);
    if (moEntranceDraw(len)) printf("ENTRANCE CHECK FAILED: still drawing after its end\n");
  }
  // 17b. The goodbye (Turn off): he waves, lowers his hand, his jets light (one whoosh asked for) and he climbs off the top; his smoke
  // fades and it ends on a black screen.
  {
    for (int i = 0; i < UI_W * UI_H; i++) fb[i] = 0;
    moGoodbyeStart();
    const uint32_t len = moGoodbyeLength();
    static const uint32_t keep[] = { 600, 1500, 1800, 1950, 2100, 2250, 2400, 2550, 2700, 2850, 3000, 3300, 3600, 3900 };
    int whooshes = 0; uint32_t end = 0;
    for (uint32_t t = 0; t < len; t += 33) {
      if (!moGoodbyeDraw(t)) { end = t; break; }
      if (moWhooshDue) { whooshes++; moWhooshDue = 0; }
      for (uint32_t k : keep) if (t <= k && k < t + 33) { char nm[40]; snprintf(nm, sizeof nm, "g_goodbye_%04u", k); save(dir, nm); }
    }
    long lit = 0; for (int i = 0; i < UI_W * UI_H; i++) if (fb[i]) lit++;
    printf("goodbye: %u ms planned, ended at %u ms, %d whoosh, %ld lit pixels left\n", len, end ? end : len, whooshes, lit);
    if (whooshes != 1) printf("GOODBYE CHECK FAILED: %d whooshes, not 1\n", whooshes);
    if (lit) printf("GOODBYE CHECK FAILED: the screen isn't black at the end\n");
  }
  // 18. The low battery: the knock (with its three tinks), the cut, then tired beside the battery with what's left above it.
  {
    for (int i = 0; i < UI_W * UI_H; i++) fb[i] = 0;
    moBatteryStart(18);
    const uint32_t len = moBatteryLength();
    static const uint32_t keep[] = { 690, 1110, 1530, 1800, 3500, 4500, 5000, 6400 };
    int tinks = 0;
    for (uint32_t t = 0; t < len; t += 33) {
      if (!moBatteryDraw(t)) { printf("BATTERY CHECK FAILED: stopped at %u ms of %u\n", t, len); break; }
      if (moTinkDue) { tinks++; moTinkDue = 0; }
      for (uint32_t k : keep) if (t <= k && k < t + 33) { char nm[40]; snprintf(nm, sizeof nm, "b_battery_%04u", k); save(dir, nm); }
    }
    printf("battery moment: %u ms, %d knocks heard\n", len, tinks);
    if (tinks != 3) printf("BATTERY CHECK FAILED: %d knocks, not 3\n", tinks);
  }
  // 18b. Plugged in: his tea break beside the filling battery; and full: his cheer.
  {                                                    // the cheer's twinkles stay whole below the words (none clipped at the line)
    moChargeStart(100, true); int sx, sy; moChargePos(&sx, &sy);
    const MoClip &c = MO_CLIPS[MO_CHEER];
    for (int i = 0; i < 6; i++) {
      const float cy = sy + c.h / 2.0f + MO_TWINKLES[i][1], cx = sx + c.w / 2.0f + MO_TWINKLES[i][0], r = MO_TWINKLES[i][3];
      if (cy - r < MO_BAT_TEXT_BOTTOM || cx - r < 0 || cx + r >= UI_W || cy + r >= UI_H) printf("CHARGE CHECK FAILED: twinkle %d is cut off\n", i);
    }
  }
  for (int full = 0; full < 2; full++) {
    for (int i = 0; i < UI_W * UI_H; i++) fb[i] = 0;
    moChargeStart(full ? 100 : 64, full != 0);
    const uint32_t len = moChargeLength();
    static const uint32_t keep[] = { 0, 300, 900, 1200, 1700, 2500, 3300, 4100 };
    for (uint32_t t = 0; t < len; t += 33) {
      if (!moChargeDraw(t)) { printf("CHARGE CHECK FAILED: stopped at %u ms of %u\n", t, len); break; }
      for (uint32_t k : keep) if (t <= k && k < t + 33) { char nm[40]; snprintf(nm, sizeof nm, "c_%s_%04u", full ? "full" : "tea", k); save(dir, nm); }
    }
    printf("%s moment: %u ms\n", full ? "full" : "plugged-in", len);
    if (moChargeDraw(len)) printf("CHARGE CHECK FAILED: still drawing after its end\n");
  }
  // 18c. The first-run tour's screens (the mark at the button being taught comes from uiMarksFor).
  {
    const int steps[] = { UI_TOUR_HELLO, UI_TOUR_TALK, UI_TOUR_NICE, UI_TOUR_NONET, UI_TOUR_LATER, UI_TOUR_MENU, UI_TOUR_MENUNICE };
    const char *names[] = { "t1_hello", "t2_talk", "t3_nice", "t3b_nonet", "t3c_later", "t4_menu", "t5_menu_nice" };
    uiClearCard(); uiSetMode(UI_READY);
    uiTourStart(995000, "Sam");
    for (int i = 0; i < 7; i++) {
      for (int k = 0; k < UI_W * UI_H; k++) fb[k] = 0;
      uiTour.step = steps[i];
      uiMarksUpdate();
      if (!moTourDraw(steps[i], "Sam")) printf("TOUR CHECK FAILED: %s not drawn\n", names[i]);
      save(dir, names[i]);
#if NEDDY_ROUND
      if (steps[i] == UI_TOUR_MENU) {              // the pulse: only the mark's own box changes (the words stay)
        static uint16_t before[UI_W * UI_H]; memcpy(before, fb, sizeof(before));
        moTourPulse(1000, UI_AMBER); moTourPulse(1500, UI_AMBER);
        long changedFar = 0;
        for (int yy = 0; yy < UI_H; yy++) for (int xx = 0; xx < UI_W; xx++)
          if (fb[yy * UI_W + xx] != before[yy * UI_W + xx] && (xx - UI_CX) * (xx - UI_CX) + (yy - UI_CY) * (yy - UI_CY) < 180 * 180) changedFar++;
        if (changedFar) printf("TOUR CHECK FAILED: the pulse changed %ld pixels away from the rim\n", changedFar);
        save(dir, "t4b_menu_pulsed");
      }
#endif
    }
    for (int k = 0; k < UI_W * UI_H; k++) fb[k] = 0;
    uiTourStart(996000, ""); uiMarksUpdate(); moTourDraw(UI_TOUR_HELLO, ""); save(dir, "t1b_hello_noname");
    uiTourEnd(); uiMarksUpdate();
    for (int k = 0; k < UI_W * UI_H; k++) fb[k] = 0;
    uiMarksOff();                                   // as the sketch: the last screen has no button marks
    moChargeStart(100, true); moCh.title = "We did it!"; moCh.sub = "Ask me anything, any time.";
    for (uint32_t t = 0; moChargeDraw(t); t += 33) if (t <= 1200 && 1200 < t + 33) save(dir, "t6_bye");
  }
  // 19. A notice on paper: Neddy brings it (the knock, the sheet rising), then the card writes it on the sheet he holds.
  {
    uiOut.peek = moPeekDraw; uiPaperColour = MO_PAPER_565;
    uiFpsLevel = 2; uiNoticeIntroId[0] = 0;
    uiClearCard(); uiIdleOn = false; uiScreenOff = false; uiSetMode(UI_READY);
    uiShowNotice(990000, "pp1", "Time to head to the airport: Flight to Denver", "Today, 6:40 PM - Airlines usually want you there about 2 hours before departure.", true, "Neddy", true, 3600);
    if (!uiNoticeIntro) printf("NOTICE CHECK FAILED: a new notice on paper didn't ask for Neddy to bring it\n");
    int x, y, w, peekTop; uiPaperScreen(&x, &y, &w, &peekTop);
    moNoticeIntroStart(x, y, w, peekTop);
    const uint32_t len = moNoticeIntroLength();
    int tinks = 0;
    static const uint32_t keep[] = { 190, 610, 1030, 2120 };
    for (uint32_t t = 0; t < len; t += 33) {
      if (!moNoticeIntroDraw(t)) { printf("NOTICE CHECK FAILED: the intro stopped at %u ms of %u\n", t, len); break; }
      if (moTinkDue) { tinks++; moTinkDue = 0; }
      for (uint32_t k : keep) if (t <= k && k < t + 33) { char nm[40]; snprintf(nm, sizeof nm, "n_notice_intro_%04u", k); save(dir, nm); }
    }
    if (tinks != 3) printf("NOTICE CHECK FAILED: %d knocks, not 3\n", tinks);
    uiNoticeIntro = false; uiAll = true; uiTick(990000 + len + 40); save(dir, "n_notice_paper");
    // Seen before: straight to its sheet, no knock.
    uiClearCard(); uiNoticeWant = true; uiTick(990000 + len + 80); uiTick(990000 + len + 120);
    if (uiNoticeIntro) printf("NOTICE CHECK FAILED: a notice already brought asked for the knock again\n");
    uiShowNotice(990000 + len + 200, "pp2", "Add the receipt for Joe's Diner?", "", false, "Neddy", false, 600);
    uiNoticeIntro = false; uiAll = true; uiTick(990000 + len + 260); save(dir, "n_notice_paper_short");
    uiNoticeAct(UI_NOTICE_DISMISS);
    // The demo's sample heads-up (the same words as demoLoop in the sketch): it must fit whole.
    uiShowNotice(990000 + len + 400, "demo", "A demo heads-up", "When something needs you, I knock and hold it up like this.", false, "Neddy", false, 0);
    uiNoticeIntro = false; uiAll = true; uiTick(990000 + len + 460); save(dir, "n_demo_card");
    uiNoticeAct(UI_NOTICE_DISMISS); uiOut.peek = nullptr;
  }
#endif
  // An alarm ringing (2026-12-09): the time, its label, and the hold-to-stop button, empty and half held.
  {
    uiAlarmRing(1500000, 6, 30, "Gym bag by the door");
    uiAll = true; uiTick(1500000); save(dir, "al1_ringing");
    uiAlarmTouch(1500100, true); uiTick(1500100 + UI_ALARM_HOLD_MS / 2); save(dir, "al2_holding");
    uiAlarmTouch(1500100 + UI_ALARM_HOLD_MS / 2 + 10, false); uiAlarmTake();
    uiAlarmEnd(1500100 + UI_ALARM_HOLD_MS, UI_ALARM_STOPPED); uiAlarmTake();
    uiAlarmRing(1600000, 12, 5, "");
    uiAll = true; uiTick(1600000); save(dir, "al3_noon_nolabel");
    uiAlarmEnd(1600001, UI_ALARM_STOPPED); uiAlarmTake();
  }
  printf("odd-aligned windows: %ld\n", oddWindows);
  return 0;
}
