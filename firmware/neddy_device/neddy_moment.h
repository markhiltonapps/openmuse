// Neddy's moments: bigger one-off animations (neddy_moments.h, made by firmware/tools/make_moments.py) that make him feel alive
// inside the watch. This file decodes their frames and draws the start-up entrance: he flies up from below the screen on his
// jetpack, slows with a little overshoot and settles (Disney's "ease out" and "overshoot"), his smoke stays where the jets left it
// and drifts and fades, then the flames sputter out, he lands and waves. The drawn frames are his own animation at 12 a second
// ("on twos", as hand-drawn films are); his position and the smoke move on every screen frame, so the motion stays smooth.
//
// No Arduino here: the sketch gives it memory (moAlloc, the big PSRAM), the screen (uiOut.blit) and the time; ui_sim.cpp runs the
// same code on a computer and writes its frames.
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include <stdio.h>
#include "neddy_jpg.h"
#include "neddy_moments.h"

// ---- decoding (the scenes' decoder, neddy_jpg.c, with a clip's own size)
struct MoDec { const uint8_t *p; size_t left; uint16_t *dst; int w; };
static size_t moIn(NJDEC *jd, uint8_t *buf, size_t n) {
  MoDec *d = (MoDec *)jd->device;
  if (n > d->left) n = d->left;
  if (buf) memcpy(buf, d->p, n);
  d->p += n; d->left -= n;
  return n;
}
static int moOut(NJDEC *jd, void *bitmap, NJRECT *r) {
  MoDec *d = (MoDec *)jd->device;
  const uint16_t *src = (const uint16_t *)bitmap;
  int w = r->right - r->left + 1;
  for (int y = r->top; y <= r->bottom; y++) memcpy(d->dst + y * d->w + r->left, src + (y - r->top) * w, w * 2);
  return 1;
}
static void *(*moAlloc)(size_t) = nullptr;       // the sketch points this at PSRAM; without it, malloc (the PC tests)
#define MO_POOL 16384
static void *moPool = nullptr;
static uint16_t *moSprite = nullptr;             // one decoded frame (big enough for the largest clip)
static uint16_t *moCanvas = nullptr;             // the whole screen, composed here before it is sent
static int moSpriteMax() { int m = 0; for (int i = 0; i < MO_COUNT; i++) if (MO_CLIPS[i].w * MO_CLIPS[i].h > m) m = MO_CLIPS[i].w * MO_CLIPS[i].h; return m; }
static bool moMemory() {
  void *(*a)(size_t) = moAlloc ? moAlloc : malloc;
  if (!moPool) moPool = a(MO_POOL);
  if (!moSprite) moSprite = (uint16_t *)a((size_t)moSpriteMax() * 2);
  if (!moCanvas) moCanvas = (uint16_t *)a((size_t)UI_W * UI_H * 2);
  return moPool && moSprite && moCanvas;
}
// Decodes frame `f` of `clip` into moSprite (clip w x h). False when it couldn't (no memory, a bad frame).
static bool moDecode(int clip, int f) {
  if (clip < 0 || clip >= MO_COUNT || !moMemory()) return false;
  const MoClip &c = MO_CLIPS[clip];
  if (f < 0) f = 0;
  if (f >= c.count) f = c.count - 1;
  const int k = c.first + f;
  MoDec d = { MO_DATA + MO_OFF[k], (size_t)(MO_OFF[k + 1] - MO_OFF[k]), moSprite, c.w };
  NJDEC jd;
  if (njd_prepare(&jd, moIn, moPool, MO_POOL, &d) != NJDR_OK) return false;
  if (jd.width != c.w || jd.height != c.h) return false;
  return njd_decomp(&jd, moOut, 0) == NJDR_OK;
}

