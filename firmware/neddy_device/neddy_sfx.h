// Small sound effects made on the watch (no recordings in flash): the soft rocket whoosh of the entrance and the goodbye, the glassy
// "tink" of Neddy knocking on the screen from inside, and the soft notes of the charging moments. Mono 16-bit at the speaker's rate; the sketch sends them to the speaker like the chime
// and plays nothing when the watch is muted. Pure arithmetic, so firmware/tools/sfx_test.cpp can check them on a computer.
#pragma once
#include <stdint.h>
#include <math.h>

// A fixed, repeatable noise (the same whoosh every time): xorshift32.
struct SfxNoise { uint32_t s = 0x9E3779B9u; float next() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return (int32_t)s / 2147483648.0f; } };

// The rocket whoosh: soft filtered noise that swells as Neddy rises and fades as he lands, its pitch rising a little with the swell.
// `n` samples at `rate` (about 1.3 s is right), `peak` the loudest sample (a quiet ~2500 of 32767: "very subtle").
static void sfxWhoosh(int16_t *out, int n, float rate, float peak) {
  SfxNoise noise;
  float lp1 = 0, lp2 = 0, hp = 0, prev = 0;
  for (int i = 0; i < n; i++) {
    const float t = (float)i / n;                                   // 0..1 through the sound
    // Swell up over the first 45%, hold a moment, fade out slowly: a breath, not a bang.
    float env = t < 0.45f ? sinf(t / 0.45f * 1.5707963f) : t < 0.6f ? 1.0f : 0.5f + 0.5f * cosf((t - 0.6f) / 0.4f * 3.1415927f);
    env *= env;
    // The cut-off rises with the swell (the jet gets closer), then falls as it lands: ~400 Hz to ~1800 Hz.
    const float fc = 400.0f + 1400.0f * env;
    const float a = 1.0f - expf(-6.2831853f * fc / rate);
    const float x = noise.next();
    lp1 += a * (x - lp1);
    lp2 += a * (lp1 - lp2);                                         // two poles: a soft hiss, no fizz
    hp = 0.995f * (hp + lp2 - prev); prev = lp2;                    // no rumble (the small speaker can't play it anyway)
    out[i] = (int16_t)(hp * env * peak * 1.4f);
  }
}

// A fingertip on glass: a sharp click and three bright partials of a pane ringing briefly (glass rings high and short, unlike wood's
// low thud). `n` samples (about 90 ms), `peak` the loudest sample.
static void sfxTink(int16_t *out, int n, float rate, float peak) {
  SfxNoise noise;
  static const float hz[3] = { 2350.0f, 3870.0f, 5410.0f };
  static const float amp[3] = { 1.0f, 0.55f, 0.3f };
  static const float decay[3] = { 0.030f, 0.020f, 0.012f };        // seconds to fall to about a third
  for (int i = 0; i < n; i++) {
    const float s = i / rate;
    float v = 0;
    for (int k = 0; k < 3; k++) v += amp[k] * sinf(6.2831853f * hz[k] * s) * expf(-s / decay[k]);
    const float click = s < 0.003f ? noise.next() * (1.0f - s / 0.003f) : 0.0f;   // the first 3 ms: the touch itself
    const float attack = s < 0.0008f ? s / 0.0008f : 1.0f;
    const float tail = (n - i) / (rate * 0.015f);                   // the last 15 ms fade to nothing (no click where it stops)
    out[i] = (int16_t)((v * 0.55f * attack + click * 0.6f) * peak * (tail < 1.0f ? tail : 1.0f));
  }
}

// Soft rising notes, a little like a wooden marimba (a warm fundamental, a quieter octave, a quick decay): two for "plugged in, thank
// you", three for "all charged". `n` samples (about 0.7 s), `peak` the loudest sample; each note starts `gap` seconds after the last.
static void sfxNotes(int16_t *out, int n, float rate, float peak, const float *hz, int count, float gap) {
  for (int i = 0; i < n; i++) {
    const float s = i / rate;
    float v = 0;
    for (int k = 0; k < count; k++) {
      const float u = s - k * gap;
      if (u < 0) continue;
      const float attack = u < 0.004f ? u / 0.004f : 1.0f;
      v += attack * expf(-u / 0.16f) * (sinf(6.2831853f * hz[k] * u) + 0.25f * sinf(6.2831853f * 2 * hz[k] * u));
    }
    const float tail = (n - i) / (rate * 0.02f);
    out[i] = (int16_t)(v * 0.5f * peak * (tail < 1.0f ? tail : 1.0f));
  }
}
