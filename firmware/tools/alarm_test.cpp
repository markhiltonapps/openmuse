// The watch's alarm schedule (neddy_alarm.h) on a computer. Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/alarm_test.cpp -o /tmp/alarm_test && /tmp/alarm_test
#include <cstdio>
#include <cstring>
#include "neddy_alarm.h"

static int failures = 0, checks = 0;
#define CHECK(cond, what) do { checks++; if (!(cond)) { failures++; printf("FAIL: %s\n", what); } } while (0)

int main() {
  const int chicago = -360;                                   // CST, UTC-6
  const uint32_t tue9pm = 1765335600u;                        // 2025-12-10T03:00:00Z = Tuesday 9 December 2025, 9:00 PM in Chicago
  AlItem once = {}; snprintf(once.id, sizeof(once.id), "a1"); once.h = 6; once.m = 30; once.at = tue9pm + 9 * 3600 + 1800;
  CHECK(alNextOne(once, tue9pm, chicago) == once.at, "a one-off rings at its moment");
  CHECK(alNextOne(once, once.at, chicago) == 0, "and never again after it");
  AlItem week = {}; snprintf(week.id, sizeof(week.id), "w"); week.h = 7; week.m = 0; week.days = 0x3E;   // Monday-Friday
  // Tuesday 9 PM: the next weekday 7 AM is Wednesday 7 AM Chicago = 13:00 UTC on the 10th.
  CHECK(alNextOne(week, tue9pm, chicago) == 1765371600u, "weekdays: Wednesday 7 AM local is 13:00 UTC");
  // From Friday 8 AM local (14:00 UTC on the 12th) the next is Monday the 15th at 7 AM local (13:00 UTC).
  CHECK(alNextOne(week, 1765548000u, chicago) == 1765803600u, "after Friday's, the next is Monday's");
  AlItem sun = {}; snprintf(sun.id, sizeof(sun.id), "s"); sun.h = 23; sun.m = 59; sun.days = 1;          // Sundays 11:59 PM
  uint32_t t = alNextOne(sun, tue9pm, chicago);
  CHECK(t == 1765778340u, "Sunday 11:59 PM local is Monday 05:59 UTC");
  AlItem east = week;                                          // the same alarm for someone in Singapore (UTC+8)
  // 03:00 UTC Wed 10th = 11:00 AM Wed in Singapore: the next weekday 7 AM there is Thursday 7 AM = Wed 23:00 UTC.
  CHECK(alNextOne(east, tue9pm, 480) == 1765407600u, "a zone ahead of UTC: Thursday 7 AM in Singapore is Wednesday 23:00 UTC");
  AlList l = {}; l.a[l.n++] = week; l.a[l.n++] = once; l.a[l.n++] = sun;
  uint32_t when = 0;
  CHECK(alNext(l, tue9pm, chicago, &when) == 1 && when == once.at, "the soonest of several: the 6:30 one-off");
  CHECK(alNext(l, once.at, chicago, &when) == 0 && when == 1765371600u, "then Wednesday's weekday one");
  alRemove(l, 1);
  CHECK(l.n == 2 && l.a[1].days == 1, "a rung one-off is removed and the rest move up");
  AlList empty = {};
  CHECK(alNext(empty, tue9pm, chicago, &when) == -1 && when == 0, "no alarms: nothing");
  // The saved form survives a restart, labels and all; separators in a label can't break it.
  snprintf(l.a[0].label, sizeof(l.a[0].label), "Gym; bag|shoes");
  char clean[25]; alCleanLabel(clean, sizeof(clean), l.a[0].label);
  snprintf(l.a[0].label, sizeof(l.a[0].label), "%s", clean);
  char saved[1200]; alSave(l, saved, sizeof(saved));
  AlList back = {}; alLoad(back, saved);
  CHECK(back.n == 2 && back.a[0].h == 7 && back.a[0].days == 0x3E && back.a[1].h == 23, "saved and loaded");
  CHECK(strcmp(back.a[0].label, "Gym  bag shoes") == 0, "a label keeps its words, not the separators");
  AlList bad = {}; alLoad(bad, "x|99|0|1|0|nope;y|7|0|0|0|never;z|7|5|0|1765371600|ok;");
  CHECK(bad.n == 1 && strcmp(bad.a[0].id, "z") == 0, "nonsense entries (hour 99, a one-off with no moment) are dropped");
  AlList full = {}; for (int i = 0; i < AL_MAX; i++) { full.a[full.n] = week; full.n++; }
  char big[2000]; alSave(full, big, sizeof(big)); AlList fb = {}; alLoad(fb, big);
  CHECK(fb.n == AL_MAX, "ten alarms fit");
  printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
