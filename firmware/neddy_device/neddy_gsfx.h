// neddy_gsfx.h: the sounds a gadget can play on the watch (w.play in neddy_gadget.h), made on the watch from arithmetic like the
// whoosh and the tink in neddy_sfx.h: no recordings in flash. The names match the phone's kit (apps/server/src/gadgets/kit.ts), so a
// gadget asks for "fart" or "tada" the same way on both. Mono 16-bit at the speaker's rate.
//
// The watch's speaker is small: nothing much below ~300 Hz comes out of it (and the sketch's bass cut takes the rest). So the low
// sounds here (the whoopee cushion, thunder, the buzzer) are built from rich, buzzy waves whose upper harmonics carry them, not from
// low sine waves that would play as silence.
//
// Pure arithmetic, so firmware/tools/gadget_test.cpp can check every sound on a computer (length, loudness, no clipping, no silence).
#pragma once
#include <stdint.h>
#include <math.h>
#include <string.h>

#define GS_MAX_SECONDS 3.0f        // the longest sound (a thunder roll); the caller's buffer holds this much
#define GS_PEAK 9000.0f            // the loudest sample at loud = 1 (the reply beep's level; the speaker volume applies on top)

struct GsNoise { uint32_t s; float next() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return (int32_t)s / 2147483648.0f; } };

struct GsParams {
  float pitch = 1.0f;              // 0.5 .. 2: lower or higher
  float length = 1.0f;             // 0.5 .. 2: shorter or longer
  float loud = 0.8f;               // 0 .. 1
  float wet = 0.5f;                // the whoopee cushion: 0 dry .. 1 very wet
  int kind = 0;                    // the whoopee cushion: 0 blast, 1 rip, 2 squeak, 3 a random one of them
  uint32_t seed = 1;               // a different seed: a slightly different sound (no two farts alike)
};

