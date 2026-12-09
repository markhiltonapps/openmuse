// neddy_gadget.h: gadgets on the watch (owner, 2026-12-09). A gadget is a small Lua program the server's strong model writes
// together with the phone version ("a whoopee cushion", "a Magic 8-Ball"); the watch keeps it in its own flash and runs it here,
// so it works without Wi-Fi and every tap, shake and sound is instant.
//
// The program only gets what a toy needs, all through the table `w` (the list the server's guide and check use is the same:
// apps/server/src/gadgets/watch.ts, and tests/gadget-watch.test.ts checks they agree):
//   drawing into the gadget's own picture (shapes, text, buttons), sounds made on the watch (neddy_gsfx.h), Neddy's voice saying a
//   line (through the server, only while connected), shake and tilt, timers, and a few saved values. No files, no network, no OS,
//   no loading code (Lua's base, string, table, math and coroutine libraries only; text chunks only, never compiled ones).
// Each event (a tap, a tick, a timer...) may run for G_EVENT_MS at most and the program may use G_MEM_MAX of memory; over either,
// or any error, the gadget stops with a plain "stopped working" screen and the watch tells Neddy what went wrong.
//
// A gadget defines the events it wants (all optional):
//   on_start()            once, when it opens: draw the first screen here
//   on_tap(x, y, id)      a finger lifted without sliding; id = the w.button under it, or nil
//   on_down(x, y, id)     a finger touched;  on_up(x, y, id) it lifted
//   on_swipe(dir)         "left", "right", "up" or "down"
//   on_shake()            the watch was shaken;  on_tilt(x, y) about 15 times a second, each -1..1
//   on_tick(ms)           about 30 times a second, with the ms since the last one
// Both buttons leave the gadget (back to the Gadgets list); it also closes after 3 minutes with nobody touching, shaking or tilting it
// (w.keep(minutes) gives a timer, stopwatch or slow game up to 30).
//
// Portable like neddy_ui.h (no Arduino here): the watch and firmware/tools/gadget_test.cpp build this same file. The sketch gives it
// a GadHost (sound, voice, saving, motion, the clock) and the UI's hooks (uiGadH in neddy_ui.h) call gadTouch/gadTick/gadClose.
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include "src/lua/lua.hpp"
#include "neddy_gsfx.h"
#if defined(ARDUINO_ARCH_ESP32)
#include <esp_heap_caps.h>
#endif

#define G_SCRIPT_MAX (32 * 1024)        // the biggest program the watch takes (the server's check holds them under this too)
#define G_MEM_MAX (512 * 1024)          // the memory a program may use (in PSRAM)
#define G_EVENT_MS 250                  // one event may run this long
#define G_START_MS 800                  // loading the program and on_start together
#define G_IDLE_MS (3UL * 60UL * 1000UL) // nobody touched or shook it this long: it closes
#define G_TICK_MS 33                    // on_tick about 30 times a second
#define G_TILT_MS 66                    // on_tilt about 15 times a second
#define G_BUTTONS 24
#define G_TIMERS 16
#define G_SAVE_MAX 4096                 // what w.save can keep, all keys together
#define G_SAVE_EVERY_MS 10000           // saved values reach flash at most this often (and when it closes)
#define G_SOUND_RATE 16000.0f
#define G_SOUND_MAX ((int)(GS_MAX_SECONDS * G_SOUND_RATE))
#define G_CONFETTI 90
#define G_CONFETTI_MS 1800

// What the sketch gives the engine.
struct GadHost {
  uint32_t (*now)();                                              // milliseconds
  void (*play)(const int16_t *pcm, int n);                        // replaces any gadget sound still playing
  void (*stopSound)();
  bool (*say)(const char *text);                                  // Neddy's voice says it (false: not connected)
  void (*save)(const char *id, const char *data, int n);
  int (*load)(const char *id, char *buf, int max);                // bytes read, 0 for none
  void (*motion)(bool on);                                        // start/stop reading the motion chip for gadMotion
  void (*problem)(const char *id, int version, const char *what); // the gadget stopped: tell Neddy (so it can be fixed)
  uint32_t (*rand32)();
};
static GadHost gadHost = {};
// What the sketch keeps for each gadget in the list (here, not in the sketch, so Arduino's generated prototypes can see it): the
// version Neddy has, the one stored on the watch (0 none), r on the watch / m being made / p phone only, and its colour "#RRGGBB".
struct GadRow { int v; int have; char state; char colour[8]; uint8_t trouble; };   // (trouble: 1 couldn't get it yet, 2 no room left)

// ------------------------------------------------------------------ state
struct GadBtn { int x, y, w, h, r; uint16_t fill, ink; int size; char id[24]; char label[40]; };
struct GadTimer { uint32_t at; int ref; int id; };
struct GadBit { float x, y, vx, vy, spin; uint16_t col; uint8_t w, h; };
static struct {
  bool on, broken, heldEarly;   // (heldEarly: a finger that came down before "stopped" could be dismissed; ignored until it lifts)
  lua_State *L;
  char id[24]; int version; uint16_t accent;
  uint16_t *base, *show;                // the picture the gadget draws in; the one shown while confetti falls over it
  int dirty0, dirty1;                   // rows changed since the last present (dirty0 > dirty1: nothing)
  size_t mem; bool memOver;
  uint32_t evStart, evLimit;
  uint32_t openedAt, lastTick, lastPerson, lastTilt, idleMs, brokenAt;
  bool hasTick, hasShake, hasTilt;
  GadBtn *btn; int nBtn;                 // (G_BUTTONS of them, in PSRAM)
  GadTimer tmr[G_TIMERS]; int nextTimer;
  bool down; int x0, y0, x, y; uint32_t downAt; int downBtn; char downId[24]; bool pressedDrawn;
  float tx, ty; int bumps; uint32_t bumpAt, shakeAt;
  int saveRef; bool saveDirty; uint32_t savedAt;
  uint32_t sayAt[20]; int sayN;
  GadBit *bits; uint32_t confettiUntil, confettiAt;   // (G_CONFETTI, in PSRAM)
  int16_t *pcm; float *work;
  char *saveBuf;                         // saved values on their way to or from flash (PSRAM: the chip's own memory is for the radios)
  char why[100];
} gad = {};
static int gadClosedHow = -1;            // set when it closes (0 a button, 1 nobody used it, 2 something else took the screen); the UI reads it

