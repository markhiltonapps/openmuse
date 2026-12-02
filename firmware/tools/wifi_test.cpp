// The watch's list of saved Wi-Fi networks (neddy_wifi.h). Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/wifi_test.cpp -o /tmp/wifi_test && /tmp/wifi_test
#include <cstdio>
#include <cstring>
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

  {                                                      // networks added from the app arrive as hex
    char out[64];
    char curly[] = "Mark\xe2\x80\x99s iPhone";         // the iPhone's curly apostrophe, as UTF-8
    char hex[80]; wlHexEncode(curly, hex);
    check(wlHexDecode(hex, out, 33) == (int)strlen(curly) && strcmp(out, curly) == 0, "hex keeps a curly apostrophe exactly");
    check(wlHexDecode("4D61", out, 33) == 2 && strcmp(out, "Ma") == 0, "upper-case hex is read");
    check(wlHexDecode("4d6", out, 33) == -1, "half a byte is refused");
    check(wlHexDecode("4g", out, 33) == -1, "a non-hex digit is refused");
    check(wlHexDecode("4d00", out, 33) == -1, "a 0 byte inside is refused");
    char big[70]; for (int i = 0; i < 66; i++) big[i] = '4'; big[66] = 0;
    check(wlHexDecode(big, out, 33) == -1, "33 bytes don't fit a Wi-Fi name");
    check(wlHexDecode("", out, 33) == 0, "empty decodes to nothing (the caller refuses an empty name)");
    check(wlPassOk(0) && wlPassOk(8) && wlPassOk(63) && !wlPassOk(7) && !wlPassOk(64), "a password is none or 8 to 63 characters");

    WifiList r; wlClear(r);
    wlAdd(r, "Home", "homehome1"); wlAdd(r, curly, "phonephone");
    char rep[512]; wlReport(r, "ab12", true, "Home", rep, sizeof(rep));
    char want[300]; snprintf(want, sizeof(want), "{\"type\":\"wifi.saved\",\"id\":\"ab12\",\"ok\":1,\"nets\":\"486f6d65,%s\",\"now\":\"486f6d65\"}", hex);
    check(strcmp(rep, want) == 0, "the report lists names as hex and the one in use");
    check(strstr(rep, "homehome1") == NULL && strstr(rep, "phonephone") == NULL, "the report never carries a password");
    wlReport(r, "", false, NULL, rep, sizeof(rep));
    check(strstr(rep, "\"ok\":0") && strstr(rep, "\"now\":\"\"}"), "a refusal with nothing in use");
    WifiList f; wlClear(f);
    char longName[33]; for (int i = 0; i < 32; i++) longName[i] = 'x'; longName[32] = 0;
    for (int i = 0; i < WIFI_MAX; i++) { longName[0] = (char)('a' + i); wlAdd(f, longName, "password1"); }
    wlReport(f, "1234567890123456", true, longName, rep, sizeof(rep));
    check(strlen(rep) < 511 && rep[strlen(rep) - 1] == '}', "five 32-character names fit in the report");
  }

  printf("%d passed, %d failed\n", passes, fails);
  return fails ? 1 : 0;
}
