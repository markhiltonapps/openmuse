// Alarms kept on the watch (owner, 2026-12-09). Neddy's server sends the list ("alarms": flat keys i0 h0 m0 d0 a0 l0 …, see
// apps/server/src/alarms.ts) whenever it changes and each time the watch connects; the watch saves it in its own memory and rings
// from its own clock, so an alarm works with Wi-Fi off, in deep rest and after a restart. A one-off alarm comes as a moment (UTC
// seconds); a repeating one as an hour, a minute and its days (bit 0 = Sunday … bit 6 = Saturday), worked out here with the person's
// UTC offset. Pure arithmetic and text, so firmware/tools/alarm_test.cpp can check it on a computer.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define AL_MAX 10
#define AL_SNOOZE_S 540                 // 9 minutes
struct AlItem {
  char id[13];
  uint8_t h, m, days;                   // days 0 = once, at `at`
  uint32_t at;
  char label[25];
};
struct AlList {
  int n;
  AlItem a[AL_MAX];
};

// The next time (UTC seconds) strictly after `after` that this alarm rings, for a person `offMin` minutes from UTC; 0 = never again.
static uint32_t alNextOne(const AlItem &a, uint32_t after, int offMin) {
  if (!a.days) return a.at > after ? a.at : 0;
  const int64_t off = (int64_t)offMin * 60;
  const int64_t local = (int64_t)after + off;
  const int64_t dayStart = local - ((local % 86400) + 86400) % 86400;
  const int dow = (int)(((dayStart / 86400) % 7 + 7 + 4) % 7);   // 1 January 1970 was a Thursday
  for (int k = 0; k <= 7; k++) {
    const int64_t t = dayStart + (int64_t)k * 86400 + a.h * 3600 + a.m * 60;
    if (t > local && (a.days >> ((dow + k) % 7) & 1)) return (uint32_t)(t - off);
  }
  return 0;
}
// The soonest alarm after `after`: its index (or -1) and when.
static int alNext(const AlList &l, uint32_t after, int offMin, uint32_t *when) {
  int best = -1;
  uint32_t at = 0;
  for (int i = 0; i < l.n; i++) {
    uint32_t t = alNextOne(l.a[i], after, offMin);
    if (t && (best < 0 || t < at)) { best = i; at = t; }
  }
  if (when) *when = at;
  return best;
}
// Drops one alarm (a one-off that has rung).
static void alRemove(AlList &l, int i) {
  if (i < 0 || i >= l.n) return;
  for (int k = i; k + 1 < l.n; k++) l.a[k] = l.a[k + 1];
  l.n--;
}
// Keeps a label to letters, digits, spaces and plain punctuation (no separators of the saved form; the watch's fonts are ASCII).
static void alCleanLabel(char *dst, size_t cap, const char *src) {
  size_t o = 0;
  for (const char *p = src ? src : ""; *p && o + 1 < cap; p++) {
    char c = *p;
    if (c < 32 || c > 126 || c == ';' || c == '|') c = ' ';
    dst[o++] = c;
  }
  dst[o] = 0;
}
// The saved form (in the watch's preferences): "id|h|m|days|at|label;" for each.
static int alSave(const AlList &l, char *out, size_t cap) {
  size_t o = 0;
  out[0] = 0;
  for (int i = 0; i < l.n; i++) {
    int w = snprintf(out + o, cap - o, "%s|%u|%u|%u|%lu|%s;", l.a[i].id, l.a[i].h, l.a[i].m, l.a[i].days, (unsigned long)l.a[i].at, l.a[i].label);
    if (w < 0 || (size_t)w >= cap - o) { out[o] = 0; break; }
    o += (size_t)w;
  }
  return (int)o;
}
static void alLoad(AlList &l, const char *s) {
  l.n = 0;
  if (!s) return;
  while (*s && l.n < AL_MAX) {
    const char *end = strchr(s, ';');
    if (!end) break;
    char part[80];
    size_t len = (size_t)(end - s) < sizeof(part) - 1 ? (size_t)(end - s) : sizeof(part) - 1;
    memcpy(part, s, len);
    part[len] = 0;
    s = end + 1;
    char *f[6] = { nullptr };
    int nf = 0;
    char *p = part;
    f[nf++] = p;
    while (*p && nf < 6) { if (*p == '|') { *p = 0; f[nf++] = p + 1; } p++; }
    if (nf < 5) continue;
    AlItem a = {};
    snprintf(a.id, sizeof(a.id), "%s", f[0]);
    int h = atoi(f[1]), m = atoi(f[2]), d = atoi(f[3]);
    if (h < 0 || h > 23 || m < 0 || m > 59 || d < 0 || d > 127) continue;
    a.h = (uint8_t)h; a.m = (uint8_t)m; a.days = (uint8_t)d;
    a.at = (uint32_t)strtoul(f[4], nullptr, 10);
    if (nf > 5) alCleanLabel(a.label, sizeof(a.label), f[5]);
    if (!a.days && !a.at) continue;
    l.a[l.n++] = a;
  }
}