// ---- drawing into the canvas
static inline uint16_t moMax(uint16_t a, uint16_t b) {           // each colour channel takes the brighter: his black melts away
  uint16_t r = (a & 0xF800) > (b & 0xF800) ? a & 0xF800 : b & 0xF800;
  uint16_t g = (a & 0x07E0) > (b & 0x07E0) ? a & 0x07E0 : b & 0x07E0;
  uint16_t bl = (a & 0x001F) > (b & 0x001F) ? a & 0x001F : b & 0x001F;
  return (uint16_t)(r | g | bl);
}
// The sprite with its top-left at (x, y), clipped to the screen.
static void moPutSprite(int clip, int x, int y) {
  const MoClip &c = MO_CLIPS[clip];
  for (int r = 0; r < c.h; r++) {
    int yy = y + r;
    if (yy < 0 || yy >= UI_H) continue;
    uint16_t *dst = moCanvas + yy * UI_W;
    const uint16_t *src = moSprite + r * c.w;
    for (int k = 0; k < c.w; k++) { int xx = x + k; if (xx >= 0 && xx < UI_W && src[k]) dst[xx] = moMax(dst[xx], src[k]); }
  }
}
// A soft round puff: brightest in the middle, nothing at its edge. Adds its light to what's there (two puffs make a denser cloud).
static void moPuff(float cx, float cy, float rad, float bright, int red, int green, int blue) {
  if (rad < 1 || bright <= 0.01f) return;
  int y0 = (int)(cy - rad), y1 = (int)(cy + rad), x0 = (int)(cx - rad), x1 = (int)(cx + rad);
  if (y0 < 0) y0 = 0; if (y1 >= UI_H) y1 = UI_H - 1; if (x0 < 0) x0 = 0; if (x1 >= UI_W) x1 = UI_W - 1;
  const float inv = 1.0f / (rad * rad);
  for (int y = y0; y <= y1; y++) {
    uint16_t *row = moCanvas + y * UI_W;
    const float dy = y - cy;
    for (int x = x0; x <= x1; x++) {
      const float dx = x - cx, d = (dx * dx + dy * dy) * inv;
      if (d >= 1) continue;
      const float a = (1 - d) * (1 - d) * bright;
      uint16_t p = row[x];
      // (green moves in steps of two, like red and blue, or faint grey smoke turns green: green has the finer steps in RGB565)
      int r = ((p >> 11) & 31) + (int)(red * a / 8 + 0.5f), g = ((p >> 5) & 63) + 2 * (int)(green * a / 8 + 0.5f), b = (p & 31) + (int)(blue * a / 8 + 0.5f);
      row[x] = (uint16_t)(((r > 31 ? 31 : r) << 11) | ((g > 63 ? 63 : g) << 5) | (b > 31 ? 31 : b));
    }
  }
}