// ------------------------------------------------------------------ memory
static void *gadAllocRaw(size_t n) {
#if defined(ARDUINO_ARCH_ESP32)
  return heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#else
  return malloc(n);
#endif
}
// Lua's memory comes from PSRAM (the chip's own memory is for Bluetooth, Wi-Fi and secure connections), and stops at G_MEM_MAX.
static void *gadLuaAlloc(void *ud, void *ptr, size_t osize, size_t nsize) {
  (void)ud;
  if (!ptr) osize = 0;
  if (nsize == 0) {
#if defined(ARDUINO_ARCH_ESP32)
    heap_caps_free(ptr);
#else
    free(ptr);
#endif
    gad.mem -= osize;
    return nullptr;
  }
  if (gad.mem - osize + nsize > G_MEM_MAX) { gad.memOver = true; return nullptr; }
#if defined(ARDUINO_ARCH_ESP32)
  void *p = heap_caps_realloc(ptr, nsize, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#else
  void *p = realloc(ptr, nsize);
#endif
  if (p) gad.mem = gad.mem - osize + nsize;
  return p;
}
static bool gadBuffers() {
  if (!gad.base) gad.base = (uint16_t *)gadAllocRaw((size_t)UI_W * UI_H * 2);
  if (!gad.show) gad.show = (uint16_t *)gadAllocRaw((size_t)UI_W * UI_H * 2);
  if (!gad.pcm) gad.pcm = (int16_t *)gadAllocRaw((size_t)G_SOUND_MAX * 2);
  if (!gad.work) gad.work = (float *)gadAllocRaw((size_t)G_SOUND_MAX * sizeof(float));
  if (!gad.saveBuf) gad.saveBuf = (char *)gadAllocRaw(G_SAVE_MAX);
  if (!gad.btn) gad.btn = (GadBtn *)gadAllocRaw(sizeof(GadBtn) * G_BUTTONS);
  if (!gad.bits) gad.bits = (GadBit *)gadAllocRaw(sizeof(GadBit) * G_CONFETTI);
  return gad.base && gad.show && gad.pcm && gad.work && gad.saveBuf && gad.btn && gad.bits;
}
static uint32_t gadNow() { return gadHost.now ? gadHost.now() : 0; }

// ------------------------------------------------------------------ drawing into the picture
static inline void gDirty(int y0, int y1) {
  if (y0 < 0) y0 = 0;
  if (y1 > UI_H - 1) y1 = UI_H - 1;
  if (y0 > y1) return;
  if (gad.dirty0 > gad.dirty1) { gad.dirty0 = y0; gad.dirty1 = y1; return; }
  if (y0 < gad.dirty0) gad.dirty0 = y0;
  if (y1 > gad.dirty1) gad.dirty1 = y1;
}
static inline uint16_t gBlend(uint16_t d, uint16_t s, int a) {
  if (a >= 255) return s;
  if (a <= 0) return d;
  int dr = d >> 11, dg = (d >> 5) & 63, db = d & 31, sr = s >> 11, sg = (s >> 5) & 63, sb = s & 31;
  return (uint16_t)(((dr + (sr - dr) * a / 255) << 11) | ((dg + (sg - dg) * a / 255) << 5) | (db + (sb - db) * a / 255));
}
static inline void gPut(uint16_t *fb, int x, int y, uint16_t c, int a) {
  if ((unsigned)x >= (unsigned)UI_W || (unsigned)y >= (unsigned)UI_H) return;
  uint16_t *p = fb + y * UI_W + x;
  *p = gBlend(*p, c, a);
}
static void gSpan(uint16_t *fb, int x0, int x1, int y, uint16_t c) {   // x0..x1-1, fully covered
  if ((unsigned)y >= (unsigned)UI_H) return;
  if (x0 < 0) x0 = 0;
  if (x1 > UI_W) x1 = UI_W;
  uint16_t *p = fb + y * UI_W;
  for (int x = x0; x < x1; x++) p[x] = c;
}
static inline int gCover(float d) { float c = 0.5f - d; return c <= 0 ? 0 : c >= 1 ? 255 : (int)(c * 255.0f); }
static void gClear(uint16_t c) {
  for (int i = 0; i < UI_W * UI_H; i++) gad.base[i] = c;
  gDirty(0, UI_H - 1);
}
// A filled box with rounded corners (r = 0: square). Its straight edges sit on whole pixels; the corners are smoothed.
static void gRect(uint16_t *fb, int x, int y, int w, int h, int r, uint16_t c) {
  if (w <= 0 || h <= 0) return;
  if (r * 2 > w) r = w / 2;
  if (r * 2 > h) r = h / 2;
  if (r < 0) r = 0;
  for (int j = 0; j < h; j++) {
    int yy = y + j;
    if ((unsigned)yy >= (unsigned)UI_H) continue;
    if (j >= r && j < h - r) { gSpan(fb, x, x + w, yy, c); continue; }
    float cy = j < r ? r - 0.5f : h - r - 0.5f;           // the corner circle's centre row (inside the box)
    float dy = (j + 0.5f) - (cy + 0.5f);
    for (int i = 0; i < r; i++) {                          // the two corner pieces of this row
      float dx = (r - 0.5f) - (i + 0.5f) + 0.5f;
      float d = sqrtf(dx * dx + dy * dy) - r;
      int a = gCover(d);
      if (a) { gPut(fb, x + i, yy, c, a); gPut(fb, x + w - 1 - i, yy, c, a); }
    }
    gSpan(fb, x + r, x + w - r, yy, c);
  }
  gDirty(y, y + h);
}
// A box's outline, t thick: only the band round the edge is measured (the rows near the top and bottom, the columns near the sides).
static void gFrame(uint16_t *fb, int x, int y, int w, int h, int r, int t, uint16_t c) {
  if (w <= 0 || h <= 0 || t <= 0) return;
  if (r * 2 > w) r = w / 2;
  if (r * 2 > h) r = h / 2;
  const float hx = w * 0.5f, hy = h * 0.5f, cx = x + hx, cy = y + hy;
  const int band = t + r + 2;
  auto one = [&](int xx, int yy) {
    float px = fabsf(xx + 0.5f - cx) - (hx - r), py = fabsf(yy + 0.5f - cy) - (hy - r);
    float ox = px > 0 ? px : 0, oy = py > 0 ? py : 0;
    float inner = px > py ? px : py;
    float outside = sqrtf(ox * ox + oy * oy) + (inner < 0 ? inner : 0) - r;   // the rounded box's distance (negative inside)
    int a = gCover(fabsf(outside + t * 0.5f) - t * 0.5f);
    if (a) gPut(fb, xx, yy, c, a);
  };
  for (int yy = y; yy < y + h; yy++) {
    if ((unsigned)yy >= (unsigned)UI_H) continue;
    if (yy < y + band || yy >= y + h - band) { for (int xx = x; xx < x + w; xx++) one(xx, yy); continue; }
    for (int xx = x; xx < x + band && xx < x + w; xx++) one(xx, yy);
    for (int xx = x + w - band; xx < x + w; xx++) if (xx >= x + band) one(xx, yy);
  }
  gDirty(y, y + h);
}
// A smooth disc: the middle of each row filled at once, only its two ends measured.
static void gCircle(uint16_t *fb, float cx, float cy, float r, uint16_t c) {
  if (r <= 0) return;
  int y0 = (int)floorf(cy - r - 1), y1 = (int)ceilf(cy + r + 1);
  for (int y = y0; y <= y1; y++) {
    if ((unsigned)y >= (unsigned)UI_H) continue;
    float dy = y + 0.5f - cy;
    float outer = (r + 1) * (r + 1) - dy * dy;
    if (outer <= 0) continue;
    float in = (r - 1) * (r - 1) - dy * dy;
    int xo0 = (int)floorf(cx - sqrtf(outer)), xo1 = (int)ceilf(cx + sqrtf(outer));
    int xi0 = in > 0 ? (int)ceilf(cx - sqrtf(in)) : xo1, xi1 = in > 0 ? (int)floorf(cx + sqrtf(in)) : xo1;
    if (xi0 < xi1) gSpan(fb, xi0, xi1, y, c);
    for (int x = xo0; x < (xi0 < xi1 ? xi0 : xo1); x++) { float dx = x + 0.5f - cx; gPut(fb, x, y, c, gCover(sqrtf(dx * dx + dy * dy) - r)); }
    if (xi0 < xi1) for (int x = xi1; x < xo1; x++) { float dx = x + 0.5f - cx; gPut(fb, x, y, c, gCover(sqrtf(dx * dx + dy * dy) - r)); }
  }
  gDirty(y0, y1);
}
static void gRing(uint16_t *fb, float cx, float cy, float r, float t, uint16_t c) {
  if (r <= 0 || t <= 0) return;
  const float mid = r - t * 0.5f, half = t * 0.5f;
  int y0 = (int)floorf(cy - r - 1), y1 = (int)ceilf(cy + r + 1);
  for (int y = y0; y <= y1; y++) {
    if ((unsigned)y >= (unsigned)UI_H) continue;
    float dy = y + 0.5f - cy;
    float outer = (r + 1) * (r + 1) - dy * dy;
    if (outer <= 0) continue;
    float inner = (r - t - 1) * (r - t - 1) - dy * dy;
    int xo0 = (int)floorf(cx - sqrtf(outer)), xo1 = (int)ceilf(cx + sqrtf(outer));
    int xh0 = inner > 0 ? (int)ceilf(cx - sqrtf(inner)) : xo1, xh1 = inner > 0 ? (int)floorf(cx + sqrtf(inner)) : xo1;   // the hole
    for (int x = xo0; x < xo1; x++) {
      if (x >= xh0 && x < xh1) { x = xh1 - 1; continue; }
      float dx = x + 0.5f - cx;
      gPut(fb, x, y, c, gCover(fabsf(sqrtf(dx * dx + dy * dy) - mid) - half));
    }
  }
  gDirty(y0, y1);
}
// A line t thick with round ends.
static void gLine(uint16_t *fb, float x1, float y1, float x2, float y2, float t, uint16_t c) {
  if (t < 1) t = 1;
  const float half = t * 0.5f, bx = x2 - x1, by = y2 - y1, len2 = bx * bx + by * by;
  int xa = (int)floorf((x1 < x2 ? x1 : x2) - half - 1), xb = (int)ceilf((x1 > x2 ? x1 : x2) + half + 1);
  int ya = (int)floorf((y1 < y2 ? y1 : y2) - half - 1), yb = (int)ceilf((y1 > y2 ? y1 : y2) + half + 1);
  if (xa < 0) xa = 0;
  if (xb > UI_W) xb = UI_W;
  for (int y = ya; y <= yb; y++) {
    if ((unsigned)y >= (unsigned)UI_H) continue;
    for (int x = xa; x < xb; x++) {
      float px = x + 0.5f - x1, py = y + 0.5f - y1;
      float h = len2 > 0 ? (px * bx + py * by) / len2 : 0;
      h = h < 0 ? 0 : h > 1 ? 1 : h;
      float dx = px - bx * h, dy = py - by * h;
      float d = dx * dx + dy * dy;
      if (d > (half + 1) * (half + 1)) continue;
      gPut(fb, x, y, c, gCover(sqrtf(d) - half));
    }
  }
  gDirty(ya, yb);
}

// ------------------------------------------------------------------ text
// The watch's own fonts. small/mid/body/title have every letter; big and huge only digits and a few signs ($ % + , - . :): text
// they can't draw falls back to the title font made bigger, so a gadget never shows boxes.
enum { G_SMALL, G_MID, G_BODY, G_TITLE, G_BIG, G_HUGE, G_SIZES };
static const char *const G_SIZE_NAMES[G_SIZES] = { "small", "mid", "body", "title", "big", "huge" };
static const NeddyFont *gFont(int size) {
  switch (size) {
    case G_SMALL: return &NFONT_SMALL;
    case G_MID: return &NFONT_MID;
    case G_BODY: return &NFONT_BODY;
    case G_BIG: return &NFONT_BIG;
    case G_HUGE: return &NFONT_TEMP;
    default: return &NFONT_TITLE;
  }
}
static bool gFontHas(const NeddyFont &f, const char *s) {
  for (; *s; s++) { int c = (uint8_t)*s; if (c == ' ') continue; if (c < 32 || c > 127 || f.adv[c - 32] == 0) return false; }
  return true;
}
// Which font and scale draws s at the asked size.
static void gPick(int size, float scale, const char *s, const NeddyFont **f, float *k) {
  *f = gFont(size); *k = scale;
  if (!gFontHas(**f, s)) {                         // words in a numbers-only size: the title font, enlarged at most 1.25x (more looks blurry)
    float want = (*f)->h * scale; *f = &NFONT_TITLE; *k = want / NFONT_TITLE.h;
    if (*k > 1.25f) *k = 1.25f;
  }
  if (*k < 0.5f) *k = 0.5f;
  if (*k > 4.0f) *k = 4.0f;
}
static int gTextW(const NeddyFont &f, float k, const char *s) {
  int w = 0;
  for (; *s; s++) { int c = (uint8_t)*s; if (c < 32 || c > 127) c = '?'; w += f.adv[c - 32]; }
  return (int)(w * k + 0.5f);
}
// One string with its top-left at (x, y): each letter's coverage blended into the picture (smoothly scaled when k isn't 1).
static void gText(uint16_t *fb, const NeddyFont &f, float k, int x, int y, const char *s, uint16_t col) {
  const int h = f.h;
  float pen = (float)x;
  for (; *s; s++) {
    int c = (uint8_t)*s;
    if (c < 32 || c > 127) c = '?';
    const int a = f.adv[c - 32];
    const uint8_t *g = f.bits + f.off[c - 32];
    if (a && c != ' ') {
      if (k == 1.0f) {
        for (int row = 0; row < h; row++)
          for (int cc = 0; cc < a; cc++) { int al = g[row * a + cc]; if (al) gPut(fb, (int)pen + cc, y + row, col, al); }
      } else {
        const int dw = (int)ceilf(a * k), dh = (int)ceilf(h * k);
        for (int dy = 0; dy < dh; dy++) {
          float sy = (dy + 0.5f) / k - 0.5f; int y0 = (int)floorf(sy); float fy = sy - y0;
          for (int dx = 0; dx < dw; dx++) {
            float sx = (dx + 0.5f) / k - 0.5f; int x0 = (int)floorf(sx); float fx = sx - x0;
            auto at = [&](int xx, int yy) -> float { return (xx < 0 || yy < 0 || xx >= a || yy >= h) ? 0.0f : (float)g[yy * a + xx]; };
            float v = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
            if (v >= 1.0f) gPut(fb, (int)pen + dx, y + dy, col, (int)v);
          }
        }
      }
    }
    pen += a * k;
  }
  gDirty(y, y + (int)(h * k) + 1);
}
// Copies text for the watch's fonts (plain ASCII): curly quotes, dashes, the ellipsis and the degree sign become their plain forms;
// anything else that isn't ASCII becomes '?'.
static void gAscii(char *out, size_t max, const char *in) {
  size_t o = 0;
  for (const uint8_t *p = (const uint8_t *)in; *p && o + 1 < max;) {
    if (*p < 0x80) { char c = (char)*p++; out[o++] = (c == '\n' || c == '\t') ? ' ' : (c < 32 ? '?' : c); continue; }
    const char *rep = "?";
    int len = (*p & 0xE0) == 0xC0 ? 2 : (*p & 0xF0) == 0xE0 ? 3 : (*p & 0xF8) == 0xF0 ? 4 : 1;
    if (len == 3 && p[0] == 0xE2 && p[1] == 0x80) {
      if (p[2] == 0x98 || p[2] == 0x99) rep = "'";
      else if (p[2] == 0x9C || p[2] == 0x9D) rep = "\"";
      else if (p[2] == 0x93 || p[2] == 0x94) rep = "-";
      else if (p[2] == 0xA6) rep = "...";
    } else if (len == 2 && p[0] == 0xC2 && p[1] == 0xB0) rep = "\x7f";
    else if (len == 2 && p[0] == 0xC2 && p[1] == 0xA0) rep = " ";
    else if (len == 2 && p[0] == 0xC3 && p[1] == 0x97) rep = "x";
    else if (len == 2 && p[0] == 0xC3 && p[1] >= 0x80) {          // accented letters (Latin-1): the plain letter
      static const char plain[] = "AAAAAAACEEEEIIIIDNOOOOOxOUUUUYTsaaaaaaaceeeeiiiidnooooo/ouuuuyty";
      static char one[2]; one[0] = plain[p[1] - 0x80]; one[1] = 0; rep = one;
    }
    for (const char *r = rep; *r && o + 1 < max; r++) out[o++] = *r;
    for (int i = 0; i < len && *p; i++) p++;
  }
  out[o] = 0;
}

// ------------------------------------------------------------------ colours
static uint16_t gRgb(int r, int g, int b) {
  r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
  return uiRgb(r, g, b);
}
static uint16_t gFromHex(const char *s, uint16_t def) {
  if (!s) return def;
  if (*s == '#') s++;
  size_t n = strlen(s);
  if (n != 6 && n != 3) return def;
  unsigned v = 0;
  for (size_t i = 0; i < n; i++) {
    char c = s[i]; int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
    if (d < 0) return def;
    v = v * 16 + d;
  }
  if (n == 3) return gRgb(((v >> 8) & 15) * 17, ((v >> 4) & 15) * 17, (v & 15) * 17);
  return gRgb((v >> 16) & 255, (v >> 8) & 255, v & 255);
}
struct GNamed { const char *name; uint8_t r, g, b; };
static const GNamed G_COLOURS[] = {
  { "black", 0, 0, 0 }, { "white", 240, 240, 244 }, { "grey", 122, 128, 134 }, { "gray", 122, 128, 134 }, { "red", 255, 90, 95 },
  { "coral", 255, 112, 102 }, { "orange", 255, 138, 61 }, { "yellow", 255, 214, 74 }, { "amber", 255, 198, 84 }, { "green", 110, 226, 160 },
  { "teal", 96, 214, 200 }, { "cyan", 120, 222, 255 }, { "blue", 47, 143, 224 }, { "purple", 155, 75, 214 }, { "violet", 91, 75, 214 },
  { "pink", 255, 90, 138 }, { "brown", 150, 100, 60 },
};
// How light a colour is (0..1), for picking readable text on it.
static float gLuma(uint16_t c) { return (0.299f * ((c >> 11) * 8) + 0.587f * (((c >> 5) & 63) * 4) + 0.114f * ((c & 31) * 8)) / 255.0f; }
static uint16_t gInk(uint16_t on) { return gLuma(on) > 0.6f ? gRgb(18, 20, 24) : gRgb(255, 255, 255); }

// ------------------------------------------------------------------ presenting
static void gPresentRows(const uint16_t *src, int y0, int y1) {
  y0 &= ~1;                                        // the AMOLED wants even windows: whole rows, starting on an even one
  int rows = y1 - y0 + 1; rows = (rows + 1) & ~1;
  if (y0 + rows > UI_H) rows = UI_H - y0;
  if (rows <= 0) return;
  uiOut.blit(0, y0, UI_W, rows, (uint16_t *)src + y0 * UI_W);
}
static void gConfettiCompose();
static void gPresent(bool all) {
  if (!gad.base) return;
  if (gad.confettiUntil) { gConfettiCompose(); gPresentRows(gad.show, 0, UI_H - 1); gad.dirty0 = 1; gad.dirty1 = 0; return; }
  if (all) { gad.dirty0 = 0; gad.dirty1 = UI_H - 1; }
  if (gad.dirty0 > gad.dirty1) return;
  gPresentRows(gad.base, gad.dirty0, gad.dirty1);
  gad.dirty0 = 1; gad.dirty1 = 0;
}

// ------------------------------------------------------------------ confetti: bits of colour falling over the picture for a moment
static uint32_t gRand() { return gadHost.rand32 ? gadHost.rand32() : (uint32_t)rand(); }
static float gRandF() { return (gRand() & 0xFFFFFF) / 16777216.0f; }
static void gConfettiStart() {
  static const uint8_t cols[8][3] = { { 255, 90, 95 }, { 255, 198, 84 }, { 110, 226, 160 }, { 96, 214, 200 }, { 47, 143, 224 }, { 155, 75, 214 }, { 255, 90, 138 }, { 255, 255, 255 } };
  for (int i = 0; i < G_CONFETTI; i++) {
    GadBit &b = gad.bits[i];
    b.x = UI_W * (0.2f + 0.6f * gRandF()); b.y = -20.0f - 120.0f * gRandF();
    b.vx = (gRandF() - 0.5f) * 0.35f; b.vy = 0.15f + 0.25f * gRandF();
    b.spin = gRandF() * 6.28f;
    const uint8_t *c = cols[i & 7]; b.col = gRgb(c[0], c[1], c[2]);
    b.w = 8 + (gRand() % 6); b.h = 4 + (gRand() % 4);
  }
  gad.confettiAt = gadNow();
  gad.confettiUntil = gad.confettiAt + G_CONFETTI_MS;
}
static void gConfettiCompose() {
  memcpy(gad.show, gad.base, (size_t)UI_W * UI_H * 2);
  for (int i = 0; i < G_CONFETTI; i++) {
    GadBit &b = gad.bits[i];
    float tw = fabsf(cosf(b.spin));                // turning over: it narrows and widens
    int w = (int)(b.w * (0.3f + 0.7f * tw)), h = b.h;
    gRect(gad.show, (int)b.x - w / 2, (int)b.y - h / 2, w < 2 ? 2 : w, h, 1, b.col);
  }
}
static void gConfettiStep(uint32_t dt) {
  for (int i = 0; i < G_CONFETTI; i++) {
    GadBit &b = gad.bits[i];
    b.vy += 0.0006f * dt; b.vx *= 0.995f;
    b.x += b.vx * dt + sinf(b.spin) * 0.08f * dt; b.y += b.vy * dt; b.spin += 0.012f * dt;
  }
}

// ------------------------------------------------------------------ buttons
static int gButtonAt(int x, int y) {
  for (int i = gad.nBtn - 1; i >= 0; i--) {          // the one drawn last is on top
    const GadBtn &b = gad.btn[i];
    const int m = 8;                                 // a little extra all round: a fingertip is bigger than an edge
    if (x >= b.x - m && x < b.x + b.w + m && y >= b.y - m && y < b.y + b.h + m) return i;
  }
  return -1;
}
static int gFindBtn(const char *id) {
  if (!id || !id[0]) return -1;
  for (int i = 0; i < gad.nBtn; i++) if (!strcmp(gad.btn[i].id, id)) return i;
  return -1;
}
static void gDrawButton(const GadBtn &b, bool pressed) {
  uint16_t fill = pressed ? gBlend(b.fill, gLuma(b.fill) > 0.5f ? (uint16_t)0 : gRgb(255, 255, 255), 70) : b.fill;
  gRect(gad.base, b.x, b.y, b.w, b.h, b.r, fill);
  if (!b.label[0]) return;
  const NeddyFont *f; float k;
  gPick(b.size, 1.0f, b.label, &f, &k);
  int tw = gTextW(*f, k, b.label);
  while (tw > b.w - 16 && k > 0.75f) { k *= 0.9f; tw = gTextW(*f, k, b.label); }   // a long label shrinks a little to fit...
  char label[44]; snprintf(label, sizeof(label), "%s", b.label);
  while (tw > b.w - 16 && strlen(label) > 1) {                                      // ...then is cut with "..."
    size_t n = strlen(label); if (n > 3 && !strcmp(label + n - 3, "...")) n -= 3;
    label[n - 1] = 0; strcat(label, "..."); tw = gTextW(*f, k, label);
  }
  gText(gad.base, *f, k, b.x + (b.w - tw) / 2, b.y + (b.h - (int)(f->h * k)) / 2, label, b.ink);
}

// ------------------------------------------------------------------ the "stopped working" screen
static void gTidyWhy(const char *msg) {
  const char *m = msg ? msg : "unknown";
  if (!strncmp(m, "[string \"", 9)) { const char *e = strstr(m, "\"]:"); if (e) m = e + 3; }
  gAscii(gad.why, sizeof(gad.why), m);
}
static void gadStopL();
static void gadClose(int how);
// The gadget's name, as its list shows it: the sketch sets it before gadOpen, so "This gadget stopped" can say which to fix.
static char gadTitle[28] = "";
static void gBreak(const char *msg) {
  if (gad.broken) return;
  gTidyWhy(gad.memOver ? "it used too much memory" : msg);
  gad.broken = true;
  gad.brokenAt = gadNow();
  if (gadHost.problem) gadHost.problem(gad.id, gad.version, gad.why);
  gadStopL();
  if (gadHost.stopSound) gadHost.stopSound();
  if (gadHost.motion) gadHost.motion(false);
  gad.confettiUntil = 0;
  gad.nBtn = 0;
  gad.down = false;                                  // (the finger that was down when it broke doesn't close this screen as it lifts)
  gad.heldEarly = false;
  // Plain words, no code: what happened, what to do, how to leave.
  gClear(UI_BLACK);
  const int cy = UI_H / 2;
  gRing(gad.base, UI_W * 0.5f, cy - 92, 34, 6, UI_CORAL);
  gLine(gad.base, UI_W * 0.5f, cy - 108, UI_W * 0.5f, cy - 88, 6, UI_CORAL);
  gCircle(gad.base, UI_W * 0.5f, cy - 74, 4, UI_CORAL);
  const char *l1 = "This gadget stopped";
  // Which to fix, by name (the agent is also told which one just stopped, so a plain "fix it" works too).
  const char *l2 = "Hold the " BTN_TALK " and say";
  char l3[48];
  const int fitW = UI_W - (NEDDY_ROUND ? 110 : 40);
  if (gadTitle[0]) {
    const char *t = (!strncmp(gadTitle, "My ", 3) || !strncmp(gadTitle, "my ", 3)) && gadTitle[3] ? gadTitle + 3 : gadTitle;   // (never "Fix my My ...")
    const int len = (int)strlen(t);
    for (int n = len; n >= 4; n--) {                   // the whole name, or as much of it as fits, then "..."
      snprintf(l3, sizeof(l3), "\"Fix my %.*s%s\"", n, t, n < len ? "..." : "");
      if (gTextW(NFONT_MID, 1, l3) <= fitW) break;
    }
  } else {
    snprintf(l3, sizeof(l3), "\"Fix it\"");
  }
  const char *l4 = "Tap to go back";
  gText(gad.base, NFONT_TITLE, 1, (UI_W - gTextW(NFONT_TITLE, 1, l1)) / 2, cy - 30, l1, UI_WHITE);
  gText(gad.base, NFONT_MID, 1, (UI_W - gTextW(NFONT_MID, 1, l2)) / 2, cy + 26, l2, UI_LABEL);
  gText(gad.base, NFONT_MID, 1, (UI_W - gTextW(NFONT_MID, 1, l3)) / 2, cy + 60, l3, UI_WHITE);   // (the words to say stand out)
  gText(gad.base, NFONT_MID, 1, (UI_W - gTextW(NFONT_MID, 1, l4)) / 2, cy + 104, l4, UI_GREY);
  gPresent(true);
}

// ------------------------------------------------------------------ running the program's events
static void gHook(lua_State *L, lua_Debug *ar) {
  (void)ar;
  if (gadNow() - gad.evStart > gad.evLimit) luaL_error(L, "it took too long (over %d ms at once)", (int)gad.evLimit);
}
// Calls the function on top of the stack (with nargs above it) under the time limit. False if it failed (the gadget is then stopped).
static bool gRun(int nargs, uint32_t limitMs) {
  gad.evStart = gadNow(); gad.evLimit = limitMs;
  if (lua_pcall(gad.L, nargs, 0, 0) != LUA_OK) {
    const char *msg = lua_tostring(gad.L, -1);
    char copy[100]; snprintf(copy, sizeof(copy), "%s", msg ? msg : "error");
    lua_pop(gad.L, 1);
    if (strstr(copy, "\x01" "exit")) gadClose(0);      // w.exit(): it closes like a button press
    else gBreak(copy);
    return false;
  }
  return true;
}
static bool gHas(const char *fn) {
  if (!gad.L) return false;
  lua_getglobal(gad.L, fn);
  bool yes = lua_isfunction(gad.L, -1);
  lua_pop(gad.L, 1);
  return yes;
}
// Pushes event fn and runs it with the arguments a pusher adds. Nothing when the gadget doesn't have that event.
template <typename F> static bool gEvent(const char *fn, int nargs, F push) {
  if (!gad.L || gad.broken) return false;
  lua_getglobal(gad.L, fn);
  if (!lua_isfunction(gad.L, -1)) { lua_pop(gad.L, 1); return false; }
  push(gad.L);
  return gRun(nargs, G_EVENT_MS);
}
static void gPushBtn(lua_State *L, int i) { if (i >= 0 && i < gad.nBtn) lua_pushstring(L, gad.btn[i].id); else lua_pushnil(L); }

// ------------------------------------------------------------------ the toolkit: w.*
static const char *gOptStr(lua_State *L, int t, const char *key, const char *def) {
  if (!lua_istable(L, t)) return def;
  lua_getfield(L, t, key);
  const char *s = lua_isstring(L, -1) ? lua_tostring(L, -1) : def;
  lua_pop(L, 1);                                   // (the string stays alive: it's held by the options table)
  return s;
}
static float gOptNum(lua_State *L, int t, const char *key, float def) {
  if (!lua_istable(L, t)) return def;
  lua_getfield(L, t, key);
  float v = lua_isnumber(L, -1) ? (float)lua_tonumber(L, -1) : def;
  lua_pop(L, 1);
  return v;
}
// A colour from a number (made with w.rgb, or a constant), a "#RRGGBB" string, or a name ("red", "accent"...).
static uint16_t gColourAt(lua_State *L, int idx, uint16_t def) {
  if (lua_isinteger(L, idx) || lua_type(L, idx) == LUA_TNUMBER) return (uint16_t)((lua_Integer)lua_tonumber(L, idx) & 0xFFFF);
  if (lua_type(L, idx) == LUA_TSTRING) {
    const char *s = lua_tostring(L, idx);
    if (*s == '#') return gFromHex(s, def);
    if (!strcmp(s, "accent")) return gad.accent;
    for (const GNamed &n : G_COLOURS) if (!strcmp(n.name, s)) return gRgb(n.r, n.g, n.b);
  }
  return def;
}
static uint16_t gOptColour(lua_State *L, int t, const char *key, uint16_t def) {
  if (!lua_istable(L, t)) return def;
  lua_getfield(L, t, key);
  if (lua_isnil(L, -1) && !strcmp(key, "colour")) { lua_pop(L, 1); lua_getfield(L, t, "color"); }   // either spelling
  uint16_t c = lua_isnil(L, -1) ? def : gColourAt(L, -1, def);
  lua_pop(L, 1);
  return c;
}
static int gSizeOf(const char *s, int def) {
  if (!s) return def;
  for (int i = 0; i < G_SIZES; i++) if (!strcmp(G_SIZE_NAMES[i], s)) return i;
  return def;
}
static int gInt(lua_State *L, int i) { return (int)floor(luaL_checknumber(L, i)); }

static int gw_clear(lua_State *L) { gClear(gColourAt(L, 1, UI_BLACK)); gad.nBtn = 0; return 0; }
static int gw_rect(lua_State *L) {
  gRect(gad.base, gInt(L, 1), gInt(L, 2), gInt(L, 3), gInt(L, 4), lua_isnumber(L, 6) ? gInt(L, 6) : 0, gColourAt(L, 5, gad.accent));
  return 0;
}
static int gw_frame(lua_State *L) {
  gFrame(gad.base, gInt(L, 1), gInt(L, 2), gInt(L, 3), gInt(L, 4), lua_isnumber(L, 7) ? gInt(L, 7) : 0,
         lua_isnumber(L, 6) ? gInt(L, 6) : 4, gColourAt(L, 5, gad.accent));
  return 0;
}
static int gw_circle(lua_State *L) { gCircle(gad.base, (float)luaL_checknumber(L, 1), (float)luaL_checknumber(L, 2), (float)luaL_checknumber(L, 3), gColourAt(L, 4, gad.accent)); return 0; }
static int gw_ring(lua_State *L) {
  gRing(gad.base, (float)luaL_checknumber(L, 1), (float)luaL_checknumber(L, 2), (float)luaL_checknumber(L, 3), (float)luaL_checknumber(L, 4), gColourAt(L, 5, gad.accent));
  return 0;
}
static int gw_line(lua_State *L) {
  gLine(gad.base, (float)luaL_checknumber(L, 1), (float)luaL_checknumber(L, 2), (float)luaL_checknumber(L, 3), (float)luaL_checknumber(L, 4),
        lua_isnumber(L, 5) ? (float)lua_tonumber(L, 5) : 4.0f, gColourAt(L, 6, gad.accent));
  return 0;
}
// Where a line's capitals are centred, down from its top: about half its height in every font here (measured: 0.47..0.50).
static int gCapMid(const NeddyFont &f, float k) { return (int)(f.h * k * 0.49f + 0.5f); }
// w.text(s, x, y, {size, colour, align, scale, valign}): draws s with its top at y (valign "middle": its capitals centred on y); x is
// its left, middle or right edge by align. Returns width and height.
static int gw_text(lua_State *L) {
  char s[160]; gAscii(s, sizeof(s), luaL_tolstring(L, 1, nullptr)); lua_pop(L, 1);
  int x = gInt(L, 2), y = gInt(L, 3);
  const NeddyFont *f; float k;
  gPick(gSizeOf(gOptStr(L, 4, "size", "body"), G_BODY), gOptNum(L, 4, "scale", 1.0f), s, &f, &k);
  const char *align = gOptStr(L, 4, "align", "center");
  int w = gTextW(*f, k, s);
  if (!strcmp(align, "center") || !strcmp(align, "centre") || !strcmp(align, "middle")) x -= w / 2;
  else if (!strcmp(align, "right")) x -= w;
  if (!strcmp(gOptStr(L, 4, "valign", "top"), "middle")) y -= gCapMid(*f, k);
  gText(gad.base, *f, k, x, y, s, gOptColour(L, 4, "colour", UI_WHITE));
  lua_pushinteger(L, w);
  lua_pushinteger(L, (int)(f->h * k));
  return 2;
}
static int gw_measure(lua_State *L) {
  char s[160]; gAscii(s, sizeof(s), luaL_tolstring(L, 1, nullptr)); lua_pop(L, 1);
  const NeddyFont *f; float k;
  gPick(gSizeOf(gOptStr(L, 2, "size", "body"), G_BODY), gOptNum(L, 2, "scale", 1.0f), s, &f, &k);
  lua_pushinteger(L, gTextW(*f, k, s));
  lua_pushinteger(L, (int)(f->h * k));
  return 2;
}
// One pass over a paragraph's lines: drawn at y when draw is true; returns how many lines it takes.
static int gWrapLines(const char *s, const NeddyFont *f, float k, int x, int y, int width, int lh, int maxLines, const char *align,
                      uint16_t col, bool draw) {
  int lines = 0;
  const char *p = s;
  while (*p && lines < maxLines) {
    while (*p == ' ') p++;
    if (!*p) break;
    char line[160]; int n = 0, lastSpace = -1;
    const char *q = p;
    while (*q && n < 159) {
      line[n] = *q; line[n + 1] = 0;
      if (gTextW(*f, k, line) > width && n > 0) break;
      if (*q == ' ') lastSpace = n;
      n++; q++;
    }
    if (*q && lastSpace > 0 && n < 159) { n = lastSpace; q = p + lastSpace; }
    line[n] = 0;
    if (draw) {
      int w = gTextW(*f, k, line), lx = x;
      if (!strcmp(align, "center") || !strcmp(align, "centre")) lx = x + (width - w) / 2;
      else if (!strcmp(align, "right")) lx = x + width - w;
      gText(gad.base, *f, k, lx, y, line, col);
    }
    y += lh; lines++; p = q;
  }
  return lines;
}
// w.wrap(s, x, y, width, {size, colour, align, lines, gap, valign}): a paragraph, broken at spaces to fit width (valign "middle": the
// paragraph centred on y). Returns the y below it.
static int gw_wrap(lua_State *L) {
  char s[600]; gAscii(s, sizeof(s), luaL_tolstring(L, 1, nullptr)); lua_pop(L, 1);
  int x = gInt(L, 2), y = gInt(L, 3), width = gInt(L, 4);
  const NeddyFont *f; float k;
  gPick(gSizeOf(gOptStr(L, 5, "size", "body"), G_BODY), gOptNum(L, 5, "scale", 1.0f), s, &f, &k);
  {                                                   // a word wider than the box shrinks the text to fit it (never "Definitel / y")
    int widest = 0; char word[80];
    for (const char *p = s; *p; ) {
      while (*p == ' ') p++;
      int n = 0; while (*p && *p != ' ') { if (n < 79) word[n++] = *p; p++; }
      word[n] = 0;
      if (n) { int ww = gTextW(*f, k, word); if (ww > widest) widest = ww; }
    }
    if (widest > width && width > 0) { float nk = k * (float)width / (float)widest; k = nk < 0.5f ? 0.5f : nk; }
  }
  const char *align = gOptStr(L, 5, "align", "center");
  uint16_t col = gOptColour(L, 5, "colour", UI_WHITE);
  const int gap = (int)gOptNum(L, 5, "gap", 4);
  int maxLines = (int)gOptNum(L, 5, "lines", 8), lh = (int)(f->h * k) + gap;
  if (!strcmp(gOptStr(L, 5, "valign", "top"), "middle")) {
    const int n = gWrapLines(s, f, k, x, y, width, lh, maxLines, align, col, false);
    y -= ((n - 1) * lh) / 2 + gCapMid(*f, k);       // the middle line's capitals (or the gap between two) on y
  }
  const int lines = gWrapLines(s, f, k, x, y, width, lh, maxLines, align, col, true);
  y += lines * lh;
  lua_pushinteger(L, y);
  return 1;
}
// w.button(id, x, y, w, h, label, {colour, ink, size, radius}): a rounded button that on_tap/on_down/on_up report by its id. While a
// finger is on it a dark button lightens and a light one darkens. w.clear() removes every button.
static int gw_button(lua_State *L) {
  const char *id = luaL_tolstring(L, 1, nullptr);
  if (gad.nBtn >= G_BUTTONS) { lua_pop(L, 1); return luaL_error(L, "too many buttons (%d at most)", G_BUTTONS); }
  int x = gInt(L, 2), y = gInt(L, 3), w = gInt(L, 4), h = gInt(L, 5);
  for (int i = 0; i < gad.nBtn; i++)                // the same id again replaces the old one
    if (!strcmp(gad.btn[i].id, id)) { memmove(&gad.btn[i], &gad.btn[i + 1], sizeof(GadBtn) * (gad.nBtn - i - 1)); gad.nBtn--; break; }
  GadBtn &b = gad.btn[gad.nBtn++];
  snprintf(b.id, sizeof(b.id), "%s", id);
  lua_pop(L, 1);
  b.x = x; b.y = y; b.w = w; b.h = h;
  b.label[0] = 0;
  if (!lua_isnoneornil(L, 6)) { gAscii(b.label, sizeof(b.label), luaL_tolstring(L, 6, nullptr)); lua_pop(L, 1); }
  b.fill = gOptColour(L, 7, "colour", gad.accent);
  b.ink = gOptColour(L, 7, "ink", gInk(b.fill));
  b.size = gSizeOf(gOptStr(L, 7, "size", "mid"), G_MID);
  int r = (int)gOptNum(L, 7, "radius", (float)(h / 2 > 28 ? 28 : h / 2));
  b.r = r;
  gDrawButton(b, false);
  return 0;
}
static int gw_rgb(lua_State *L) { lua_pushinteger(L, gRgb(gInt(L, 1), gInt(L, 2), gInt(L, 3))); return 1; }
static int gw_ink(lua_State *L) { lua_pushinteger(L, gInk(gColourAt(L, 1, gad.accent))); return 1; }
static int gw_mix(lua_State *L) {
  float t = (float)luaL_checknumber(L, 3);
  lua_pushinteger(L, gBlend(gColourAt(L, 1, 0), gColourAt(L, 2, 0), (int)((t < 0 ? 0 : t > 1 ? 1 : t) * 255)));
  return 1;
}
// w.play(name, {pitch, length, loud, wet, kind}): one of the kit's sounds (the same names as on the phone). A new sound replaces one
// still playing. Unknown names are an error, so a typo shows up in the server's check, not as silence on the watch.
static int gw_play(lua_State *L) {
  const char *name = luaL_checkstring(L, 1);
  if (!gsKnown(name)) return luaL_error(L, "there is no sound called \"%s\"", name);
  GsParams p;
  p.pitch = gOptNum(L, 2, "pitch", 1.0f); p.length = gOptNum(L, 2, "length", 1.0f); p.loud = gOptNum(L, 2, "loud", 0.8f);
  p.wet = gOptNum(L, 2, "wet", 0.5f); p.kind = gsKindByName(gOptStr(L, 2, "kind", "mix")); p.seed = gRand() | 1;
  int n = gsMake(name, p, G_SOUND_RATE, gad.pcm, gad.work, G_SOUND_MAX);
  if (n > 0 && gadHost.play) gadHost.play(gad.pcm, n);
  return 0;
}
static int gw_tone(lua_State *L) {
  int n = gsTone((float)luaL_checknumber(L, 1), gInt(L, 2), gOptStr(L, 3, "wave", "sine"), gOptNum(L, 3, "loud", 0.6f), G_SOUND_RATE, gad.pcm, gad.work, G_SOUND_MAX);
  if (n > 0 && gadHost.play) gadHost.play(gad.pcm, n);
  return 0;
}
static int gw_stop(lua_State *L) { (void)L; if (gadHost.stopSound) gadHost.stopSound(); return 0; }
// w.say(text): Neddy says it in his own voice (it goes through the server, so only while the watch is connected). Returns whether
// it was sent; show the words on screen as well, so the gadget works without it. A line a second and a bit at most, 20 a minute.
static int gw_say(lua_State *L) {
  char s[220]; gAscii(s, sizeof(s), luaL_tolstring(L, 1, nullptr)); lua_pop(L, 1);
  uint32_t now = gadNow();
  int recent = 0;
  for (int i = 0; i < 20; i++) if (gad.sayAt[i] && now - gad.sayAt[i] < 60000) recent++;
  uint32_t last = gad.sayN ? gad.sayAt[(gad.sayN - 1) % 20] : 0;
  if (!s[0] || recent >= 20 || (last && now - last < 1200) || !gadHost.say) { lua_pushboolean(L, 0); return 1; }
  bool ok = gadHost.say(s);
  if (ok) gad.sayAt[gad.sayN++ % 20] = now ? now : 1;
  lua_pushboolean(L, ok);
  return 1;
}
static int gw_after(lua_State *L) {
  int ms = gInt(L, 1);
  luaL_checktype(L, 2, LUA_TFUNCTION);
  for (int i = 0; i < G_TIMERS; i++) {
    if (gad.tmr[i].ref) continue;
    lua_pushvalue(L, 2);
    gad.tmr[i].ref = luaL_ref(L, LUA_REGISTRYINDEX);
    gad.tmr[i].at = gadNow() + (ms < 0 ? 0 : ms);
    gad.tmr[i].id = ++gad.nextTimer;
    lua_pushinteger(L, gad.tmr[i].id);
    return 1;
  }
  return luaL_error(L, "too many timers waiting (%d at most)", G_TIMERS);
}
static int gw_cancel(lua_State *L) {
  if (!lua_isnumber(L, 1)) return 0;
  int id = gInt(L, 1);
  for (int i = 0; i < G_TIMERS; i++)
    if (gad.tmr[i].ref && gad.tmr[i].id == id) { luaL_unref(L, LUA_REGISTRYINDEX, gad.tmr[i].ref); gad.tmr[i].ref = 0; }
  return 0;
}
static int gw_time(lua_State *L) { lua_pushinteger(L, (lua_Integer)(gadNow() - gad.openedAt)); return 1; }
static int gw_pick(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE);
  lua_Integer n = luaL_len(L, 1);
  if (n <= 0) { lua_pushnil(L); return 1; }
  lua_geti(L, 1, 1 + (lua_Integer)(gRand() % (uint32_t)n));
  return 1;
}
static int gw_confetti(lua_State *L) { (void)L; gConfettiStart(); return 0; }
static int gw_exit(lua_State *L);
static int gw_vibrate(lua_State *L) { (void)L; return 0; }   // (the watch has no motor: a gadget that asks for one still works)
// w.keep(minutes): this gadget stays open that long with nobody touching it (a timer, a stopwatch, a breathing guide), 1 to 30.
static int gw_keep(lua_State *L) {
  double m = luaL_checknumber(L, 1);
  m = m < 1 ? 1 : m > 30 ? 30 : m;
  gad.idleMs = (uint32_t)(m * 60000.0);
  return 0;
}
// w.save(key, value) keeps a number, a string or true/false for next time (nil forgets it); w.load(key, default) reads it back.
static int gw_save(lua_State *L) {
  const char *key = luaL_checkstring(L, 1);
  if (strlen(key) > 40) return luaL_error(L, "a saved name is 40 letters at most");
  int t = lua_type(L, 2);
  if (t != LUA_TNIL && t != LUA_TNUMBER && t != LUA_TSTRING && t != LUA_TBOOLEAN) return luaL_error(L, "w.save keeps numbers, words and true/false only");
  if (t == LUA_TSTRING && lua_rawlen(L, 2) > 400) return luaL_error(L, "a saved word is 400 letters at most");
  lua_rawgeti(L, LUA_REGISTRYINDEX, gad.saveRef);
  lua_pushvalue(L, 1); lua_pushvalue(L, 2); lua_rawset(L, -3);
  lua_pop(L, 1);
  gad.saveDirty = true;
  return 0;
}
static int gw_load(lua_State *L) {
  luaL_checkstring(L, 1);
  const bool hasDefault = lua_gettop(L) >= 2;
  lua_rawgeti(L, LUA_REGISTRYINDEX, gad.saveRef);
  lua_pushvalue(L, 1); lua_rawget(L, -2);
  if (lua_isnil(L, -1) && hasDefault) { lua_pop(L, 2); lua_pushvalue(L, 2); return 1; }
  lua_remove(L, -2);
  return 1;
}
static int gw_print(lua_State *L) { (void)L; return 0; }   // (nowhere to print: quietly ignored)

