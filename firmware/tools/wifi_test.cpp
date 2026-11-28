// The watch's list of saved Wi-Fi networks (neddy_wifi.h). Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/wifi_test.cpp -o /tmp/wifi_test && /tmp/wifi_test
#include <cstdio>
#include "neddy_wifi.h"

static int fails = 0, passes = 0;
static void check(bool ok, const char *what) { if (ok) passes++; else { fails++; printf("FAIL: %s\n", what); } }

int main() {
  WifiList l; wlClear(l);
  check(wlAdd(l, "", "password1") == -1, "an empty name is refused");
  check(wlAdd(l, "123456789012345678901234567890123", "password1") == -1, "a 33-character name is refused");
  check(wlAdd(l, "Home", "homepass1") == 0 && l.n == 1, "first network saved");
  check(wlAdd(l, "Phone", "phonepass") == 1 && l.n == 2, "second network saved");
  check(wlAdd(l, "Home", "newpass12") == 0 && l.n == 2 && strcmp(l.net[0].pass, "newpass12") == 0, "same name again: only the password changes");
  check(wlAdd(l, "Cafe", "") == 2, "an open network (no password) is fine");

  // Order: in range strongest first, then the rest by last use.
  { const char *seen[] = { "Neighbour", "Phone", "Home", "Phone" }; int rssi[] = { -40, -80, -60, -55 }; int out[WIFI_MAX];
    int n = wlOrder(l, seen, rssi, 4, out);
    check(n == 3, "all three saved networks are tried");
    check(out[0] == 1 && out[1] == 0 && out[2] == 2, "Phone (its best reading, -55) before Home (-60), then Cafe (not seen)"); }
  { const char *seen[] = { "Phone", "Home" }; int rssi[] = { -50, -70 }; int out[WIFI_MAX];
    int n = wlOrder(l, seen, rssi, 2, out);
    check(n == 3 && out[0] == 1 && out[1] == 0 && out[2] == 2, "Phone (-50) then Home (-70), then Cafe (not seen)"); }
  { int out[WIFI_MAX];
    int n = wlOrder(l, nullptr, nullptr, 0, out);
    check(n == 3 && out[0] == 2 && out[1] == 0 && out[2] == 1, "nothing seen: most recently used first (Cafe, Home, Phone)");
    check(wlInRange(l, nullptr, 0) == 0, "none in range"); }
  { const char *seen[] = { "Elsewhere" }; check(wlInRange(l, seen, 1) == 0, "a scan with only strangers: none in range"); }
  { const char *seen[] = { "Home", "Home" }; check(wlInRange(l, seen, 2) == 1, "the same name twice counts once"); }

  // Full list: the one used longest ago goes.
  wlAdd(l, "Office", "officepw1");
  wlAdd(l, "Hotel", "hotelpw12");
  check(l.n == WIFI_MAX, "five saved");
  wlUse(l, wlFind(l, "Home"));                          // Home just joined: the oldest is now Phone
  int at = wlAdd(l, "Airport", "airport12");
  check(l.n == WIFI_MAX && wlFind(l, "Phone") < 0 && wlFind(l, "Airport") == at, "a sixth replaces the least recently used (Phone)");
  check(wlFind(l, "Home") >= 0 && wlFind(l, "Cafe") >= 0, "the others stay");

  wlRemove(l, wlFind(l, "Cafe"));
  check(l.n == WIFI_MAX - 1 && wlFind(l, "Cafe") < 0 && wlFind(l, "Hotel") >= 0, "removing one keeps the rest");

  check(wlBackoffMs(1) == 20000 && wlBackoffMs(2) == 40000 && wlBackoffMs(4) == 160000, "back-off doubles");
  check(wlBackoffMs(5) == 300000 && wlBackoffMs(50) == 300000, "then every five minutes");

  printf("%d passed, %d failed\n", passes, fails);
  return fails ? 1 : 0;
}
