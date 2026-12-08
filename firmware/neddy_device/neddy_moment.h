// Neddy's moments: bigger one-off animations (neddy_moments.h, made by firmware/tools/make_moments.py) that make him feel alive
// inside the watch (the entrance and the goodbye, the knock, the low battery, a notice on paper, plugged in and full). This file
// decodes their frames and draws them. The start-up entrance: he flies up from below the screen on his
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
static const float MO_DITHER[16] = { 0.03f, 0.53f, 0.16f, 0.66f, 0.78f, 0.28f, 0.91f, 0.41f, 0.22f, 0.72f, 0.09f, 0.59f, 0.97f, 0.47f, 0.84f, 0.34f };
// A soft round puff: brightest in the middle, nothing at its edge. Adds its light to what's there (two puffs make a denser cloud).
// `seed` shifts the dither pattern for this puff: with one shared pattern, many overlapping puffs round up on the same pixels every
// time and build a hard checkerboard; shifted, they average out.
static void moPuff(float cx, float cy, float rad, float bright, int red, int green, int blue, int seed = 0) {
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
      if (a < 0.004f) continue;                          // too faint to add even one step: left black (no dithered speckle)
      uint16_t p = row[x];
      // (green moves in steps of two, like red and blue, or faint grey smoke turns green: green has the finer steps in RGB565). The
      // rounding is dithered (a 4x4 ordered pattern), so a faint puff fades out at its edge instead of ending in a visible ring.
      const float dz = MO_DITHER[((y + (seed >> 2)) & 3) * 4 + ((x + seed) & 3)];
      int r = ((p >> 11) & 31) + (int)(red * a / 8 + dz), g = ((p >> 5) & 63) + 2 * (int)(green * a / 8 + dz), b = (p & 31) + (int)(blue * a / 8 + dz);
      row[x] = (uint16_t)(((r > 31 ? 31 : r) << 11) | ((g > 63 ? 63 : g) << 5) | (b > 31 ? 31 : b));
    }
  }
}