// The names the server's guide and check use (apps/server/src/gadgets/watch.ts WATCH_API); tests/gadget-watch.test.ts reads this list.
static const luaL_Reg G_API[] = {
  { "clear", gw_clear }, { "rect", gw_rect }, { "frame", gw_frame }, { "circle", gw_circle }, { "ring", gw_ring }, { "line", gw_line },
  { "text", gw_text }, { "measure", gw_measure }, { "wrap", gw_wrap }, { "button", gw_button },
  { "rgb", gw_rgb }, { "ink", gw_ink }, { "mix", gw_mix },
  { "play", gw_play }, { "tone", gw_tone }, { "stop", gw_stop }, { "say", gw_say },
  { "after", gw_after }, { "cancel", gw_cancel }, { "time", gw_time }, { "pick", gw_pick }, { "confetti", gw_confetti },
  { "save", gw_save }, { "load", gw_load }, { "vibrate", gw_vibrate }, { "keep", gw_keep }, { "exit", gw_exit },
  { nullptr, nullptr },
};

// ------------------------------------------------------------------ saved values (a small text file per gadget, kept by the sketch)
// One line a value: a type letter (n number, s word, b true/false), a tab, the name, a tab, the value; \ \t \n escaped.
static void gEsc(char *out, size_t &o, size_t max, const char *s, size_t n) {
  for (size_t i = 0; i < n && o + 2 < max; i++) {
    char c = s[i];
    if (c == '\\' || c == '\t' || c == '\n') { out[o++] = '\\'; out[o++] = c == '\t' ? 't' : c == '\n' ? 'n' : '\\'; }
    else out[o++] = c;
  }
}
static int gSerialise(char *out, int max) {
  size_t o = 0;
  lua_State *L = gad.L;
  lua_rawgeti(L, LUA_REGISTRYINDEX, gad.saveRef);
  lua_pushnil(L);
  while (lua_next(L, -2)) {
    if (lua_type(L, -2) == LUA_TSTRING) {
      char type = lua_type(L, -1) == LUA_TNUMBER ? 'n' : lua_type(L, -1) == LUA_TBOOLEAN ? 'b' : 's';
      size_t kn = 0, vn = 0;
      const char *k = lua_tolstring(L, -2, &kn);
      char num[40];
      const char *v;
      if (type == 'b') { v = lua_toboolean(L, -1) ? "1" : "0"; vn = 1; }
      else if (type == 'n') { if (lua_isinteger(L, -1)) snprintf(num, sizeof(num), "%lld", (long long)lua_tointeger(L, -1)); else snprintf(num, sizeof(num), "%.9g", (double)lua_tonumber(L, -1)); v = num; vn = strlen(num); }
      else v = lua_tolstring(L, -1, &vn);              // (a string: tolstring on the value, never the key, so lua_next is safe)
      if (o + kn * 2 + vn * 2 + 6 >= (size_t)max) { lua_pop(L, 2); break; }
      out[o++] = type; out[o++] = '\t';
      gEsc(out, o, max, k, kn); out[o++] = '\t';
      gEsc(out, o, max, v, vn); out[o++] = '\n';
    }
    lua_pop(L, 1);
  }
  lua_pop(L, 1);
  return (int)o;
}
static void gDeserialise(const char *in, int n) {
  lua_State *L = gad.L;
  lua_rawgeti(L, LUA_REGISTRYINDEX, gad.saveRef);
  int i = 0;
  while (i < n) {
    char type = in[i];
    if (i + 1 >= n || in[i + 1] != '\t') break;
    i += 2;
    char parts[2][420]; int pn[2] = { 0, 0 };
    for (int part = 0; part < 2 && i < n; part++) {
      while (i < n && in[i] != (part == 0 ? '\t' : '\n')) {
        char c = in[i++];
        if (c == '\\' && i < n) { char e = in[i++]; c = e == 't' ? '\t' : e == 'n' ? '\n' : e; }
        if (pn[part] < 419) parts[part][pn[part]++] = c;
      }
      parts[part][pn[part]] = 0;
      i++;                                              // (the tab or the newline)
    }
    lua_pushlstring(L, parts[0], pn[0]);
    if (type == 'n') { if (!lua_stringtonumber(L, parts[1])) lua_pushinteger(L, 0); }
    else if (type == 'b') lua_pushboolean(L, parts[1][0] == '1');
    else lua_pushlstring(L, parts[1], pn[1]);
    lua_rawset(L, -3);
  }
  lua_pop(L, 1);
}
static void gSaveNow() {
  if (!gad.L || !gad.saveDirty || !gadHost.save) return;
  int n = gSerialise(gad.saveBuf, G_SAVE_MAX);
  gadHost.save(gad.id, gad.saveBuf, n);
  gad.saveDirty = false;
  gad.savedAt = gadNow();
}