// ---- the entrance
#define MO_EN_SPEED 1.2f                          // the clip plays a little faster than it was made (4.9 s of it in about 4.1 s)
#define MO_EN_RISE_MS 1500                        // from below the screen to his place
#define MO_EN_HOLD_MS 450                         // the wave's last frame stays a moment before the watch carries on
#define MO_EN_PUFFS 128
struct MoPuff { float x, y, vx, vy; uint32_t born; bool on; };
// (The puffs live in PSRAM with the canvas: the chip's own small memory is kept for Bluetooth, Wi-Fi and secure connections.)
static MoPuff *moPuffs = nullptr;
static struct {
  uint32_t rng, lastSpawn;
  int frame;                                     // the clip frame in moSprite (-1: none yet)
  int dirtyTop, dirtyBottom;                     // rows drawn last time (cleared and sent again next time)
} moEn;
static float moRand() { moEn.rng ^= moEn.rng << 13; moEn.rng ^= moEn.rng >> 17; moEn.rng ^= moEn.rng << 5; return (moEn.rng & 0xFFFF) / 65535.0f; }
static uint32_t moEntranceLength() { return (uint32_t)(MO_CLIPS[MO_ENTRANCE].count * 1000.0f / MO_CLIPS[MO_ENTRANCE].fps / MO_EN_SPEED) + MO_EN_HOLD_MS; }
// Ease out with a little overshoot ("back"): he slows into his place, goes a touch past it and settles.
static float moEaseOutBack(float p) { const float c = 1.25f; p -= 1; return 1 + (c + 1) * p * p * p + c * p * p; }
// Where his frame's top-left is at time t (ms from the start).
static void moEntrancePos(uint32_t t, int *x, int *y) {
  const MoClip &c = MO_CLIPS[MO_ENTRANCE];
  const float restY = UI_CY - c.h / 2.0f + 8, startY = UI_H + 24;
  float p = t >= MO_EN_RISE_MS ? 1.0f : moEaseOutBack(t / (float)MO_EN_RISE_MS);
  float fy = startY + (restY - startY) * p;
  // A gentle sway while the jets fire, gone once he has landed.
  const float flying = t < 1900 ? 1.0f : t < 2400 ? (2400 - t) / 500.0f : 0.0f;
  float fx = UI_CX - c.w / 2.0f + 5.0f * sinf(t * 0.0048f) * flying;
  *x = (int)fx; *y = (int)fy;
}
static void moEntranceStart() {
  memset(&moEn, 0, sizeof(moEn));
  if (!moPuffs) moPuffs = (MoPuff *)(moAlloc ? moAlloc : malloc)(sizeof(MoPuff) * MO_EN_PUFFS);
  if (moPuffs) memset(moPuffs, 0, sizeof(MoPuff) * MO_EN_PUFFS);
  moEn.rng = 0x2545F491u; moEn.frame = -1; moEn.dirtyTop = 0; moEn.dirtyBottom = UI_H;
}
// Draws the entrance at time t (ms from its start) and sends the rows that changed. Returns false once it has finished.
static bool moEntranceDraw(uint32_t t) {
  if (!moMemory() || !moPuffs) return false;
  if (t >= moEntranceLength()) return false;
  const MoClip &c = MO_CLIPS[MO_ENTRANCE];
  int f = (int)(t * MO_EN_SPEED * c.fps / 1000.0f);
  if (f >= c.count) f = c.count - 1;
  if (f != moEn.frame) { if (!moDecode(MO_ENTRANCE, f)) return false; moEn.frame = f; }
  int sx, sy;
  moEntrancePos(t, &sx, &sy);
  // New puffs from each jet that's firing, every 20 ms (often enough to make one soft trail, not a string of dots), a little
  // below the flame's tip (the drawn flame has its own smoke right at the nozzle), pushed down and out.
  if (t - moEn.lastSpawn >= 14 || moEn.lastSpawn == 0) {
    moEn.lastSpawn = t ? t : 1;
    for (int j = 0; j < 2; j++) {
      int jx = MO_JETS[f][j * 2], jy = MO_JETS[f][j * 2 + 1];
      if (jx < 0) continue;
      for (int i = 0; i < MO_EN_PUFFS; i++) {
        MoPuff &q = moPuffs[i];
        if (q.on) continue;
        q.on = true; q.born = t;
        q.x = sx + jx + (moRand() - 0.5f) * 10; q.y = sy + jy + 10;
        q.vx = (moRand() - 0.5f) * 50 + (j ? 14 : -14); q.vy = 40 + moRand() * 50;
        break;
      }
    }
  }
  // Clear what was drawn last time, then the smoke, then Neddy over it.
  int top = UI_H, bottom = 0;
  if (moEn.dirtyBottom > moEn.dirtyTop) memset(moCanvas + moEn.dirtyTop * UI_W, 0, (size_t)(moEn.dirtyBottom - moEn.dirtyTop) * UI_W * 2);
  for (int i = 0; i < MO_EN_PUFFS; i++) {
    MoPuff &q = moPuffs[i];
    if (!q.on) continue;
    const float age = (t - q.born) / 1000.0f, life = 1.5f;
    if (age >= life) { q.on = false; continue; }
    const float k = age / life;
    const float px = q.x + q.vx * age, py = q.y + q.vy * age - 18 * age * age;   // slows and rises a little as it cools
    const float rad = 12 + 34 * sqrtf(k);                                    // grows as it cools: neighbours merge into one plume
    const float bright = (k < 0.2f ? k / 0.2f : 1.0f) * (1 - k) * (1 - k) * 0.12f;   // faint each: they build up where they overlap
    const int warm = k < 0.3f ? (int)(40 * (1 - k / 0.3f)) : 0;               // a touch warm just out of the jet, grey once it cools
    moPuff(px, py, rad, bright, 128 + warm, 128 + warm / 3, 136 - warm / 2);
    if (py - rad < top) top = (int)(py - rad);
    if (py + rad > bottom) bottom = (int)(py + rad) + 1;
  }
  moPutSprite(MO_ENTRANCE, sx, sy);
  if (sy < top) top = sy;
  if (sy + c.h > bottom) bottom = sy + c.h;
  if (top < 0) top = 0;
  if (bottom > UI_H) bottom = UI_H;
  // Send the rows drawn now and the ones drawn last time (so nothing is left behind), whole rows, even-aligned.
  int sendTop = top < moEn.dirtyTop ? top : moEn.dirtyTop, sendBottom = bottom > moEn.dirtyBottom ? bottom : moEn.dirtyBottom;
  sendTop &= ~1; sendBottom = (sendBottom + 1) & ~1;
  if (sendBottom > UI_H) sendBottom = UI_H;
  if (sendBottom > sendTop) uiOut.blit(0, sendTop, UI_W, sendBottom - sendTop, moCanvas + sendTop * UI_W);
  moEn.dirtyTop = top; moEn.dirtyBottom = bottom > top ? bottom : top;
  return true;
}

