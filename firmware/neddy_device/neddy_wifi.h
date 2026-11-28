// neddy_wifi.h: the Wi-Fi networks the watch remembers (home, a phone's hotspot, the office), and which one to try.
//
// Up to WIFI_MAX networks are kept, each with a "last used" count. Adding one that is already there only changes its password; adding one
// to a full list replaces the one used longest ago. When the watch looks for Wi-Fi it scans, then tries the saved networks it can see,
// strongest first, and after those the saved ones it couldn't see (a hidden network doesn't show up in a scan), most recently used first.
// No radio and no storage in here, so tools/wifi_test.cpp can run it on a computer; the sketch saves the list in its own memory.
#pragma once
#include <stdint.h>
#include <string.h>

#define WIFI_MAX 5

struct WifiSaved { char ssid[33]; char pass[64]; uint32_t used; };
struct WifiList { int n; uint32_t clock; WifiSaved net[WIFI_MAX]; };

static void wlClear(WifiList &l) { memset(&l, 0, sizeof(l)); }
static int wlFind(const WifiList &l, const char *ssid) {
  for (int i = 0; i < l.n; i++) if (strcmp(l.net[i].ssid, ssid) == 0) return i;
  return -1;
}
// Marks one as just used (it joined): it is the last to be replaced.
static void wlUse(WifiList &l, int i) { if (i >= 0 && i < l.n) l.net[i].used = ++l.clock; }
// Adds a network, or changes the password of one already saved. Returns where it is, or -1 when the name or password can't be a Wi-Fi's.
static int wlAdd(WifiList &l, const char *ssid, const char *pass) {
  size_t sl = strlen(ssid), pl = strlen(pass);
  if (sl == 0 || sl > 32 || pl > 63) return -1;
  int i = wlFind(l, ssid);
  if (i < 0) {
    if (l.n < WIFI_MAX) i = l.n++;
    else { i = 0; for (int k = 1; k < l.n; k++) if (l.net[k].used < l.net[i].used) i = k; }   // full: the one used longest ago goes
    memcpy(l.net[i].ssid, ssid, sl + 1);
  }
  memcpy(l.net[i].pass, pass, pl + 1);
  wlUse(l, i);
  return i;
}
static void wlRemove(WifiList &l, int i) {
  if (i < 0 || i >= l.n) return;
  for (int k = i; k < l.n - 1; k++) l.net[k] = l.net[k + 1];
  l.n--;
  memset(&l.net[l.n], 0, sizeof(WifiSaved));
}

// The order to try them in. `seen` and `rssi` are what a scan found (any order, names may repeat); `out` gets the indexes into the list.
// Returns how many there are to try: the saved ones in range, strongest first, then the rest, most recently used first.
static int wlOrder(const WifiList &l, const char *const *seen, const int *rssi, int nSeen, int *out) {
  int best[WIFI_MAX];
  int n = 0;
  for (int i = 0; i < l.n; i++) {
    best[i] = -1000;
    for (int s = 0; s < nSeen; s++) if (strcmp(seen[s], l.net[i].ssid) == 0 && rssi[s] > best[i]) best[i] = rssi[s];
  }
  bool taken[WIFI_MAX] = { false };
  for (;;) {                                         // in range: strongest first
    int pick = -1;
    for (int i = 0; i < l.n; i++) if (!taken[i] && best[i] > -1000 && (pick < 0 || best[i] > best[pick])) pick = i;
    if (pick < 0) break;
    taken[pick] = true; out[n++] = pick;
  }
  for (;;) {                                         // not seen: maybe hidden, or just out of range; most recently used first
    int pick = -1;
    for (int i = 0; i < l.n; i++) if (!taken[i] && (pick < 0 || l.net[i].used > l.net[pick].used)) pick = i;
    if (pick < 0) break;
    taken[pick] = true; out[n++] = pick;
  }
  return n;
}
// How many of the saved networks the scan saw (0: none in range, so there is no point trying until the next look).
static int wlInRange(const WifiList &l, const char *const *seen, int nSeen) {
  int c = 0;
  for (int i = 0; i < l.n; i++) for (int s = 0; s < nSeen; s++) if (strcmp(seen[s], l.net[i].ssid) == 0) { c++; break; }
  return c;
}

// How long to wait before looking again after a look that found nothing it could join: 20 s, then 40, 80, 160, then every 5 minutes.
// `tries` is how many looks in a row have failed (1 after the first).
static uint32_t wlBackoffMs(int tries) {
  uint32_t ms = 20000;
  for (int i = 1; i < tries && ms < 300000; i++) ms *= 2;
  return ms > 300000 ? 300000 : ms;
}