// ------------------------------------------------------------------ opening and closing
static void gadStopL() {
  if (!gad.L) return;
  lua_close(gad.L);
  gad.L = nullptr;
  memset(gad.tmr, 0, sizeof(gad.tmr));
}
static void gadClose(int how) {
  if (!gad.on) return;
  if (gad.L) gSaveNow();
  gadStopL();
  if (gadHost.stopSound) gadHost.stopSound();
  if (gadHost.motion) gadHost.motion(false);
  gad.on = false; gad.broken = false; gad.confettiUntil = 0; gad.nBtn = 0; gad.down = false;
  gadClosedHow = how;
}
static int gw_exit(lua_State *L) { return luaL_error(L, "\x01" "exit"); }   // (unwinds the event; gRun sees it and closes the gadget)

// Opens a gadget: loads the program (text only), runs it, then on_start, and shows the first picture. False if it couldn't start
// (the "stopped working" screen is then showing, and Neddy has been told).
static bool gadOpen(const char *id, int version, const char *colourHex, const char *src, size_t n) {
  if (gad.on) gadClose(2);
  if (!gadBuffers()) return false;
  gad.on = true; gad.broken = false; gad.memOver = false; gad.mem = 0;
  snprintf(gad.id, sizeof(gad.id), "%s", id);
  gad.version = version;
  gad.accent = gFromHex(colourHex, UI_TEAL);
  gad.nBtn = 0; gad.nextTimer = 0; memset(gad.tmr, 0, sizeof(gad.tmr));
  gad.down = false; gad.confettiUntil = 0; gad.sayN = 0; memset(gad.sayAt, 0, sizeof(gad.sayAt));
  gad.tx = gad.ty = 0; gad.bumps = 0; gad.bumpAt = gad.shakeAt = 0;
  gad.openedAt = gad.lastTick = gad.lastPerson = gad.lastTilt = gadNow();
  gad.idleMs = G_IDLE_MS; gad.brokenAt = 0;
  gad.dirty0 = 1; gad.dirty1 = 0;
  gadClosedHow = -1;
  gClear(UI_BLACK);
  if (n > G_SCRIPT_MAX) { gBreak("the program is too big for the watch"); return false; }
  gad.L = lua_newstate(gadLuaAlloc, nullptr);
  if (!gad.L) { gBreak("there wasn't enough memory to start it"); return false; }
  lua_State *L = gad.L;
  luaL_requiref(L, LUA_GNAME, luaopen_base, 1); lua_pop(L, 1);
  luaL_requiref(L, LUA_STRLIBNAME, luaopen_string, 1); lua_pop(L, 1);
  luaL_requiref(L, LUA_TABLIBNAME, luaopen_table, 1); lua_pop(L, 1);
  luaL_requiref(L, LUA_MATHLIBNAME, luaopen_math, 1); lua_pop(L, 1);
  luaL_requiref(L, LUA_COLIBNAME, luaopen_coroutine, 1); lua_pop(L, 1);
  // Nothing that loads code, and no pcall: a program must not catch its own time limit and carry on.
  static const char *const gone[] = { "dofile", "loadfile", "load", "require", "collectgarbage", "pcall", "xpcall", nullptr };
  for (int i = 0; gone[i]; i++) { lua_pushnil(L); lua_setglobal(L, gone[i]); }
  lua_getglobal(L, "string"); lua_pushnil(L); lua_setfield(L, -2, "dump"); lua_pop(L, 1);
  lua_pushcfunction(L, gw_print); lua_setglobal(L, "print");
  lua_getglobal(L, "math"); lua_getfield(L, -1, "randomseed"); lua_pushinteger(L, (lua_Integer)gRand()); lua_call(L, 1, 0); lua_pop(L, 1);
  // w: the toolkit and the screen's facts.
  luaL_newlib(L, G_API);
  lua_pushinteger(L, UI_W); lua_setfield(L, -2, "W");
  lua_pushinteger(L, UI_H); lua_setfield(L, -2, "H");
  lua_pushinteger(L, UI_W / 2); lua_setfield(L, -2, "cx");
  lua_pushinteger(L, UI_H / 2); lua_setfield(L, -2, "cy");
  lua_pushboolean(L, NEDDY_ROUND); lua_setfield(L, -2, "round");
  lua_newtable(L);                                     // the box that is always in view (inside the circle; clear of the corners)
#if NEDDY_ROUND
  const int sx = 96, sy = 96, sw = UI_W - 192, sh = UI_H - 192;   // (12 px clear of the BACK mark by the big button)
#else
  const int sx = 20, sy = 28, sw = UI_W - 40, sh = UI_H - 56;
#endif
  lua_pushinteger(L, sx); lua_setfield(L, -2, "x"); lua_pushinteger(L, sy); lua_setfield(L, -2, "y");
  lua_pushinteger(L, sw); lua_setfield(L, -2, "w"); lua_pushinteger(L, sh); lua_setfield(L, -2, "h");
  lua_setfield(L, -2, "safe");
  lua_pushinteger(L, gad.accent); lua_setfield(L, -2, "accent");
  for (const GNamed &c : G_COLOURS) {                  // w.RED, w.TEAL... as numbers
    char up[16]; size_t k = 0; for (; c.name[k] && k < 15; k++) up[k] = (char)(c.name[k] >= 'a' && c.name[k] <= 'z' ? c.name[k] - 32 : c.name[k]); up[k] = 0;
    lua_pushinteger(L, gRgb(c.r, c.g, c.b)); lua_setfield(L, -2, up);
  }
  lua_pushstring(L, "watch"); lua_setfield(L, -2, "where");
  lua_setglobal(L, "w");
  // Saved values from last time.
  lua_newtable(L); gad.saveRef = luaL_ref(L, LUA_REGISTRYINDEX); gad.saveDirty = false; gad.savedAt = gadNow();
  if (gadHost.load) { int got = gadHost.load(gad.id, gad.saveBuf, G_SAVE_MAX); if (got > 0) gDeserialise(gad.saveBuf, got); }
  lua_sethook(L, gHook, LUA_MASKCOUNT, 1000);
  if (luaL_loadbufferx(L, src, n, "=gadget", "t") != LUA_OK) {   // text only: a compiled chunk is refused
    const char *msg = lua_tostring(L, -1);
    char copy[100]; snprintf(copy, sizeof(copy), "%s", msg ? msg : "it didn't load");
    gBreak(copy);
    return false;
  }
  if (!gRun(0, G_START_MS)) return false;
  gad.hasTick = gHas("on_tick"); gad.hasShake = gHas("on_shake"); gad.hasTilt = gHas("on_tilt");
  if ((gad.hasShake || gad.hasTilt) && gadHost.motion) gadHost.motion(true);
  gad.evStart = gadNow();
  gEvent("on_start", 0, [](lua_State *) {});
  if (!gad.on) return false;
  gPresent(true);
  return !gad.broken;
}