// ---- the knock, and the low battery
// Neddy walks up to the glass and knocks twice. The drawn clip can't show glass, so the watch sells it, as an animator would: at each
// knock a ring ripples out from his knuckles across the glass, the picture jolts a couple of pixels, and the sketch plays a glassy
// "tink" (moTinkDue). Then, for a low battery, he droops, yawns and points at a battery drawn beside him that needs filling, with how
// much is left above. The knocks are at the clip's frames 11 and 17 (half a second apart), his knuckles at (186, 96) in the frame
// (measured from the art: his raised hand, on the right).
#define MO_KNOCK_A 11
#define MO_KNOCK_B 17
#define MO_KNUCKLE_X 186
#define MO_KNUCKLE_Y 96
#define MO_BAT_TEXT_BOTTOM 156                    // the words above stay put; only the rows below this change while he's tired
static struct { int bat, frame, clip; uint32_t knockAt[2]; bool knocked[2]; bool worded; } moBat;
static int moTinkDue = 0;                         // a knock just landed: the sketch plays a tink and sets this back to 0
static uint32_t moKnockLength() { return (uint32_t)MO_CLIPS[MO_KNOCK].count * 1000 / MO_CLIPS[MO_KNOCK].fps; }
static uint32_t moTiredLength() { return (uint32_t)MO_CLIPS[MO_TIRED].count * 1000 / MO_CLIPS[MO_TIRED].fps; }
#define MO_BAT_GAP_MS 150                         // black between the knock and the battery (a cut, as in a film)
#define MO_BAT_HOLD_MS 2200                       // how long the battery stays once he has pointed at it
#define MO_BAT_SHOW_FRAME 14                      // the tired clip's frame where his arm starts to point: the battery pops in
static uint32_t moBatteryLength() { return moKnockLength() + MO_BAT_GAP_MS + moTiredLength() + MO_BAT_HOLD_MS; }
static void moBatteryStart(int bat) {
  memset(&moBat, 0, sizeof(moBat));
  moBat.bat = bat < 0 ? 0 : bat > 100 ? 100 : bat; moBat.frame = -1; moBat.clip = -1;
  moTinkDue = 0;
}
// A ring on the glass, drawn over everything (it's on the glass, in front of him): a bright outer edge and a dark inner one, as a
// ripple in glass bends the light, so it shows over his cream body as well as over black. Fades as it grows.
static void moRipple(float cx, float cy, float rad, float bright) {
  if (bright <= 0.01f) return;
  const float w = 3.0f;
  int y0 = (int)(cy - rad - w), y1 = (int)(cy + rad + w), x0 = (int)(cx - rad - w), x1 = (int)(cx + rad + w);
  if (y0 < 0) y0 = 0; if (y1 >= UI_H) y1 = UI_H - 1; if (x0 < 0) x0 = 0; if (x1 >= UI_W) x1 = UI_W - 1;
  for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) {
    const float d = sqrtf((x - cx) * (x - cx) + (y - cy) * (y - cy)) - rad;   // >0 outside the ring's line, <0 inside
    if (d >= w || d <= -w) continue;
    uint16_t p = moCanvas[y * UI_W + x];
    int r = (p >> 11) & 31, g = (p >> 5) & 63, b = p & 31;
    if (d >= 0) {                                 // the bright edge, a cool white
      const float a = (1 - d / w) * bright;
      r += (int)(26 * a); g += 2 * (int)(28 * a); b += (int)(31 * a);
    } else {                                      // the dark edge just inside it
      const float k = 1 - 0.4f * (1 + d / w) * bright;
      r = (int)(r * k); g = (int)(g * k); b = (int)(b * k);
    }
    moCanvas[y * UI_W + x] = (uint16_t)(((r > 31 ? 31 : r) << 11) | ((g > 63 ? 63 : g) << 5) | (b > 31 ? 31 : b));
  }
}
static void moFillRect(int x, int y, int w, int h, uint16_t c) {
  for (int r = y; r < y + h; r++) { if (r < 0 || r >= UI_H) continue; for (int k = x; k < x + w; k++) if (k >= 0 && k < UI_W) moCanvas[r * UI_W + k] = c; }
}
// The battery that needs filling: an outline with its cap, filled from the bottom to `level` percent in coral, the fill breathing
// gently so the eye goes to it. `pop` (0..1) grows it in with a little overshoot.
static void moBatteryShape(int cx, int cy, int level, float pop, float breathe) {
  if (pop <= 0) return;
  const int W = (int)(64 * pop) & ~1, H = (int)(124 * pop) & ~1, t = 4;
  if (W < 8 || H < 8) return;
  const uint16_t ink = uiRgb(236, 232, 248);
  const int x = cx - W / 2, y = cy - H / 2;
  moFillRect(x, y, W, t, ink); moFillRect(x, y + H - t, W, t, ink); moFillRect(x, y, t, H, ink); moFillRect(x + W - t, y, t, H, ink);
  moFillRect(cx - W / 6, y - (int)(10 * pop), W / 3, (int)(10 * pop), ink);                       // the cap
  const int inner = H - 2 * t - 8, fill = inner * level / 100 < 6 ? 6 : inner * level / 100;
  const float k = 0.6f + 0.4f * breathe;
  moFillRect(x + t + 4, y + H - t - 4 - fill, W - 2 * t - 8, fill, uiRgb((int)(255 * k), (int)(96 * k), (int)(86 * k)));
}
// Draws the low-battery moment at time t (ms from its start). Returns false once it has finished. The words above the battery are
// drawn once, straight to the screen (moBat.worded), with the sketch's own text; rows above MO_BAT_TEXT_BOTTOM are left alone then.
static bool moBatteryDraw(uint32_t t) {
  if (!moMemory()) return false;
  if (t >= moBatteryLength()) return false;
  const uint32_t knockEnd = moKnockLength(), tiredAt = knockEnd + MO_BAT_GAP_MS;
  if (t < knockEnd) {                                                             // the knock, in the middle of the screen
    const MoClip &c = MO_CLIPS[MO_KNOCK];
    int f = (int)(t * c.fps / 1000); if (f >= c.count) f = c.count - 1;
    if (f != moBat.frame || moBat.clip != MO_KNOCK) { if (!moDecode(MO_KNOCK, f)) return false; moBat.frame = f; moBat.clip = MO_KNOCK; }
    const int ks[2] = { MO_KNOCK_A, MO_KNOCK_B };
    for (int i = 0; i < 2; i++) if (f >= ks[i] && !moBat.knocked[i]) { moBat.knocked[i] = true; moBat.knockAt[i] = t; moTinkDue = 1; }
    int sx = UI_CX - c.w / 2, sy = UI_CY - c.h / 2;
    for (int i = 0; i < 2; i++) if (moBat.knocked[i] && t - moBat.knockAt[i] < 90) { sx += (t - moBat.knockAt[i]) < 45 ? -3 : 2; sy += 2; }   // the jolt
    memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
    moPutSprite(MO_KNOCK, sx, sy);
    for (int i = 0; i < 2; i++) {
      if (!moBat.knocked[i]) continue;
      const float age = (t - moBat.knockAt[i]) / 1000.0f;
      if (age > 0.5f) continue;
      const float k = age / 0.5f;
      moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 10 + 110 * k, (1 - k) * 0.9f);
      if (k < 0.6f) moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 6 + 60 * k, (1 - k / 0.6f) * 0.5f);
    }
    uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
    return true;
  }
  if (t < tiredAt) {                                                              // the cut
    if (moBat.clip != -2) { memset(moCanvas, 0, (size_t)UI_W * UI_H * 2); uiOut.blit(0, 0, UI_W, UI_H, moCanvas); moBat.clip = -2; }
    return true;
  }
  const MoClip &c = MO_CLIPS[MO_TIRED];
  const uint32_t tt = t - tiredAt;
  int f = (int)(tt * c.fps / 1000); if (f >= c.count) f = c.count - 1;
  if (f != moBat.frame || moBat.clip != MO_TIRED) { if (!moDecode(MO_TIRED, f)) return false; moBat.frame = f; moBat.clip = MO_TIRED; }
  const uint32_t showAt = (uint32_t)MO_BAT_SHOW_FRAME * 1000 / c.fps;
  memset(moCanvas + MO_BAT_TEXT_BOTTOM * UI_W, 0, (size_t)(UI_H - MO_BAT_TEXT_BOTTOM) * UI_W * 2);
  const int sx = (UI_CX - 14) & ~1, sy = (UI_CY + 40 - c.h / 2) & ~1;
  moPutSprite(MO_TIRED, sx, sy);
  if (tt >= showAt) {
    const float p = tt - showAt >= 450 ? 1.0f : moEaseOutBack((tt - showAt) / 450.0f);
    const float breathe = 0.5f + 0.5f * sinf((tt - showAt) * 0.0063f);           // about once a second
    moBatteryShape(UI_CX - 86, UI_CY + 44, moBat.bat, p, breathe);
    if (!moBat.worded) {
      moBat.worded = true;
      char pct[8]; snprintf(pct, sizeof(pct), "%d%%", moBat.bat);
      uiTextCentered(NFONT_TITLE, 70, pct, UI_CORAL);
      uiTextCentered(NFONT_MID, 118, moBat.bat <= 10 ? "Please charge me" : "Charge me soon", UI_LABEL);
    }
  }
  uiOut.blit(0, MO_BAT_TEXT_BOTTOM, UI_W, UI_H - MO_BAT_TEXT_BOTTOM, moCanvas + MO_BAT_TEXT_BOTTOM * UI_W);
  return true;
}