static inline float gsClamp(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
static inline float gsSoftClip(float x) { return x > 1.5f ? 1.0f : x < -1.5f ? -1.0f : x - x * x * x / 6.75f; }   // smooth, never harsh

// A note with an attack and an exponential fall, added into out (so notes can overlap: chords, arpeggios).
enum { GS_SINE, GS_SQUARE, GS_SAW, GS_TRI };
static void gsNote(float *out, int n, float rate, float start, float hz, float dur, float amp, int wave, float decay) {
  int a = (int)(start * rate), b = (int)((start + dur) * rate);
  if (b > n) b = n;
  float ph = 0;
  for (int i = a; i < b; i++) {
    float t = (i - a) / rate;
    float env = t < 0.004f ? t / 0.004f : expf(-(t - 0.004f) / decay);
    float tail = (b - i) / rate; if (tail < 0.01f) env *= tail / 0.01f;   // a tiny fade at the end: no click
    ph += hz / rate; ph -= floorf(ph);
    float v = wave == GS_SINE ? sinf(6.2831853f * ph)
            : wave == GS_SQUARE ? (ph < 0.5f ? 0.7f : -0.7f)
            : wave == GS_SAW ? (2.0f * ph - 1.0f) * 0.8f
            : (ph < 0.5f ? 4.0f * ph - 1.0f : 3.0f - 4.0f * ph);
    out[i] += v * env * amp;
  }
}

// The whoopee cushion: a buzzy, pulsing low wave (its harmonics carry it on a small speaker), with a flutter that speeds and slows,
// wet noise bursts, and a little wobble in the pitch. A blast is short and loud, a rip long and fluttery, a squeak high and thin.
static int gsFart(float *out, int maxN, float rate, const GsParams &p) {
  GsNoise nz = { p.seed * 2654435761u + 7 };
  int kind = p.kind;
  if (kind == 3) kind = (int)((nz.next() * 0.5f + 0.5f) * 2.99f);
  float secs = (kind == 0 ? 0.55f : kind == 1 ? 1.25f : 0.45f) * gsClamp(p.length, 0.4f, 2.2f);
  int n = (int)(secs * rate); if (n > maxN) n = maxN;
  float base = (kind == 2 ? 240.0f : kind == 1 ? 92.0f : 110.0f) * gsClamp(p.pitch, 0.5f, 2.0f) * (0.92f + 0.16f * (nz.next() * 0.5f + 0.5f));
  float wet = gsClamp(p.wet, 0, 1);
  float ph = 0, flutPh = 0, lp = 0, wob = 0;
  for (int i = 0; i < n; i++) {
    float t = (float)i / n;
    // Starts with a push, holds, and sags at the end (pitch and loudness fall together, as the air runs out).
    float env = t < 0.05f ? t / 0.05f : t > 0.75f ? (1.0f - t) / 0.25f : 1.0f;
    env = env * env * (3.0f - 2.0f * env);
    wob += (nz.next() * 0.02f - wob * 0.002f);
    float hz = base * (1.0f - 0.28f * t) * (1.0f + wob * 0.15f);
    // The flutter: the lips opening and closing, faster for a rip, uneven.
    float flutHz = (kind == 1 ? 26.0f : kind == 2 ? 34.0f : 15.0f) * (1.0f + 0.35f * sinf(t * 9.0f + p.seed));
    flutPh += flutHz / rate; flutPh -= floorf(flutPh);
    float flutter = 0.55f + 0.45f * sinf(6.2831853f * flutPh);
    ph += hz / rate; ph -= floorf(ph);
    // A narrow pulse: rich in harmonics up to a few kHz.
    float pulse = ph < 0.18f ? 1.0f : -0.22f;
    float a = 1.0f - expf(-6.2831853f * (900.0f + 1400.0f * wet) / rate);
    float wetNoise = nz.next() * wet * (0.35f + 0.65f * flutter);
    lp += a * ((pulse + wetNoise) - lp);
    out[i] = gsSoftClip(lp * env * flutter * 1.6f);
  }
  return n;
}

// Thunder: a crack, then low rumbling noise that rolls (rising and falling) and fades.
static int gsThunder(float *out, int maxN, float rate, const GsParams &p) {
  GsNoise nz = { p.seed * 747796405u + 1 };
  int n = (int)(2.4f * gsClamp(p.length, 0.5f, 1.25f) * rate); if (n > maxN) n = maxN;
  float lp1 = 0, lp2 = 0;
  for (int i = 0; i < n; i++) {
    float t = (float)i / rate;
    float crack = t < 0.12f ? (1.0f - t / 0.12f) : 0.0f;
    float roll = (0.55f + 0.45f * sinf(t * 7.3f) * sinf(t * 2.1f + 1.0f)) * expf(-t / 0.9f);
    float x = nz.next();
    float fc = 300.0f + 2200.0f * crack;
    float a = 1.0f - expf(-6.2831853f * fc / rate);
    lp1 += a * (x - lp1); lp2 += a * (lp1 - lp2);
    out[i] = gsSoftClip((lp2 * 3.2f * roll + x * crack * 0.6f) * 1.2f);
  }
  return n;
}

// A drum roll that builds, then a crash.
static int gsDrumroll(float *out, int maxN, float rate, const GsParams &p) {
  GsNoise nz = { p.seed * 1103515245u + 12345 };
  float roll = 1.3f * gsClamp(p.length, 0.5f, 1.6f);
  int n = (int)((roll + 0.9f) * rate); if (n > maxN) n = maxN;
  memset(out, 0, sizeof(float) * n);
  float t = 0;
  int hit = 0;
  while (t < roll) {                                   // hits closer together as it builds
    float gap = 0.075f - 0.035f * (t / roll);
    float level = 0.35f + 0.5f * (t / roll);
    int a = (int)(t * rate);
    for (int i = 0; i < (int)(0.05f * rate) && a + i < n; i++) {
      float s = i / rate;
      out[a + i] += (nz.next() * 0.8f + sinf(6.2831853f * 190.0f * s) * 0.5f) * expf(-s / 0.012f) * level * ((hit & 1) ? 0.85f : 1.0f);
    }
    t += gap; hit++;
  }
  int c = (int)(roll * rate);
  float hp = 0, prev = 0;
  for (int i = c; i < n; i++) {                         // the crash: bright noise, a long fall
    float s = (i - c) / rate;
    float x = nz.next();
    hp = 0.9f * (hp + x - prev); prev = x;
    out[i] += hp * expf(-s / 0.35f) * 0.9f + sinf(6.2831853f * 140.0f * s) * expf(-s / 0.08f) * 0.7f;
  }
  for (int i = 0; i < n; i++) out[i] = gsSoftClip(out[i]);
  return n;
}

// A boing: a spring's note that leaps up and wobbles back down.
static int gsBoing(float *out, int maxN, float rate, const GsParams &p) {
  int n = (int)(0.65f * gsClamp(p.length, 0.5f, 2.0f) * rate); if (n > maxN) n = maxN;
  float ph = 0, base = 330.0f * gsClamp(p.pitch, 0.5f, 2.0f);
  for (int i = 0; i < n; i++) {
    float t = (float)i / rate;
    float hz = base * (1.0f + 0.9f * expf(-t / 0.05f)) * (1.0f + 0.12f * sinf(6.2831853f * 11.0f * t) * expf(-t / 0.25f));
    ph += hz / rate; ph -= floorf(ph);
    float v = sinf(6.2831853f * ph) + 0.35f * sinf(2 * 6.2831853f * ph);
    out[i] = v * expf(-t / 0.22f) * (t < 0.005f ? t / 0.005f : 1.0f) * 0.75f;
  }
  return n;
}

// A pop: a puff of noise and a quick falling note.
static int gsPop(float *out, int maxN, float rate, const GsParams &p) {
  GsNoise nz = { p.seed + 99 };
  int n = (int)(0.09f * rate); if (n > maxN) n = maxN;
  float ph = 0;
  for (int i = 0; i < n; i++) {
    float t = (float)i / rate;
    float hz = 1400.0f * gsClamp(p.pitch, 0.5f, 2.0f) * expf(-t / 0.02f) + 250.0f;
    ph += hz / rate; ph -= floorf(ph);
    out[i] = (sinf(6.2831853f * ph) * 0.8f + nz.next() * 0.5f * expf(-t / 0.004f)) * expf(-t / 0.025f);
  }
  return n;
}

// Filtered noise rising and falling: the rocket whoosh's little brother.
static int gsWhoosh(float *out, int maxN, float rate, const GsParams &p) {
  GsNoise nz = { p.seed + 5 };
  int n = (int)(0.6f * gsClamp(p.length, 0.5f, 2.0f) * rate); if (n > maxN) n = maxN;
  float lp1 = 0, lp2 = 0, hp = 0, prev = 0;
  for (int i = 0; i < n; i++) {
    float t = (float)i / n;
    float env = sinf(t * 3.1415927f); env *= env;
    float fc = (500.0f + 2500.0f * env) * gsClamp(p.pitch, 0.5f, 2.0f);
    float a = 1.0f - expf(-6.2831853f * fc / rate);
    float x = nz.next();
    lp1 += a * (x - lp1); lp2 += a * (lp1 - lp2);
    hp = 0.99f * (hp + lp2 - prev); prev = lp2;
    out[i] = hp * env * 2.6f;
  }
  return n;
}

// A noise click (a tap on a key) or a ticking clock's tick.
static int gsClick(float *out, int maxN, float rate, const GsParams &p, bool tick) {
  GsNoise nz = { p.seed + 3 };
  int n = (int)((tick ? 0.03f : 0.012f) * rate); if (n > maxN) n = maxN;
  float ph = 0;
  for (int i = 0; i < n; i++) {
    float t = (float)i / rate;
    if (tick) { ph += 2000.0f * gsClamp(p.pitch, 0.5f, 2.0f) / rate; ph -= floorf(ph); out[i] = sinf(6.2831853f * ph) * expf(-t / 0.006f) * 0.8f; }
    else out[i] = nz.next() * expf(-t / 0.0025f);
  }
  return n;
}

// The kind a gadget names: "fart" can say which with {kind = "blast" | "rip" | "squeak" | "mix"}.
static int gsKindByName(const char *k) {
  if (!k) return 3;
  if (!strcmp(k, "blast")) return 0;
  if (!strcmp(k, "rip")) return 1;
  if (!strcmp(k, "squeak")) return 2;
  return 3;
}

// Every name a gadget can play (the phone's kit has the same names).
static const char *const GS_NAMES[] = { "fart", "ding", "correct", "wrong", "buzz", "tada", "boing", "pop", "click", "tick", "beep",
                                        "whoosh", "drumroll", "magic", "coin", "alarm", "thunder" };
#define GS_NAME_N ((int)(sizeof(GS_NAMES) / sizeof(GS_NAMES[0])))
static bool gsKnown(const char *name) { for (int i = 0; i < GS_NAME_N; i++) if (!strcmp(GS_NAMES[i], name)) return true; return false; }

// Makes the named sound into out (up to maxN samples, int16 at `rate`) using `work` (maxN floats) as scratch. Returns its length in
// samples; 0 for a name it doesn't know.
static int gsMake(const char *name, const GsParams &p, float rate, int16_t *out, float *work, int maxN) {
  int n = 0;
  const float pitch = gsClamp(p.pitch, 0.5f, 2.0f), len = gsClamp(p.length, 0.5f, 2.0f);
  auto clearN = [&](float secs) { n = (int)(secs * rate); if (n > maxN) n = maxN; memset(work, 0, sizeof(float) * n); };
  if (!strcmp(name, "fart")) n = gsFart(work, maxN, rate, p);
  else if (!strcmp(name, "thunder")) n = gsThunder(work, maxN, rate, p);
  else if (!strcmp(name, "drumroll")) n = gsDrumroll(work, maxN, rate, p);
  else if (!strcmp(name, "boing")) n = gsBoing(work, maxN, rate, p);
  else if (!strcmp(name, "pop")) n = gsPop(work, maxN, rate, p);
  else if (!strcmp(name, "whoosh")) n = gsWhoosh(work, maxN, rate, p);
  else if (!strcmp(name, "click")) n = gsClick(work, maxN, rate, p, false);
  else if (!strcmp(name, "tick")) n = gsClick(work, maxN, rate, p, true);
  else if (!strcmp(name, "ding")) {                    // a bell: a clear note with a bright partial, ringing out
    clearN(1.1f * len);
    gsNote(work, n, rate, 0, 1318.5f * pitch, n / rate, 0.7f, GS_SINE, 0.35f);
    gsNote(work, n, rate, 0, 2637.0f * pitch, n / rate, 0.25f, GS_SINE, 0.15f);
  } else if (!strcmp(name, "correct")) {               // two notes going up
    clearN(0.42f * len);
    gsNote(work, n, rate, 0, 1046.5f * pitch, 0.14f * len, 0.6f, GS_TRI, 0.12f);
    gsNote(work, n, rate, 0.12f * len, 1568.0f * pitch, 0.3f * len, 0.6f, GS_TRI, 0.16f);
  } else if (!strcmp(name, "wrong")) {                 // two low buzzy notes going down
    clearN(0.6f * len);
    gsNote(work, n, rate, 0, 330.0f * pitch, 0.22f * len, 0.5f, GS_SQUARE, 0.3f);
    gsNote(work, n, rate, 0.22f * len, 247.0f * pitch, 0.38f * len, 0.5f, GS_SQUARE, 0.3f);
  } else if (!strcmp(name, "buzz")) {                  // a game-show buzzer
    clearN(0.6f * len);
    gsNote(work, n, rate, 0, 196.0f * pitch, n / rate, 0.45f, GS_SAW, 2.0f);
    gsNote(work, n, rate, 0, 207.6f * pitch, n / rate, 0.45f, GS_SAW, 2.0f);
  } else if (!strcmp(name, "tada")) {                  // a quick run up and a held chord
    clearN(1.2f * len);
    const float run[3] = { 523.3f, 659.3f, 784.0f };
    for (int k = 0; k < 3; k++) gsNote(work, n, rate, k * 0.07f * len, run[k] * pitch, 0.12f * len, 0.35f, GS_TRI, 0.1f);
    const float chord[3] = { 1046.5f, 1318.5f, 1568.0f };
    for (int k = 0; k < 3; k++) gsNote(work, n, rate, 0.24f * len, chord[k] * pitch, n / rate - 0.24f * len, 0.28f, GS_TRI, 0.45f);
  } else if (!strcmp(name, "beep")) {
    clearN(0.16f * len);
    gsNote(work, n, rate, 0, 880.0f * pitch, n / rate, 0.45f, GS_SQUARE, 1.0f);
  } else if (!strcmp(name, "magic")) {                 // a sparkly run upward
    clearN(1.0f * len);
    const float notes[7] = { 1046.5f, 1318.5f, 1568.0f, 2093.0f, 2637.0f, 3136.0f, 4186.0f };
    for (int k = 0; k < 7; k++) {
      gsNote(work, n, rate, k * 0.06f * len, notes[k] * pitch, 0.5f, 0.22f, GS_SINE, 0.18f);
      gsNote(work, n, rate, k * 0.06f * len + 0.01f, notes[k] * 2.0f * pitch, 0.3f, 0.08f, GS_SINE, 0.08f);
    }
  } else if (!strcmp(name, "coin")) {                  // a short note and a higher one held
    clearN(0.5f * len);
    gsNote(work, n, rate, 0, 987.8f * pitch, 0.08f, 0.4f, GS_SQUARE, 1.0f);
    gsNote(work, n, rate, 0.08f, 1318.5f * pitch, n / rate - 0.08f, 0.4f, GS_SQUARE, 0.18f);
  } else if (!strcmp(name, "alarm")) {                 // two notes back and forth
    clearN(1.2f * len);
    for (int k = 0; k * 0.15f < n / rate; k++) gsNote(work, n, rate, k * 0.15f, (k & 1 ? 660.0f : 880.0f) * pitch, 0.14f, 0.45f, GS_SQUARE, 2.0f);
  }
  if (n <= 0) return 0;
  const float peak = GS_PEAK * gsClamp(p.loud, 0.0f, 1.0f);
  float most = 0;
  for (int i = 0; i < n; i++) { float a = fabsf(work[i]); if (a > most) most = a; }
  const float scale = most > 0.0001f ? peak / (most > 1.0f ? most : 1.0f) : 0.0f;   // never louder than the peak
  for (int i = 0; i < n; i++) out[i] = (int16_t)gsClamp(work[i] * scale, -32767.0f, 32767.0f);
  for (int i = 0; i < 48 && i < n; i++) out[n - 1 - i] = (int16_t)(out[n - 1 - i] * (i / 48.0f));   // a tiny fade out: no click
  return n;
}

// A plain tone (w.tone): hz for ms, in one of the four waves (or noise).
static int gsTone(float hz, int ms, const char *wave, float loud, float rate, int16_t *out, float *work, int maxN) {
  int n = (int)(gsClamp((float)ms, 10.0f, 3000.0f) / 1000.0f * rate); if (n > maxN) n = maxN;
  memset(work, 0, sizeof(float) * n);
  hz = gsClamp(hz, 40.0f, 8000.0f);
  if (wave && !strcmp(wave, "noise")) { GsNoise nz = { 77 }; for (int i = 0; i < n; i++) work[i] = nz.next() * 0.6f; }
  else {
    int w = !wave ? GS_SINE : !strcmp(wave, "square") ? GS_SQUARE : !strcmp(wave, "saw") ? GS_SAW : !strcmp(wave, "triangle") ? GS_TRI : GS_SINE;
    gsNote(work, n, rate, 0, hz, n / rate, 1.0f, w, 1000.0f);
  }
  const float peak = GS_PEAK * gsClamp(loud, 0.0f, 1.0f);
  for (int i = 0; i < n; i++) {
    float e = i < 80 ? i / 80.0f : (n - i) < 80 ? (n - i) / 80.0f : 1.0f;
    out[i] = (int16_t)gsClamp(work[i] * e * peak, -32767.0f, 32767.0f);
  }
  return n;
}