// A finger on the glass (upright coordinates; the touch chip gives no position when the finger lifts, so the last one is used).
static void gadTouch(uint32_t ms, bool down, int x, int y) {
  if (!gad.on) return;
  gad.lastPerson = ms;
  if (gad.broken) {                                  // a tap on "stopped working" goes back, once it has been up long enough to read
    if (!down) { if (gad.down && !gad.heldEarly) gadClose(0); gad.down = false; gad.heldEarly = false; return; }
    if (!gad.down) { gad.down = true; gad.heldEarly = ms - gad.brokenAt < 1500; }
    return;
  }
  if (down && !gad.down && ms - gad.openedAt < 300) return;   // (the second tap of a fast double tap on its row isn't the gadget's)
  if (down && !gad.down) {
    gad.down = true; gad.x0 = gad.x = x; gad.y0 = gad.y = y; gad.downAt = ms;
    gad.downBtn = gButtonAt(x, y); gad.pressedDrawn = false;
    gad.downId[0] = 0; if (gad.downBtn >= 0) snprintf(gad.downId, sizeof(gad.downId), "%s", gad.btn[gad.downBtn].id);
    int b = gad.downBtn;
    gEvent("on_down", 3, [&](lua_State *L) { lua_pushinteger(L, x); lua_pushinteger(L, y); gPushBtn(L, b); });
    gad.downBtn = gFindBtn(gad.downId);              // (on_down may have drawn its buttons again)
    if (gad.on && !gad.broken && gad.downBtn >= 0) { gDrawButton(gad.btn[gad.downBtn], true); gad.pressedDrawn = true; }
  } else if (down) {
    gad.x = x; gad.y = y;
    gad.downBtn = gFindBtn(gad.downId);
    if (gad.pressedDrawn && gad.downBtn >= 0 && gButtonAt(x, y) != gad.downBtn) { gDrawButton(gad.btn[gad.downBtn], false); gad.pressedDrawn = false; }   // slid off it
  } else if (gad.down) {
    gad.down = false;
    x = gad.x; y = gad.y;
    int dx = x - gad.x0, dy = y - gad.y0, adx = dx < 0 ? -dx : dx, ady = dy < 0 ? -dy : dy;
    gad.downBtn = gFindBtn(gad.downId);
    if (gad.pressedDrawn && gad.downBtn >= 0) gDrawButton(gad.btn[gad.downBtn], false);
    int b = gad.downBtn >= 0 && gButtonAt(x, y) == gad.downBtn ? gad.downBtn : -1;
    char bid[24]; bid[0] = 0; if (b >= 0) snprintf(bid, sizeof(bid), "%s", gad.btn[b].id);
    gEvent("on_up", 3, [&](lua_State *L) { lua_pushinteger(L, x); lua_pushinteger(L, y); if (bid[0]) lua_pushstring(L, bid); else lua_pushnil(L); });
    if (!gad.on || gad.broken) { gPresent(false); return; }
    if ((adx >= 60 || ady >= 60) && ms - gad.downAt < 900) {
      const char *dir = adx > ady ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
      gEvent("on_swipe", 1, [&](lua_State *L) { lua_pushstring(L, dir); });
    } else if (adx < 24 && ady < 24) {
      gEvent("on_tap", 3, [&](lua_State *L) { lua_pushinteger(L, x); lua_pushinteger(L, y); if (bid[0]) lua_pushstring(L, bid); else lua_pushnil(L); });
    }
  }
  if (gad.on) gPresent(false);
}