// ---- the entrance
#define MO_EN_SPEED 1.2f                          // the clip plays a little faster than it was made (4.9 s of it in about 4.1 s)
#define MO_EN_RISE_MS 1500                        // from below the screen to his place
#define MO_EN_HOLD_MS 450                         // the wave's last frame stays a moment before the watch carries on
#define MO_EN_PUFFS 192
struct MoPuff { float x, y, vx, vy, k; uint32_t born; bool on; };   // (k: its brightness, 1 for the usual)
// (The puffs live in PSRAM with the canvas: the chip's own small memory is kept for Bluetooth, Wi-Fi and secure connections.)
static MoPuff *moPuffs = nullptr;
static struct {
  uint32_t rng, lastSpawn;
  int frame;                                     // the clip frame in moSprite (-1: none yet)
  int dirtyTop, dirtyBottom;                     // rows drawn last time (cleared and sent again next time)
  float jetX[2], jetY[2]; bool jetOn[2];          // where each jet's last puff came from (a fast climb fills the gap between)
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
// ---- the smoke (shared by the entrance and the goodbye): puffs from the jets that stay in the world, grow, drift and fade
// New puffs from each jet that's firing in frame `f` of the entrance clip, drawn at (sx, sy), every 14 ms (often enough to make one
// soft trail, not a string of dots), a little below the flame's tip (the drawn flame has its own smoke right at the nozzle), pushed
// down and out. `burst` puffs a jet at once (ignition: a thick cloud at the start).
static void moSpawnPuffs(uint32_t t, int f, int sx, int sy, int burst) {
  if (!(t - moEn.lastSpawn >= 14 || moEn.lastSpawn == 0)) return;
  moEn.lastSpawn = t ? t : 1;
  if (f < 0 || f >= MO_CLIPS[MO_ENTRANCE].count) return;
  for (int j = 0; j < 2; j++) {
    int jx = MO_JETS[f][j * 2], jy = MO_JETS[f][j * 2 + 1];
    if (jx < 0) { moEn.jetOn[j] = false; continue; }
    const float tx = sx + jx, ty = sy + jy + 10;
    // Moving fast (the goodbye's climb), the jet has travelled since its last puff: puffs every ~9 px along the way, so the trail is
    // one column of smoke, not a string of beads. Those are left behind in the world (hardly any push of their own).
    int steps = 1;
    float dx = 0, dy = 0;
    if (moEn.jetOn[j]) {
      dx = tx - moEn.jetX[j]; dy = ty - moEn.jetY[j];
      const float d = sqrtf(dx * dx + dy * dy);
      steps = (int)(d / 9) + 1;
      if (steps > 8) steps = 8;
    }
    moEn.jetX[j] = tx; moEn.jetY[j] = ty; moEn.jetOn[j] = true;
    const int n = steps > burst ? steps : burst;
    for (int b = 0; b < n; b++) {
      const float along = steps > 1 ? (float)(b + 1) / n : 1.0f;      // from the last puff's place to here
      for (int i = 0; i < MO_EN_PUFFS; i++) {
        MoPuff &q = moPuffs[i];
        if (q.on) continue;
        q.on = true; q.born = t;
        q.x = tx - dx * (1 - along) + (moRand() - 0.5f) * 10; q.y = ty - dy * (1 - along);
        q.k = 1.0f;
        if (burst > 1) {                                                     // ignition: a low, wide cloud round his feet, not two balls
          q.vx = (j ? 1.0f : -1.0f) * (60 + moRand() * 80); q.vy = 10 + moRand() * 15; q.k = 0.65f;
        } else {
          const float push = steps > 2 ? 0.35f : 1.0f;
          q.vx = ((moRand() - 0.5f) * 50 + (j ? 14 : -14)) * push; q.vy = (40 + moRand() * 50) * push;
        }
        break;
      }
    }
  }
}
// Clears what was drawn last time, then draws every live puff into the canvas; widens [top, bottom) to cover them.
static void moDrawPuffs(uint32_t t, int *top, int *bottom) {
  if (moEn.dirtyBottom > moEn.dirtyTop) memset(moCanvas + moEn.dirtyTop * UI_W, 0, (size_t)(moEn.dirtyBottom - moEn.dirtyTop) * UI_W * 2);
  for (int i = 0; i < MO_EN_PUFFS; i++) {
    MoPuff &q = moPuffs[i];
    if (!q.on) continue;
    const float age = (t - q.born) / 1000.0f, life = 1.5f;
    if (age >= life) { q.on = false; continue; }
    const float k = age / life;
    const float px = q.x + q.vx * age, py = q.y + q.vy * age - 18 * age * age;   // slows and rises a little as it cools
    const float rad = 12 + 34 * sqrtf(k);                                    // grows as it cools: neighbours merge into one plume
    const float bright = (k < 0.2f ? k / 0.2f : 1.0f) * (1 - k) * (1 - k) * 0.12f * q.k;   // faint each: they build up where they overlap
    const int warm = k < 0.3f ? (int)(40 * (1 - k / 0.3f)) : 0;               // a touch warm just out of the jet, grey once it cools
    moPuff(px, py, rad, bright, 128 + warm, 128 + warm / 3, 136 - warm / 2, i * 7);
    if (py - rad < *top) *top = (int)(py - rad);
    if (py + rad > *bottom) *bottom = (int)(py + rad) + 1;
  }
}
static bool moPuffsLeft() { for (int i = 0; i < MO_EN_PUFFS; i++) if (moPuffs[i].on) return true; return false; }
// Sends the rows drawn now and the ones drawn last time (so nothing is left behind), whole rows, even-aligned.
static void moSendRows(int top, int bottom) {
  if (top < 0) top = 0;
  if (bottom > UI_H) bottom = UI_H;
  int sendTop = top < moEn.dirtyTop ? top : moEn.dirtyTop, sendBottom = bottom > moEn.dirtyBottom ? bottom : moEn.dirtyBottom;
  sendTop &= ~1; sendBottom = (sendBottom + 1) & ~1;
  if (sendBottom > UI_H) sendBottom = UI_H;
  if (sendBottom > sendTop) uiOut.blit(0, sendTop, UI_W, sendBottom - sendTop, moCanvas + sendTop * UI_W);
  moEn.dirtyTop = top; moEn.dirtyBottom = bottom > top ? bottom : top;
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
  moSpawnPuffs(t, f, sx, sy, 1);
  // Clear what was drawn last time, then the smoke, then Neddy over it.
  int top = UI_H, bottom = 0;
  moDrawPuffs(t, &top, &bottom);
  moPutSprite(MO_ENTRANCE, sx, sy);
  if (sy < top) top = sy;
  if (sy + c.h > bottom) bottom = sy + c.h;
  moSendRows(top, bottom);
  return true;
}

// ---- the goodbye (Turn off): the entrance the other way round. He stands and waves goodbye, lowers his hand, his jets light with a
// puff of smoke (anticipation: his knees bend first, the landing played backwards), and he rockets up and off the top of the screen, faster and faster; his
// smoke stays behind, drifts and fades to black, and then the watch switches off. Made from the entrance's own frames: its wave (46 to
// the last) played forward, its landing (35 down to 12) played backwards as a take-off, then its hover (12 to 23) while he climbs.
#define MO_GB_WAVE_FROM 46
#define MO_GB_WAVE_MS 1100                        // the wave, at the clip's own speed
#define MO_GB_HOLD_MS 250                         // his hand stays up a beat
#define MO_GB_DOWN_TO 47
#define MO_GB_DOWN_MS 420                         // the hand comes down, quicker than it went up
#define MO_GB_BACK_FROM 35                        // after the hand: the landing backwards from here (knees bend, jets light, he rises)
#define MO_GB_BACK_FPS 24                         // twice the clip's speed: a take-off is quicker than a landing
#define MO_GB_LIFT_FROM 24                        // the first frame (going backwards) whose jets are lit (MO_JETS): the climb starts
#define MO_GB_LIFT_TO 12                          // then the hover (12 to 23) on a loop while he climbs
#define MO_GB_CLIMB_MS 860                        // from his place to above the screen, ease in
#define MO_GB_AFTER_MS 1600                       // at most, the smoke on its own, fading (it ends sooner once the last puff is gone)
static int moWhooshDue = 0;                       // the jets just lit: the sketch plays the whoosh and sets this back to 0
static bool moGbLit = false;                      // (asked for once)
static uint32_t moGoodbyeLiftAt() { return MO_GB_WAVE_MS + MO_GB_HOLD_MS + MO_GB_DOWN_MS; }
static uint32_t moGoodbyeJetsAt() { return moGoodbyeLiftAt() + (uint32_t)(MO_GB_BACK_FROM - MO_GB_LIFT_FROM) * 1000 / MO_GB_BACK_FPS; }
static uint32_t moGoodbyeLength() { return moGoodbyeJetsAt() + MO_GB_CLIMB_MS + MO_GB_AFTER_MS; }
static void moGoodbyeStart() { moEntranceStart(); moWhooshDue = 0; moGbLit = false; }
// Which entrance frame shows at t, and where his frame's top-left is.
static int moGoodbyeFrame(uint32_t t, int *x, int *y) {
  const MoClip &c = MO_CLIPS[MO_ENTRANCE];
  const int last = c.count - 1;
  const float restY = UI_CY - c.h / 2.0f + 8;
  float fy = restY, fx = UI_CX - c.w / 2.0f;
  int f;
  const uint32_t lift = moGoodbyeLiftAt();
  if (t < MO_GB_WAVE_MS) {
    f = MO_GB_WAVE_FROM + (int)(t * c.fps / 1000);
    if (f > last) f = last;
  } else if (t < MO_GB_WAVE_MS + MO_GB_HOLD_MS) {
    f = last;
  } else if (t < lift) {
    const float p = (t - MO_GB_WAVE_MS - MO_GB_HOLD_MS) / (float)MO_GB_DOWN_MS;
    f = last - (int)(p * (last - MO_GB_DOWN_TO));
  } else {
    const uint32_t u = t - lift;
    // backwards through the landing (knees bend, jets light, he straightens up), then the hover on a loop while he climbs
    const int back = (int)(u * MO_GB_BACK_FPS / 1000);
    if (back <= MO_GB_BACK_FROM - MO_GB_LIFT_TO) f = MO_GB_BACK_FROM - back;
    else f = MO_GB_LIFT_TO + (int)((u * c.fps / 1000) % 12);
    const uint32_t jets = moGoodbyeJetsAt();
    if (t > jets) {
      const float k = (t - jets) / (float)MO_GB_CLIMB_MS;                             // ease in: slow, faster, gone
      const float travel = restY + c.h + 40;
      fy = restY - travel * k * k;
      fx += 4.0f * sinf((t - jets) * 0.0048f);                                        // a little sway while the jets fire
    }
  }
  *x = (int)fx; *y = (int)fy;
  return f;
}
// Draws the goodbye at time t (ms from its start) and sends the rows that changed. Returns false once it has finished.
static bool moGoodbyeDraw(uint32_t t) {
  if (!moMemory() || !moPuffs) return false;
  if (t >= moGoodbyeLength()) return false;
  const MoClip &c = MO_CLIPS[MO_ENTRANCE];
  int sx, sy;
  const int f = moGoodbyeFrame(t, &sx, &sy);
  const uint32_t lift = moGoodbyeLiftAt();
  const bool gone = sy + c.h < 0;
  if (!gone && f != moEn.frame) { if (!moDecode(MO_ENTRANCE, f)) return false; moEn.frame = f; }
  const uint32_t jets = moGoodbyeJetsAt();
  if (t >= lift && !gone && (MO_JETS[f][0] >= 0 || MO_JETS[f][2] >= 0)) {
    if (!moGbLit) { moGbLit = true; moWhooshDue = 1; }
    moSpawnPuffs(t, f, sx, sy, t < jets + 200 ? 3 : 1);                                // ignition: a thick cloud, then the trail
  }
  int top = UI_H, bottom = 0;
  moDrawPuffs(t, &top, &bottom);
  if (!gone) {
    moPutSprite(MO_ENTRANCE, sx, sy);
    if (sy < top) top = sy;
    if (sy + c.h > bottom) bottom = sy + c.h;
  }
  moSendRows(top, bottom);
  if (gone && t > jets + MO_GB_CLIMB_MS && !moPuffsLeft()) return false;   // nothing left on the glass
  return true;
}

// ---- the knock, and the low battery
// Neddy walks up to the glass and knocks three times: "tink, tink, tink". In the clip his knuckles curl onto the glass at frames 8
// and 13 (his fingers bend towards us); the watch plays the swing between them (frames 9 to 13) once more for the third knock, so the
// three are evenly spaced, about 0.4 s apart, then he lowers his hand (frames 14 to 21; later in the clip he would knock again).
// The drawn clip can't show glass, so the watch sells it, as an animator would: at each knock a ring ripples out from his knuckles
// across the glass, the picture jolts a couple of pixels, and the sketch plays a glassy "tink" (moTinkDue). Then, for a low battery,
// he droops, yawns and points at a battery drawn beside him that needs filling, with how much is left above. His knuckles are at
// (186, 96) in the frame (measured from the art: his raised hand, on the right).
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
static const uint8_t MO_KN_SEQ[] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21 };
#define MO_KN_STEPS ((int)sizeof(MO_KN_SEQ))
#define MO_KN_HITS 3
static const uint8_t MO_KN_HIT[MO_KN_HITS] = { 8, 13, 18 };        // the steps where a knuckle meets the glass (frames 8, 13, 13)
#define MO_KNUCKLE_X 186
#define MO_KNUCKLE_Y 96
#define MO_BAT_TEXT_BOTTOM 156                    // the words above stay put; only the rows below this change while he's tired
static int moTinkDue = 0;                         // a knock just landed: the sketch plays a tink and sets this back to 0
struct MoKnock { int first, frame; uint32_t at[MO_KN_HITS]; bool hit[MO_KN_HITS]; };
static void moKnockStart(MoKnock &k, int first) { memset(&k, 0, sizeof(k)); k.first = first; k.frame = -1; moTinkDue = 0; }
static uint32_t moKnockLength(int first = 0) { return (uint32_t)(MO_KN_STEPS - first) * 1000 / MO_CLIPS[MO_KNOCK].fps; }
// Draws the knock full screen at t ms after it started (at step k.first). False if a frame couldn't be read.
static bool moKnockDraw(MoKnock &k, uint32_t t) {
  const MoClip &c = MO_CLIPS[MO_KNOCK];
  int s = k.first + (int)(t * c.fps / 1000); if (s >= MO_KN_STEPS) s = MO_KN_STEPS - 1;
  const int f = MO_KN_SEQ[s];
  if (f != k.frame) { if (!moDecode(MO_KNOCK, f)) return false; k.frame = f; }
  for (int i = 0; i < MO_KN_HITS; i++) if (s >= MO_KN_HIT[i] && !k.hit[i]) { k.hit[i] = true; k.at[i] = t; moTinkDue = 1; }
  int sx = UI_CX - c.w / 2, sy = UI_CY - c.h / 2;
  for (int i = 0; i < MO_KN_HITS; i++) if (k.hit[i] && t - k.at[i] < 90) { sx += (t - k.at[i]) < 45 ? -3 : 2; sy += 2; }   // the jolt
  memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
  moPutSprite(MO_KNOCK, sx, sy);
  for (int i = 0; i < MO_KN_HITS; i++) {
    if (!k.hit[i]) continue;
    const float age = (t - k.at[i]) / 1000.0f;
    if (age > 0.5f) continue;
    const float q = age / 0.5f;
    moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 10 + 110 * q, (1 - q) * 0.9f);
    if (q < 0.6f) moRipple(sx + MO_KNUCKLE_X, sy + MO_KNUCKLE_Y, 6 + 60 * q, (1 - q / 0.6f) * 0.5f);
  }
  uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
  return true;
}
static struct { int bat, frame, clip; bool worded; MoKnock knock; } moBat;
static uint32_t moTiredLength() { return (uint32_t)MO_CLIPS[MO_TIRED].count * 1000 / MO_CLIPS[MO_TIRED].fps; }
#define MO_BAT_GAP_MS 150                         // black between the knock and the battery (a cut, as in a film)
#define MO_BAT_HOLD_MS 2200                       // how long the battery stays once he has pointed at it
#define MO_BAT_SHOW_FRAME 14                      // the tired clip's frame where his arm starts to point: the battery pops in
static uint32_t moBatteryLength() { return moKnockLength() + MO_BAT_GAP_MS + moTiredLength() + MO_BAT_HOLD_MS; }
static void moBatteryStart(int bat) {
  memset(&moBat, 0, sizeof(moBat));
  moBat.bat = bat < 0 ? 0 : bat > 100 ? 100 : bat; moBat.frame = -1; moBat.clip = -1;
  moKnockStart(moBat.knock, 0);
}
static void moFillRect(int x, int y, int w, int h, uint16_t c) {
  for (int r = y; r < y + h; r++) { if (r < 0 || r >= UI_H) continue; for (int k = x; k < x + w; k++) if (k >= 0 && k < UI_W) moCanvas[r * UI_W + k] = c; }
}
// The battery that needs filling: an outline with its cap, filled from the bottom to `level` percent in coral, the fill breathing
// gently so the eye goes to it. `pop` (0..1) grows it in with a little overshoot.
// `rgb` is the fill's colour (coral, or green while charging); `sweep` (0..1, or below 0 for none) a bright band rising through the
// fill, as a phone shows charging.
static void moBatteryShape(int cx, int cy, int level, float pop, float breathe, const int *rgb = nullptr, float sweep = -1) {
  if (pop <= 0) return;
  const int W = (int)(64 * pop) & ~1, H = (int)(124 * pop) & ~1, t = 4;
  if (W < 8 || H < 8) return;
  const uint16_t ink = uiRgb(236, 232, 248);
  const int x = cx - W / 2, y = cy - H / 2;
  moFillRect(x, y, W, t, ink); moFillRect(x, y + H - t, W, t, ink); moFillRect(x, y, t, H, ink); moFillRect(x + W - t, y, t, H, ink);
  moFillRect(cx - W / 6, y - (int)(10 * pop), W / 3, (int)(10 * pop), ink);                       // the cap
  const int inner = H - 2 * t - 8, fill = inner * level / 100 < 6 ? 6 : inner * level / 100;
  const float k = 0.6f + 0.4f * breathe;
  static const int coral[3] = { 255, 96, 86 };
  const int *c = rgb ? rgb : coral;
  const int fx = x + t + 4, fw = W - 2 * t - 8, fbottom = y + H - t - 4;
  moFillRect(fx, fbottom - fill, fw, fill, uiRgb((int)(c[0] * k), (int)(c[1] * k), (int)(c[2] * k)));
  if (sweep >= 0 && fill > 8) {                                                    // the band, soft at its edges
    const int band = 18, mid = fbottom - (int)(sweep * (fill + band)) + band / 2;
    for (int r = mid - band / 2; r < mid + band / 2; r++) {
      if (r < fbottom - fill || r >= fbottom) continue;
      const float e = 1.0f - fabsf((float)(r - mid)) / (band / 2.0f);
      const int rr = (int)(c[0] * k + (255 - c[0] * k) * 0.55f * e), gg = (int)(c[1] * k + (255 - c[1] * k) * 0.55f * e), bb = (int)(c[2] * k + (255 - c[2] * k) * 0.55f * e);
      moFillRect(fx, r, fw, 1, uiRgb(rr, gg, bb));
    }
  }
}
// Draws the low-battery moment at time t (ms from its start). Returns false once it has finished. The words above the battery are
// drawn once, straight to the screen (moBat.worded), with the sketch's own text; rows above MO_BAT_TEXT_BOTTOM are left alone then.
static bool moBatteryDraw(uint32_t t) {
  if (!moMemory()) return false;
  if (t >= moBatteryLength()) return false;
  const uint32_t knockEnd = moKnockLength(), tiredAt = knockEnd + MO_BAT_GAP_MS;
  if (t < knockEnd) {                                                             // the knock, in the middle of the screen
    moBat.clip = MO_KNOCK;
    return moKnockDraw(moBat.knock, t);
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

// ---- plugged in, and full: Neddy's tea break and his cheer
// Plugged in: a cut to Neddy sitting with a cup of tea (he blows on it, sips, sighs happily) beside his battery, which fills with a
// bright band rising through it (charging, as a phone shows it), the percent above with "Charging". About 4.6 s.
// Full: he crouches, jumps with both arms up and cheers, "100%" and "All charged" above. About 4.5 s.
// The words are drawn once, straight to the screen, with the sketch's own text (as the low battery's are); only rows below
// MO_BAT_TEXT_BOTTOM change after that.
#define MO_CH_HOLD_MS 600                          // his last frame stays a moment before the watch carries on
#define MO_CH_POP_AT 150                           // the battery grows in (a little overshoot) from here
static struct { int bat, frame; bool full, worded; const char *title, *sub; } moCh;   // (title/sub: other words, the tour's "We did it!")
static uint32_t moChargeLength() {
  const MoClip &c = MO_CLIPS[moCh.full ? MO_CHEER : MO_TEA];
  return (uint32_t)c.count * 1000 / c.fps + MO_CH_HOLD_MS;
}
static void moChargeStart(int bat, bool full) {
  memset(&moCh, 0, sizeof(moCh));
  moCh.bat = bat < 0 ? 0 : bat > 100 ? 100 : bat; moCh.full = full; moCh.frame = -1;
}
// Where his frame's top-left goes (even, below the words): beside the battery for tea, in the middle for the cheer.
static void moChargePos(int *x, int *y) {
  const int clip = moCh.full ? MO_CHEER : MO_TEA;
  const MoClip &c = MO_CLIPS[clip];
  int sx = moCh.full ? UI_CX - c.w / 2 : UI_CX - 14, sy = UI_CY + 40 - c.h / 2;
  if (sy < MO_BAT_TEXT_BOTTOM + 2) sy = MO_BAT_TEXT_BOTTOM + 2;
  *x = sx & ~1; *y = sy & ~1;
}
// A twinkle: a small four-pointed star of light (a bright middle and thin rays), added over what's there. `k` 0..1 its life: it grows
// in, sparkles, fades.
static void moTwinkle(float cx, float cy, float size, float k) {
  if (k <= 0 || k >= 1) return;
  const float b = sinf(k * 3.14159f);                                              // in and out
  const int r = (int)(size * (0.6f + 0.4f * b));
  for (int d = -r; d <= r; d++) {
    const float a = (1.0f - fabsf((float)d) / (r + 1)) * b;
    const int ad = d < 0 ? -d : d;
    const float side = ad < r / 2 ? 0.45f : 0.0f;                                  // the rays are thicker near the middle
    const int pts[6][3] = { { (int)cx + d, (int)cy, 0 }, { (int)cx, (int)cy + d, 0 }, { (int)cx + d, (int)cy - 1, 1 }, { (int)cx + d, (int)cy + 1, 1 },
                            { (int)cx - 1, (int)cy + d, 1 }, { (int)cx + 1, (int)cy + d, 1 } };
    for (int q = 0; q < 6; q++) {
      if (pts[q][2] && side <= 0) continue;
      const int x = pts[q][0], y = pts[q][1];
      const float a2 = pts[q][2] ? a * side : a;
      if (x < 0 || x >= UI_W || y < MO_BAT_TEXT_BOTTOM || y >= UI_H) continue;
      uint16_t p = moCanvas[y * UI_W + x];
      int rr = ((p >> 11) & 31) + (int)(31 * a2), gg = ((p >> 5) & 63) + (int)(60 * a2), bb = (p & 31) + (int)(22 * a2);
      moCanvas[y * UI_W + x] = (uint16_t)(((rr > 31 ? 31 : rr) << 11) | ((gg > 63 ? 63 : gg) << 5) | (bb > 31 ? 31 : bb));
    }
  }
}
// Where and when the cheer's twinkles show: around him, from just before the top of his jump (relative to his frame's middle).
static const int16_t MO_TWINKLES[6][4] = {   // dx, dy, delay ms, size
  { -118, -40, 760, 22 }, { 112, -70, 860, 26 }, { -100, -92, 980, 14 }, { 128, 10, 1080, 15 }, { -132, 40, 1200, 13 }, { 80, -96, 1320, 16 },
};
static const int MO_CHARGE_RGB[3] = { 92, 226, 150 };
// Draws the plugged-in (or full) moment at time t (ms from its start). Returns false once it has finished.
static bool moChargeDraw(uint32_t t) {
  if (!moMemory()) return false;
  if (t >= moChargeLength()) return false;
  const int clip = moCh.full ? MO_CHEER : MO_TEA;
  const MoClip &c = MO_CLIPS[clip];
  int f = (int)(t * c.fps / 1000); if (f >= c.count) f = c.count - 1;
  if (f != moCh.frame) { if (!moDecode(clip, f)) return false; moCh.frame = f; }
  if (!moCh.worded) {                                                             // a cut from the screen before: all black, then the words
    moCh.worded = true;
    memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
    uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
    char pct[8]; snprintf(pct, sizeof(pct), "%d%%", moCh.full ? 100 : moCh.bat);
    uiTextCentered(NFONT_TITLE, 70, moCh.title ? moCh.title : pct, moCh.title ? UI_WHITE : UI_GREEN);
    uiTextCentered(NFONT_MID, 118, moCh.sub ? moCh.sub : moCh.full ? "All charged" : "Charging", UI_LABEL);
  }
  memset(moCanvas + MO_BAT_TEXT_BOTTOM * UI_W, 0, (size_t)(UI_H - MO_BAT_TEXT_BOTTOM) * UI_W * 2);
  int sx, sy;
  moChargePos(&sx, &sy);
  moPutSprite(clip, sx, sy);
  if (moCh.full) {                                                                // the cheer: twinkles round him as he jumps
    for (int i = 0; i < 6; i++) {
      const int16_t *w = MO_TWINKLES[i];
      moTwinkle(sx + c.w / 2.0f + w[0], sy + c.h / 2.0f + w[1], w[3], (t - (float)w[2]) / 700.0f);
    }
  }
  if (!moCh.full && t >= MO_CH_POP_AT) {
    const uint32_t u = t - MO_CH_POP_AT;
    const float p = u >= 450 ? 1.0f : moEaseOutBack(u / 450.0f);
    const float sweep = u < 450 ? -1.0f : ((u - 450) % 1400) / 1400.0f;           // a band rises through the fill every 1.4 s
    moBatteryShape(UI_CX - 86, UI_CY + 44, moCh.bat, p, 1.0f, MO_CHARGE_RGB, sweep);
  }
  uiOut.blit(0, MO_BAT_TEXT_BOTTOM, UI_W, UI_H - MO_BAT_TEXT_BOTTOM, moCanvas + MO_BAT_TEXT_BOTTOM * UI_W);
  return true;
}

// ---- the first-run tour's screens (the steps are uiTour in neddy_ui.h): what to do at the top, Neddy standing below, and on the round
// watch the mark at the button being taught (TALK, MENU, SKIP) pulses between the accent colour and white so the eye goes to it.
#define MO_TOUR_TEXT_W (NEDDY_ROUND ? 250 : 330)   // the words stay clear of the marks at the rim, whichever way up the watch is
static void moTourWords(int step, const char *name, const char **title, const char **line, const char **hint) {
  static char hi[32];
  snprintf(hi, sizeof(hi), name && name[0] ? "Hi %s!" : "Hi there!", name);
  *hint = "Tap to go on";
  switch (step) {
    case UI_TOUR_HELLO: *title = hi; *line = "I'm Neddy, here to take things off your plate."; *hint = NEDDY_ROUND ? "Tap to start" : "Tap to start. " BTN_MENU_CAP " skips."; break;
    case UI_TOUR_TALK: *title = "Say hi to me"; *line = "Hold the " BTN_TALK " while you talk."; *hint = "Tap to skip this"; break;
    case UI_TOUR_NONET: *title = "Not connected"; *line = "Talking needs Wi-Fi. Try it once I'm back."; break;
    case UI_TOUR_NICE: *title = "Nice one!"; *line = "Hold it whenever you need me."; break;
    case UI_TOUR_LATER: *title = "No problem"; *line = "Hold the " BTN_TALK " any time you want me."; break;
    case UI_TOUR_MENU: *title = "Now the menu"; *line = "Press the " BTN_MENU " once."; *hint = "Tap to skip this"; break;
    default: *title = "That's the menu"; *line = "The " BTN_MENU " opens it any time."; break;
  }
}
// The whole tour screen for `step`, drawn once (the pulse redraws only the mark's corner).
static bool moTourDraw(int step, const char *name) {
  if (!moMemory() || !moDecode(MO_CHEER, 0)) return false;
  const MoClip &c = MO_CLIPS[MO_CHEER];
  memset(moCanvas, 0, (size_t)UI_W * UI_H * 2);
  moPutSprite(MO_CHEER, (UI_CX - c.w / 2) & ~1, (UI_H - c.h - (NEDDY_ROUND ? 22 : 18)) & ~1);
  uiOut.blit(0, 0, UI_W, UI_H, moCanvas);
  const char *title, *line, *hint;
  moTourWords(step, name, &title, &line, &hint);
  uiTextCentered(NFONT_TITLE, NEDDY_ROUND ? 54 : 40, title, UI_WHITE);
  int st[3], ln[3];
  // Balanced lines: as narrow as it can be without adding a line, so no word is left alone on the last one.
  int n = uiWrap(NFONT_MID, line, MO_TOUR_TEXT_W, st, ln, 3);
  for (int w = MO_TOUR_TEXT_W - 10; n > 1 && w >= MO_TOUR_TEXT_W / 2; w -= 10) {
    int st2[3], ln2[3];
    if (uiWrap(NFONT_MID, line, w, st2, ln2, 3) != n || st2[n - 1] + ln2[n - 1] < (int)strlen(line)) break;
    memcpy(st, st2, sizeof st); memcpy(ln, ln2, sizeof ln);
  }
  char buf[96];
  int y = NEDDY_ROUND ? 104 : 92;
  for (int i = 0; i < n; i++) {
    const int k = ln[i] < (int)sizeof(buf) - 1 ? ln[i] : (int)sizeof(buf) - 1;
    memcpy(buf, line + st[i], k); buf[k] = 0;
    uiTextCentered(NFONT_MID, y, buf, UI_LABEL);
    y += NFONT_MID.h + 2;
  }
  uiTextCentered(NFONT_SMALL, y + 8, hint, UI_GREY);           // (the hint is secondary: grey, as elsewhere)
  return true;
}
#if NEDDY_ROUND
// The pulse: the mark being taught swaps between the accent colour and white about twice a second. Only the mark's own corner of the
// screen is sent again (it's black there: the words and Neddy are kept clear of the rim).
static void moTourPulse(uint32_t ms, uint16_t accent) {
  static uint32_t last = 0;
  static bool white = false;
  if (ms - last < 450) return;
  last = ms; white = !white;
  for (int i = 0; i < FR_MARKS; i++) {
    FrMark &m = frMarks[i];
    if (!m.on) continue;
    m.colour = white ? UI_WHITE : accent;
    frBuildMark(m, NFONT_SMALL.h, NFONT_SMALL.adv, NFONT_SMALL.off, NFONT_SMALL.bits);
    // The mark's own box (its arc and its word, on the glass), turned back into upright coordinates and made even.
    int x0 = FR_SIZE, y0 = FR_SIZE, x1 = 0, y1 = 0;
    const FrLayer *ls[2] = { &m.arc, &m.text };
    for (int q = 0; q < 2; q++) {
      const FrLayer &l = *ls[q];
      if (l.w <= 0 || l.h <= 0) continue;
      int ax, ay, bx, by;
      frToUpright(frRot, l.x, l.y, &ax, &ay); frToUpright(frRot, l.x + l.w - 1, l.y + l.h - 1, &bx, &by);
      if (ax > bx) { int t = ax; ax = bx; bx = t; }
      if (ay > by) { int t = ay; ay = by; by = t; }
      if (ax < x0) x0 = ax; if (ay < y0) y0 = ay; if (bx > x1) x1 = bx; if (by > y1) y1 = by;
    }
    if (x1 < x0) continue;
    int x = (x0 - 2) & ~1, y = (y0 - 2) & ~1, w = ((x1 + 4 - x) + 1) & ~1, h = ((y1 + 4 - y) + 1) & ~1;
    if (x < 0) x = 0; if (y < 0) y = 0; if (x + w > UI_W) w = (UI_W - x) & ~1; if (y + h > UI_H) h = (UI_H - y) & ~1;
    if (w > 100) w = 100; if (h > 100) h = 100;
    static uint16_t *box = nullptr;                // (the corner, copied out of the canvas: a window must be one block of pixels)
    if (!box) box = (uint16_t *)(moAlloc ? moAlloc : malloc)(100 * 100 * 2);
    if (!box || w <= 0 || h <= 0) continue;
    for (int r = 0; r < h; r++) memcpy(box + r * w, moCanvas + (y + r) * UI_W + x, (size_t)w * 2);
    uiOut.blit(x, y, w, h, box);
  }
}
#endif

// ---- a new notice: Neddy knocks, then rises holding the sheet it's written on
// The peek (his head and hands below the sheet) drawn as it is, top-left at (x, y): the screen's notice card calls this (uiOut.peek).
static void moPeekDraw(int x, int y) {
  if (!moDecode(MO_PEEK, 0)) return;
  const MoClip &c = MO_CLIPS[MO_PEEK];
  uiOut.blit(x & ~1, y & ~1, c.w, c.h, moSprite);
}
// The intro: the knock from step 6 (his hand comes up, three knocks), a cut, then the blank sheet rises from below with him holding it,
// with a little overshoot, to exactly where the card will draw it; then the card writes the notice on it.
#define MO_NI_FIRST 6
#define MO_NI_RISE_MS 520
static struct { int phase; MoKnock knock; int px, py, pw, peekTop; } moNi;
static uint32_t moNoticeKnockLength() { return moKnockLength(MO_NI_FIRST); }
static uint32_t moNoticeIntroLength() { return moNoticeKnockLength() + MO_BAT_GAP_MS + MO_NI_RISE_MS; }
static void moNoticeIntroStart(int paperX, int paperY, int paperW, int peekTop) {
  memset(&moNi, 0, sizeof(moNi));
  moNi.px = paperX; moNi.py = paperY; moNi.pw = paperW; moNi.peekTop = peekTop;
  moKnockStart(moNi.knock, MO_NI_FIRST);
}
static bool moNoticeIntroDraw(uint32_t t) {
  if (!moMemory()) return false;
  if (t >= moNoticeIntroLength()) return false;
  const uint32_t knockEnd = moNoticeKnockLength();
  if (t < knockEnd) return moKnockDraw(moNi.knock, t);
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
