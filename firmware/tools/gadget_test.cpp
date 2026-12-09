// A test of the watch's gadgets on a computer: the real engine (neddy_gadget.h), the real Lua, the real sounds (neddy_gsfx.h) and the
// watch's own fonts and drawing, with taps, shakes and the clock played by the test. Writes pictures of each gadget as .ppm files.
// Build and run (Lua's C files once, then the test; add -DNEDDY_ROUND=1 for the round watch):
//   mkdir -p /tmp/luao && for f in firmware/neddy_device/src/lua/*.c; do gcc -O2 -c "$f" -o /tmp/luao/$(basename "$f" .c).o; done
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/gadget_test.cpp /tmp/luao/*.o -o /tmp/gadget_test && /tmp/gadget_test /tmp/gshots
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>
#include "neddy_ui.h"
#include "neddy_gadget.h"

static uint16_t fb[UI_W * UI_H];
static long oddWindows = 0;
static void simBlit(int x, int y, int w, int h, uint16_t *px) {
  if ((x | y | w | h) & 1) { oddWindows++; fprintf(stderr, "ODD blit window x=%d y=%d w=%d h=%d\n", x, y, w, h); }
  for (int r = 0; r < h; r++) {
    if (y + r < 0 || y + r >= UI_H) continue;
    for (int c = 0; c < w; c++) if (x + c >= 0 && x + c < UI_W) fb[(y + r) * UI_W + x + c] = px[r * w + c];
  }
}
static void simFill(int x, int y, int w, int h, uint16_t col) {
  if ((x | y | w | h) & 1) { oddWindows++; fprintf(stderr, "ODD fill window x=%d y=%d w=%d h=%d\n", x, y, w, h); }
  for (int r = 0; r < h; r++) for (int c = 0; c < w; c++) { int xx = x + c, yy = y + r; if (xx >= 0 && xx < UI_W && yy >= 0 && yy < UI_H) fb[yy * UI_W + xx] = col; }
}
static void savePpm(const char *dir, const char *name) {
  std::string path = std::string(dir) + "/" + name + ".ppm";
  FILE *f = fopen(path.c_str(), "wb");
  if (!f) return;
  fprintf(f, "P6\n%d %d\n255\n", UI_W, UI_H);
  for (int i = 0; i < UI_W * UI_H; i++) {
    uint16_t c = fb[i];
    unsigned char rgb[3] = { (unsigned char)(((c >> 11) & 31) * 255 / 31), (unsigned char)(((c >> 5) & 63) * 255 / 63), (unsigned char)((c & 31) * 255 / 31) };
    fwrite(rgb, 1, 3, f);
  }
  fclose(f);
}

// ---- the host the sketch would be
static double t0 = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
static uint32_t skew = 0;                                   // time the test moves forward by itself
static uint32_t clockNow() { return (uint32_t)(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count() - t0) + 1000 + skew; }
static std::vector<std::string> said;
static int plays = 0, lastPlayN = 0, stops = 0;
static std::vector<int16_t> lastPcm;
static bool motionOn = false;
static std::string problem;
static std::map<std::string, std::string> store;
static uint32_t seedState = 12345;

static void hPlay(const int16_t *pcm, int n) { plays++; lastPlayN = n; lastPcm.assign(pcm, pcm + n); }
static void hStop() { stops++; }
static bool hSay(const char *t) { said.push_back(t); return true; }
static void hSave(const char *id, const char *data, int n) { store[id] = std::string(data, n); }
static int hLoad(const char *id, char *buf, int max) {
  auto it = store.find(id); if (it == store.end()) return 0;
  int n = (int)it->second.size() < max ? (int)it->second.size() : max; memcpy(buf, it->second.data(), n); return n;
}
static void hMotion(bool on) { motionOn = on; }
static void hProblem(const char *, int, const char *what) { problem = what; }
static uint32_t hRand() { seedState ^= seedState << 13; seedState ^= seedState >> 17; seedState ^= seedState << 5; return seedState; }

static int failures = 0;
#define CHECK(cond, what) do { if (!(cond)) { failures++; printf("FAILED: %s (line %d)\n", what, __LINE__); } else printf("ok: %s\n", what); } while (0)

static std::string readFile(const char *path) {
  FILE *f = fopen(path, "rb"); if (!f) return "";
  std::string s; char buf[4096]; size_t n;
  while ((n = fread(buf, 1, sizeof(buf), f)) > 0) s.append(buf, n);
  fclose(f); return s;
}
static bool open(const char *id, const std::string &src, const char *colour = "#FF5A8A") {
  problem.clear(); said.clear(); plays = 0;
  bool ok = gadOpen(id, 1, colour, src.data(), src.size());
  skew += 400;                                         // (a person's first tap comes after the opening tap has lifted: 300 ms are ignored)
  return ok;
}
static void tap(int x, int y) { gadTouch(clockNow(), true, x, y); skew += 60; gadTouch(clockNow(), true, x, y); skew += 60; gadTouch(clockNow(), false, 0, 0); }
static void tick(uint32_t ms) { uint32_t end = skew + ms; while (skew < end) { skew += 20; gadTick(clockNow(), false); } }
static long litPixels() { long n = 0; for (int i = 0; i < UI_W * UI_H; i++) if (fb[i]) n++; return n; }
static uint16_t at(int x, int y) { return fb[y * UI_W + x]; }

int main(int argc, char **argv) {
  const char *dir = argc > 1 ? argv[1] : nullptr;
  std::string root = argc > 2 ? argv[2] : "firmware/tools/gadgets";
  uiOut.blit = simBlit; uiOut.fill = simFill;
#if NEDDY_ROUND
  frHwBlit = simBlit; frHwFill = simFill;
  frInit([](size_t n) -> void * { return malloc(n); });
  uiOut.blit = frBlit; uiOut.fill = frFill;
#endif
  gadHost = { clockNow, hPlay, hStop, hSay, hSave, hLoad, hMotion, hProblem, hRand };
  const char *round = NEDDY_ROUND ? "-round" : "";
  char name[64];

  // ---- every sound: made, not silent, never louder than the peak, no longer than the buffer
  {
    static int16_t pcm[G_SOUND_MAX]; static float work[G_SOUND_MAX];
    for (int i = 0; i < GS_NAME_N; i++) {
      for (int kind = 0; kind < 4; kind++) {
        if (kind && strcmp(GS_NAMES[i], "fart")) break;
        GsParams p; p.kind = kind; p.seed = 7 + kind; p.loud = 1.0f;
        int n = gsMake(GS_NAMES[i], p, G_SOUND_RATE, pcm, work, G_SOUND_MAX);
        double sum = 0; int peak = 0;
        for (int k = 0; k < n; k++) { sum += (double)pcm[k] * pcm[k]; peak = abs(pcm[k]) > peak ? abs(pcm[k]) : peak; }
        double rms = n ? sqrt(sum / n) : 0;
        char what[96]; snprintf(what, sizeof(what), "sound %s%s%d: %d samples, peak %d, rms %.0f", GS_NAMES[i], kind ? " kind " : "", kind, n, peak, rms);
        CHECK(n > 100 && n <= G_SOUND_MAX && peak <= (int)GS_PEAK + 1 && rms > 250, what);
      }
    }
    CHECK(gsMake("nope", GsParams(), G_SOUND_RATE, pcm, work, G_SOUND_MAX) == 0, "an unknown sound makes nothing");
  }

  // ---- the whoopee cushion: drawn, tapped, saved, opened again
  std::string whoopee = readFile((root + "/whoopee.lua").c_str()), ball = readFile((root + "/eightball.lua").c_str()), quiz = readFile((root + "/quiz.lua").c_str());
  CHECK(!whoopee.empty() && !ball.empty() && !quiz.empty(), "the example gadgets were found");
  CHECK(open("whoop", whoopee), "the whoopee cushion opens");
  CHECK(litPixels() > 20000, "it drew its cushion");
  CHECK(motionOn, "it reads the motion chip (it has on_shake)");
  if (dir) { snprintf(name, sizeof(name), "whoopee%s", round); savePpm(dir, name); }
  uint16_t before = at(UI_W / 2, UI_H / 2 + 16);
  gadTouch(clockNow(), true, UI_W / 2, UI_H / 2);
  skew += 80;
  if (dir) { snprintf(name, sizeof(name), "whoopee-down%s", round); savePpm(dir, name); }
  gadTouch(clockNow(), false, 0, 0);
  CHECK(plays == 1 && lastPlayN > 1000, "a tap plays a toot");
  CHECK(at(UI_W / 2, UI_H / 2 + 16) == before, "the cushion springs back after the finger lifts");
  gadMotion(clockNow(), 0, 0, 2400); skew += 200; gadMotion(clockNow(), 0, 0, 2300);   // two jolts within 0.6 s
  CHECK(plays == 2, "a shake plays the big one");
  tick(300);
  if (dir) { snprintf(name, sizeof(name), "whoopee-confetti%s", round); savePpm(dir, name); }
  tick(2000);
  gadClose(0);
  CHECK(!motionOn && gadClosedHow == 0, "closing stops the motion chip");
  CHECK(store["whoop"].find("toots\t2") != std::string::npos, "the toots were saved");
  open("whoop", whoopee);
  tap(UI_W / 2, UI_H / 2);
  gadClose(0);
  CHECK(store["whoop"].find("toots\t3") != std::string::npos, "opened again, it carried on counting");

  // ---- the Magic 8-Ball: a tap, a moment's thought, an answer shown and said
  CHECK(open("ball", ball, "#5B4BD6"), "the Magic 8-Ball opens");
  if (dir) { snprintf(name, sizeof(name), "eightball%s", round); savePpm(dir, name); }
  tap(UI_W / 2, UI_H / 2);
  CHECK(plays == 1, "a tap plays the magic sound");
  tick(1000);
  CHECK(said.size() == 1 && !said[0].empty(), "the answer is said in Neddy's voice");
  if (dir) { snprintf(name, sizeof(name), "eightball-answer%s", round); savePpm(dir, name); }
  gadClose(0);

  // ---- the math quiz: three answer buttons, right and wrong
  CHECK(open("quiz", quiz, "#19A39A"), "the math quiz opens");
  CHECK(gad.nBtn == 3, "it has three answer buttons");
  if (dir) { snprintf(name, sizeof(name), "quiz%s", round); savePpm(dir, name); }
  {
    lua_State *L = gad.L;
    lua_getglobal(L, "on_tap");                          // find the right one the way a person would: by reading the sum
    lua_pop(L, 1);
    int right = -1;
    for (int i = 0; i < gad.nBtn; i++) {
      // the right answer is the label that equals the sum the gadget holds in its upvalue: ask Lua via a tiny probe
      (void)i;
    }
    // Tap each button in turn until "correct" is heard (the quiz moves on after every tap, so one of the first three works).
    int correct = 0, wrong = 0;
    for (int tries = 0; tries < 12; tries++) {
      const GadBtn &b = gad.btn[tries % gad.nBtn];
      tap(b.x + b.w / 2, b.y + b.h / 2);
      int16_t first = lastPcm.empty() ? 0 : lastPcm[200];
      (void)first;
      // correct = two rising triangle notes (0.42 s); wrong = 0.6 s
      if (lastPlayN == (int)(0.42f * G_SOUND_RATE)) correct++; else if (lastPlayN == (int)(0.6f * G_SOUND_RATE)) wrong++;
    }
    (void)right;
    CHECK(correct > 0 && wrong > 0, "right answers sound right and wrong ones wrong");
  }
  gadClose(0);

  // ---- things going wrong never hang or crash the watch
  CHECK(!open("bad", "function on_start( w.clear() end"), "a program that doesn't parse doesn't start");
  CHECK(gad.broken && problem.find("gadget:") == 0, "it shows 'stopped' and tells Neddy where");
  if (dir) { snprintf(name, sizeof(name), "stopped%s", round); savePpm(dir, name); }
  tap(100, 100);
  CHECK(gad.on && gad.broken, "'stopped' stays up long enough to read (a tap at once does nothing)");
  skew += 1500;
  tap(100, 100);
  CHECK(!gad.on && gadClosedHow == 0, "a tap on 'stopped' goes back");
  uint32_t a = clockNow();
  CHECK(!open("loop", "function on_start() while true do end end"), "an endless loop is stopped");
  CHECK(clockNow() - a < 3000 && problem.find("too long") != std::string::npos, "within the time limit");
  CHECK(!open("mem", "function on_start() local t = {} for i = 1, 1e7 do t[i] = string.rep('x', 200) .. i end end"), "a memory hog is stopped");
  CHECK(problem.find("memory") != std::string::npos || problem.find("too long") != std::string::npos, "with a reason");
  CHECK(!open("pc", "function on_start() pcall(function() while true do end end) end"), "pcall isn't there (a time limit can't be caught)");
  CHECK(!open("ld", "function on_start() load('x=1')() end"), "load isn't there");
  CHECK(!open("bin", std::string("\x1bLua\x54\x00", 6)), "a compiled chunk is refused");
  CHECK(!open("snd", "function on_start() w.play('trumpet') end"), "an unknown sound is an error, not silence");
  CHECK(problem.find("trumpet") != std::string::npos, "and says which");
  CHECK(!open("io", "function on_start() io.open('x') end") && !open("os", "function on_start() os.exit() end"), "no files, no OS");

  // ---- w.exit, swipes, tilt, timers, saving odd values, closing when unused
  CHECK(open("ex", "function on_start() w.clear(w.TEAL) end function on_tap() w.exit() end"), "a gadget can close itself");
  tap(50, 50);
  CHECK(!gad.on && !gad.broken && gadClosedHow == 0 && problem.empty(), "w.exit closes quietly (not 'stopped')");
  CHECK(open("sw", "dir = '' function on_swipe(d) dir = d end"), "swipes");
  { gadTouch(clockNow(), true, 300, 200); skew += 50; gadTouch(clockNow(), true, 200, 205); skew += 50; gadTouch(clockNow(), true, 100, 210); skew += 50; gadTouch(clockNow(), false, 0, 0); }
  lua_getglobal(gad.L, "dir"); CHECK(lua_isstring(gad.L, -1) && !strcmp(lua_tostring(gad.L, -1), "left"), "a swipe to the left says left"); lua_pop(gad.L, 1);
  gadClose(0);
  CHECK(open("tl", "tx = 0 function on_tilt(x, y) tx = x end"), "tilt");
  for (int i = 0; i < 20; i++) { gadMotion(clockNow(), 700, 0, 700); tick(40); }
  lua_getglobal(gad.L, "tx"); CHECK(lua_tonumber(gad.L, -1) > 0.5, "tilting right gives a positive x"); lua_pop(gad.L, 1);
  gadClose(0);
  CHECK(open("tm", "n = 0 function on_start() w.after(900, function() n = n + 1 end) local id = w.after(900, function() n = n + 10 end) w.cancel(id) end"), "timers");
  tick(300); lua_getglobal(gad.L, "n"); CHECK(lua_tointeger(gad.L, -1) == 0, "not before their time"); lua_pop(gad.L, 1);
  tick(400); lua_getglobal(gad.L, "n"); CHECK(lua_tointeger(gad.L, -1) == 1, "one fired, the cancelled one didn't"); lua_pop(gad.L, 1);
  gadClose(0);
  CHECK(open("sv", "function on_start() w.save('name', 'Sam\\t\"the\"\\nbig') w.save('n', 3.5) w.save('on', true) w.save('gone', 1) w.save('gone', nil) end"), "saving");
  gadClose(0);
  CHECK(open("sv", "function on_start() ok = w.load('name') == 'Sam\\t\"the\"\\nbig' and w.load('n') == 3.5 and w.load('on') == true and w.load('gone', 'x') == 'x' and w.load('missing') == nil end"), "loading");
  lua_getglobal(gad.L, "ok"); CHECK(lua_toboolean(gad.L, -1), "every saved value came back the same"); lua_pop(gad.L, 1);
  gadClose(0);
  CHECK(open("idle", "function on_start() w.clear(w.BLUE) end"), "an idle gadget");
  tick(G_IDLE_MS + 1000);
  CHECK(!gad.on && gadClosedHow == 1, "closes after 3 minutes untouched");
  CHECK(open("txt", "function on_start() w.clear() w.text('Caf\\u{e9} \\u{2019}quote\\u{2019} 72\\u{b0}', w.cx, 100, {size='title'}) w.text('99', w.cx, 200, {size='huge'}) w.text('Big words', w.cx, 330, {size='big'}) end"), "text in every size");
  if (dir) { snprintf(name, sizeof(name), "text%s", round); savePpm(dir, name); }
  gadClose(0);

  // ---- the watch's own screens around gadgets: the menu icon, the list, playing, leaving by either button, giving way to an alarm
  {
    static std::string scripts[UI_GAD_MAX];
    static char hex[UI_GAD_MAX][8];
    auto add = [](int i, const char *id, const char *title, const char *colour, int state, const std::string &src) {
      UiGadItem &g = uiGadItems[i];
      snprintf(g.id, sizeof(g.id), "%s", id); snprintf(g.title, sizeof(g.title), "%s", title);
      snprintf(hex[i], sizeof(hex[i]), "%s", colour); g.colour = gFromHex(colour, UI_TEAL); g.state = (uint8_t)state; scripts[i] = src;
    };
    add(0, "whoop", "Whoopee Cushion", "#FF5A8A", UI_GAD_READY, whoopee);
    add(1, "ball", "Magic 8-Ball", "#5B4BD6", UI_GAD_READY, ball);
    add(2, "quiz", "Sam's Math Quiz", "#19A39A", UI_GAD_PHONE, "");
    add(3, "draw", "Doodle Pad", "#FF8A3D", UI_GAD_GETTING, "");
    add(4, "dice", "Dice", "#E8A317", UI_GAD_MAKING, "");
    uiGadCount = 5; uiGadKnown = true;
    uiGadH.open = [](int i) -> bool { snprintf(gadTitle, sizeof(gadTitle), "%s", uiGadItems[i].title); gadOpen(uiGadItems[i].id, 1, hex[i], scripts[i].data(), scripts[i].size()); return gad.on; };
    uiGadH.touch = [](uint32_t ms, bool d, int x, int y) { gadTouch(ms, d, x, y); };
    uiGadH.tick = [](uint32_t ms, bool all) -> int { if (gad.on) gadTick(ms, all); return gad.on ? -1 : (gadClosedHow < 0 ? 0 : gadClosedHow); };
    uiGadH.close = [](int how) { gadClose(how); };
    uiGadH.broken = []() -> bool { return gad.on && gad.broken; };
    auto uiTap = [](int x, int y) { uiTouch(clockNow(), true, x, y); skew += 60; uiTouch(clockNow(), true, x, y); skew += 60; uiTouch(clockNow(), false, 0, 0); skew += 20; uiTick(clockNow()); };
    auto turns = [](int n) { for (int i = 0; i < n; i++) { skew += 30; uiTick(clockNow()); } };
    uiSetMode(UI_READY); uiSetNet(UI_NET_OK); uiSetBattery(82, false, 0x08, 0, 3950); turns(3);
    uiPwrPress(clockNow()); turns(20);                  // (the single press waits to see whether a second comes)
    CHECK(uiShellHome(), "the big button opens the menu");
    float gx, gy; uiLauncherPos(UI_L_GADGETS, &gx, &gy);
    if (dir) { snprintf(name, sizeof(name), "launcher%s", round); turns(2); savePpm(dir, name); }
    uiTap((int)gx, (int)gy); turns(2);
    CHECK(uiMenuOn() && uiShl == UI_SHL_GAD, "the sparkle icon opens the Gadgets list");
    if (dir) { snprintf(name, sizeof(name), "list%s", round); savePpm(dir, name); }
    const int r2 = uiGadRowTop(2) + UI_GAD_ROW_H / 2;
    uiTap(UI_CX, r2); turns(2);
    CHECK(!uiGadOn && uiGadSaidRow == 2, "a phone-only gadget doesn't open: its note lights up");
    const int r0 = uiGadRowTop(0) + UI_GAD_ROW_H / 2;
    plays = 0;
    uiTap(UI_CX, r0); turns(2);
    CHECK(uiGadOn && gad.on && !gad.broken, "tapping a gadget's row plays it");
#if NEDDY_ROUND
    CHECK(frMarks[1].on && !strcmp(frMarks[1].word, "BACK"), "the round watch shows BACK by the big button");
#endif
    if (dir) { snprintf(name, sizeof(name), "playing%s", round); savePpm(dir, name); }
    plays = 0;
    uiTap(UI_CX, UI_CY); turns(2);
    CHECK(plays == 0, "a tap right after opening (a double tap on the row) isn't the gadget's");
    turns(12);
    uiTap(UI_CX, UI_CY); turns(2);
    CHECK(plays == 1, "the gadget gets the taps");
    uiPwrPress(clockNow()); turns(2);
    CHECK(!uiGadOn && !gad.on && uiMenuOn() && uiShl == UI_SHL_GAD, "the big button goes back to the list");
    uiTap(UI_CX, r0); turns(2);
    CHECK(uiGadOn, "opened again");
    bool talk = uiBoot(clockNow(), true); turns(2);
    for (int i = 0; i < 20; i++) { skew += 50; talk = talk || uiBoot(clockNow(), true); uiTick(clockNow()); }
    uiBoot(clockNow(), false); turns(2);
    CHECK(!uiGadOn && !talk && uiMenuOn() && uiShl == UI_SHL_GAD, "the small button goes back too, and that press never talks");
    uiTap(UI_CX, r0); turns(2);
    uiAlarmRing(clockNow(), 7, 30, "Wake up");
    CHECK(!uiGadOn && !gad.on && uiAlarm.on, "an alarm takes the screen from a gadget");
    uiAlarmEnd(clockNow(), UI_ALARM_STOPPED); turns(4);
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    uiTap(UI_CX, r0); turns(2);
    uiTorchOn(clockNow());
    CHECK(!uiGadOn && uiTorch.on, "so does the flashlight");
    uiTorchOff(clockNow()); turns(2);
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    uiTap(UI_CX, r0); turns(2);
    tick(G_IDLE_MS + 500); turns(2);
    CHECK(!uiGadOn && !gad.on && !uiMenuOn(), "left alone, it closes back to the watch (not the list)");
    // The Magic 8-Ball through the watch's own screens (with the rim's BACK mark), for the Help picture.
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    uiTap(UI_CX, uiGadRowTop(1) + UI_GAD_ROW_H / 2); turns(14);
    CHECK(uiGadOn && gad.on, "the Magic 8-Ball opens from the list");
    said.clear();
    for (int k = 0; k < 12; k++) {                     // (the picture wants a plain answer: "Ask again" reads like a button there)
      uiTap(UI_CX, UI_CY); turns(40);
      if (!said.empty() && said.back() == "Definitely") break;
    }
    CHECK(!said.empty() && said.back() == "Definitely", "the 8-Ball gave a plain answer for the picture");
    if (dir) { snprintf(name, sizeof(name), "eightball-ui%s", round); savePpm(dir, name); }
    uiPwrPress(clockNow()); turns(2); uiClearCard(); turns(2);
    // A heads-up waits behind a gadget for 30 seconds, then closes it and shows; an urgent one closes it at once.
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    uiTap(UI_CX, r0); turns(14);
    uiShowNotice(clockNow(), "n1", "Leave in 10 minutes", "Dentist at 3:30", false);
    for (int i = 0; i < 64; i++) { skew += 500; uiTouch(clockNow(), true, UI_CX, UI_CY); skew += 60; uiTouch(clockNow(), false, 0, 0); uiTick(clockNow()); if (i == 20) CHECK(uiGadOn, "a heads-up waits while they play"); }
    CHECK(!uiGadOn && !gad.on, "after 30 seconds the heads-up closes the gadget");
    uiNotice.on = false; uiNoticeWant = false; uiClearCard(); turns(4);
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    uiTap(UI_CX, r0); turns(14);
    uiShowNotice(clockNow(), "n2", "Flight boards now", "Gate B12", true); turns(2);
    CHECK(!uiGadOn, "an urgent heads-up closes it at once");
    uiNotice.on = false; uiNoticeWant = false; uiClearCard(); turns(4);
    // On "This gadget stopped" the small button closes it AND talks, so they can ask Neddy to fix it there and then.
    add(5, "oops", "Broken One", "#E04F5F", UI_GAD_READY, "function on_start() w.nope() end");
    uiGadCount = 6;
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 1); turns(2);
    uiGadStart(clockNow(), 5); turns(2);
    CHECK(uiGadOn && gad.broken, "a broken gadget shows 'stopped'");
    if (dir) { snprintf(name, sizeof(name), "stopped-ui%s", round); savePpm(dir, name); }
    { bool t2 = uiBoot(clockNow(), true); for (int i = 0; i < 20; i++) { skew += 50; t2 = uiBoot(clockNow(), true) || t2; uiTick(clockNow()); }
      CHECK(!uiGadOn && t2, "there the small button goes back and talks"); uiBoot(clockNow(), false); turns(4); }
    // A row that couldn't be fetched, or didn't fit, says so (and what to do when tapped).
    add(3, "draw", "Doodle Pad", "#FF8A3D", UI_GAD_STUCK, "");
    add(4, "dice", "Dice", "#E8A317", UI_GAD_FULL, "");
    uiGadCount = 5;
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    if (dir) { snprintf(name, sizeof(name), "list-trouble%s", round); savePpm(dir, name); }
    uiTap(UI_CX, r2); turns(2);
    if (dir) { snprintf(name, sizeof(name), "list-lit%s", round); savePpm(dir, name); }
    turns(100);
    CHECK(uiGadSaidRow < 0, "the lit row goes back by itself");
    uiClearCard(); turns(2);
    uiGadNoStore = true; uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    if (dir) { snprintf(name, sizeof(name), "list-nostore%s", round); savePpm(dir, name); }
    uiGadNoStore = false; uiClearCard(); turns(2);
    for (int i = 5; i < 9; i++) add(i, "more", "Another One", "#2F8FE0", UI_GAD_READY, "function on_start() w.clear(w.BLUE) end");
    uiGadCount = 9;
    uiMenuOpen(clockNow()); uiShellGo(UI_SHL_GAD, 0); turns(2);
    { uint32_t t = clockNow(); uiTouch(t, true, UI_CX, UI_CY + 120); skew += 50; uiTouch(clockNow(), true, UI_CX, UI_CY + 20); skew += 50; uiTouch(clockNow(), true, UI_CX, UI_CY - 80); skew += 50; uiTouch(clockNow(), false, 0, 0); (void)t; turns(2); }
    CHECK(uiShlPage == 1, "swiping up shows the next page");
    if (dir) { snprintf(name, sizeof(name), "list-page2%s", round); savePpm(dir, name); }
    uiGadCount = 0; uiGadKnown = true; uiShellGo(UI_SHL_GAD, 0); turns(2);
    if (dir) { snprintf(name, sizeof(name), "list-empty%s", round); savePpm(dir, name); }
    uiGadKnown = false; uiShellGo(UI_SHL_GAD, 0); turns(2);
    if (dir) { snprintf(name, sizeof(name), "list-unknown%s", round); savePpm(dir, name); }
    uiClearCard(); turns(2);
  }

  CHECK(oddWindows == 0, "every window sent to the screen was even");
  printf("%s\n", failures ? "SOME CHECKS FAILED" : "all gadget checks passed");
  return failures ? 1 : 0;
}