// The motion chip's reading (milli-g, the watch's own axes), about 30 times a second while a gadget wants motion.
static void gadMotion(uint32_t ms, int ax, int ay, int az) {
  if (!gad.on || gad.broken) return;
  float mag = sqrtf((float)ax * ax + (float)ay * ay + (float)az * az);
  if (fabsf(mag - 1000.0f) > 850.0f) {                // a jolt: two within 0.6 s is a shake
    if (ms - gad.bumpAt > 90) { gad.bumps = ms - gad.bumpAt < 600 ? gad.bumps + 1 : 1; gad.bumpAt = ms; }
    if (gad.bumps >= 2 && ms - gad.shakeAt > 800) {
      gad.shakeAt = ms; gad.bumps = 0; gad.lastPerson = ms;
      gEvent("on_shake", 0, [](lua_State *) {});
      if (gad.on) gPresent(false);
    }
  }
  float tx = ax / 1000.0f, ty = ay / 1000.0f;
#if NEDDY_ROUND
  if (frRot == 2) { tx = -tx; ty = -ty; }             // the picture is turned over: so is "left"
#endif
  float was = gad.tx + gad.ty;
  gad.tx += 0.35f * (tx - gad.tx); gad.ty += 0.35f * (ty - gad.ty);
  if (gad.hasTilt && fabsf(gad.tx + gad.ty - was) > 0.04f) gad.lastPerson = ms;   // tilting a tilt gadget is using it
}

