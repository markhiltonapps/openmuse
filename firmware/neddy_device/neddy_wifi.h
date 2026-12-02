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

// ---- Networks added from the Neddy app (the server passes them on over the watch's connection).
// Names and passwords travel as hex (their UTF-8 bytes) so nothing about them is lost on the way: an iPhone's "Mark’s iPhone" has a curly
// apostrophe, and the watch's JSON reader turns curly quotes into plain ones for the screen. Returns the length, or -1 for anything that isn't
// whole hex pairs or doesn't fit in `cap` - 1 bytes. A 0 byte inside is refused too (it would end the name early).
static int wlHexDecode(const char *hex, char *out, int cap) {
  int n = (int)strlen(hex);
  if (n % 2 || n / 2 > cap - 1) return -1;
  for (int i = 0; i < n / 2; i++) {
    int v = 0;
    for (int k = 0; k < 2; k++) {
      char c = hex[2 * i + k];
      int d = (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : -1;
      if (d < 0) return -1;
      v = v * 16 + d;
    }
    if (v == 0) return -1;
    out[i] = (char)v;
  }
  out[n / 2] = 0;
  return n / 2;
}
static void wlHexEncode(const char *s, char *out) {   // `out` needs 2 * strlen(s) + 1
  static const char *digits = "0123456789abcdef";
  int i = 0;
  for (; s[i]; i++) { out[2 * i] = digits[((unsigned char)s[i]) >> 4]; out[2 * i + 1] = digits[((unsigned char)s[i]) & 15]; }
  out[2 * i] = 0;
}
// Can this be a Wi-Fi's password? None (an open network) or 8 to 63 characters (WPA2's rule; a shorter one would never join).
static bool wlPassOk(int len) { return len == 0 || (len >= 8 && len <= 63); }
// The watch's report to the server: {"type":"wifi.saved","id":"..","ok":1,"nets":"<hex>,<hex>","now":"<hex>"}. Names only, never passwords.
// `id` is the request it answers ("" when the watch reports by itself on connecting); `now` is the network it is on. `out` needs 512 bytes.
static void wlReport(const WifiList &l, const char *id, bool ok, const char *now, char *out, int cap) {
  char hex[65];
  int at = snprintf(out, cap, "{\"type\":\"wifi.saved\",\"id\":\"%.16s\",\"ok\":%d,\"nets\":\"", id, ok ? 1 : 0);
  for (int i = 0; i < l.n && at < cap - 80; i++) {
    wlHexEncode(l.net[i].ssid, hex);
    at += snprintf(out + at, cap - at, "%s%s", i ? "," : "", hex);
  }
  char nowHex[65] = "";
  if (now && strlen(now) <= 32) wlHexEncode(now, nowHex);
  snprintf(out + at, cap - at, "\",\"now\":\"%s\"}", nowHex);
}