// ---- a new notice: Neddy knocks, then rises holding the sheet it's written on
// The peek (his head and hands below the sheet) drawn as it is, top-left at (x, y): the screen's notice card calls this (uiOut.peek).
static void moPeekDraw(int x, int y) {
  if (!moDecode(MO_PEEK, 0)) return;
  const MoClip &c = MO_CLIPS[MO_PEEK];
  uiOut.blit(x & ~1, y & ~1, c.w, c.h, moSprite);
}
// The intro: the knock's middle (frames 6 to 22: his fist comes up, two knocks), a cut, then the blank sheet rises from below with him
// holding it, with a little overshoot, to exactly where the card will draw it; then the card writes the notice on it.
#define MO_NI_FIRST 6
#define MO_NI_LAST 22
#define MO_NI_RISE_MS 520
static struct { int frame, phase; uint32_t knockAt[2]; bool knocked[2]; int px, py, pw, peekTop; } moNi;
static uint32_t moNoticeKnockLength() { return (uint32_t)(MO_NI_LAST - MO_NI_FIRST + 1) * 1000 / MO_CLIPS[MO_KNOCK].fps; }
static uint32_t moNoticeIntroLength() { return moNoticeKnockLength() + MO_BAT_GAP_MS + MO_NI_RISE_MS; }
static void moNoticeIntroStart(int paperX, int paperY, int paperW, int peekTop) {
  memset(&moNi, 0, sizeof(moNi));
  moNi.frame = -1; moNi.px = paperX; moNi.py = paperY; moNi.pw = paperW; moNi.peekTop = peekTop;
  moTinkDue = 0;
}
static bool moNoticeIntroDraw(uint32_t t) {
  if (!moMemory()) return false;
  if (t >= moNoticeIntroLength()) return false;
  const uint32_t knockEnd = moNoticeKnockLength();
  if (t < knockEnd) {
    const MoClip &c = MO_CLIPS[MO_KNOCK];
    int f = MO_NI_FIRST + (int)(t * c.fps / 1000); if (f > MO_NI_LAST) f = MO_NI_LAST;
    if (f != moNi.frame) { if (!moDecode(MO_KNOCK, f)) return false; moNi.frame = f; }
    const int ks[2] = { MO_KNOCK_A, MO_KNOCK_B };
    for (int i = 0; i < 2; i++) if (f >= ks[i] && !moNi.knocked[i]) { moNi.knocked[i] = true; moNi.knockAt[i] = t; moTinkDue = 1; }
    int sx = UI_CX - c.w / 2, sy = UI_CY - c.h / 2;
    for (int i = 0; i < 2; i++) if (moNi.knocked[i] && t - moNi.knockAt[i] < 90) { sx += (t - moNi.knockAt[i]) < 45 ? -3 : 2; sy += 2; }
    memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
    moPutSprite(MO_KNOCK, sx, sy);
    for (int i = 0; i < 2; i++) {
      if (!moNi.knocked[i]) continue;
      const float age = (t - moNi.knockAt[i]) / 1000.0f;
      if (age > 0.5f) continue;
      const float k = age / 0.5f;
      moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 10 + 110 * k, (1 - k) * 0.9f);
      if (k < 0.6f) moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 6 + 60 * k, (1 - k / 0.6f) * 0.5f);
    }
    uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
    return true;
  }
  if (t < knockEnd + MO_BAT_GAP_MS) {
    if (moNi.phase != 1) { memset(moCanvas, 0, (size_t)UI_W * UI_H * 2); uiOut.blit(0, 0, UI_W, UI_H, moCanvas); moNi.phase = 1; }
    return true;
  }
  // The sheet rises: everything (sheet and peek) offset by `off` below its place, easing in with a little overshoot.
  if (moNi.phase != 2) { if (!moDecode(MO_PEEK, 0)) return false; moNi.phase = 2; }
  const float p = moEaseOutBack((t - knockEnd - MO_BAT_GAP_MS) / (float)MO_NI_RISE_MS);
  const int travel = UI_H - moNi.py;
  const int off = (int)(travel * (1 - p)) & ~1;
  memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
  const MoClip &pk = MO_CLIPS[MO_PEEK];
  const int sheetTop = moNi.py + off, sheetBottom = moNi.peekTop + off + 2;
  for (int y = sheetTop < 0 ? 0 : sheetTop; y < sheetBottom && y < UI_H; y++)
    for (int x = moNi.px; x < moNi.px + moNi.pw && x < UI_W; x++) moCanvas[y * UI_W + x] = MO_PAPER_565;
  for (int r = 0; r < pk.h; r++) {
    const int y = moNi.peekTop + off + r;
    if (y < 0 || y >= UI_H) continue;
    memcpy(moCanvas + y * UI_W + moNi.px, moSprite + r * pk.w, (size_t)pk.w * 2);
  }
  uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
  return true;
}