// Every turn of the sketch's loop while a gadget is open: timers, ticks, tilt, confetti, saving, and closing when nobody uses it.
static void gadTick(uint32_t ms, bool redrawAll) {
  if (!gad.on) return;
  if (redrawAll) { if (gad.broken) gPresentRows(gad.base, 0, UI_H - 1); else gPresent(true); }
  if ((int32_t)(ms - gad.lastPerson) > (int32_t)gad.idleMs) { gadClose(1); return; }   // (signed: a touch stamped a moment ahead isn't "ages ago")
  if (gad.broken) return;
  for (int i = 0; i < G_TIMERS && gad.on && !gad.broken; i++) {
    if (!gad.tmr[i].ref || (int32_t)(ms - gad.tmr[i].at) < 0) continue;
    int ref = gad.tmr[i].ref; gad.tmr[i].ref = 0;
    lua_rawgeti(gad.L, LUA_REGISTRYINDEX, ref);
    luaL_unref(gad.L, LUA_REGISTRYINDEX, ref);
    gRun(0, G_EVENT_MS);
  }
  if (!gad.on || gad.broken) return;
  if (gad.hasTilt && ms - gad.lastTilt >= G_TILT_MS) {
    gad.lastTilt = ms;
    float tx = gad.tx < -1 ? -1 : gad.tx > 1 ? 1 : gad.tx, ty = gad.ty < -1 ? -1 : gad.ty > 1 ? 1 : gad.ty;
    gEvent("on_tilt", 2, [&](lua_State *L) { lua_pushnumber(L, tx); lua_pushnumber(L, ty); });
  }
  if (!gad.on || gad.broken) return;
  if (gad.hasTick && ms - gad.lastTick >= G_TICK_MS) {
    uint32_t dt = ms - gad.lastTick;
    gad.lastTick = ms;
    gEvent("on_tick", 1, [&](lua_State *L) { lua_pushinteger(L, dt); });
  }
  if (!gad.on || gad.broken) return;
  if (gad.confettiUntil) {
    if ((int32_t)(ms - gad.confettiUntil) >= 0) { gad.confettiUntil = 0; gPresent(true); }
    else if (ms - gad.confettiAt >= 40) { gConfettiStep(ms - gad.confettiAt); gad.confettiAt = ms; gPresent(true); }
  } else gPresent(false);
  if (gad.saveDirty && ms - gad.savedAt > G_SAVE_EVERY_MS) gSaveNow();
}
