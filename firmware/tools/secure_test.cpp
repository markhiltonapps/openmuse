// The phone link's handshake and encryption (neddy_secure.h), on a computer with OpenSSL. Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/secure_test.cpp -lcrypto -o /tmp/secure_test && /tmp/secure_test [vectors-file]
// With a file name it also writes the shared vectors the Android app's tests read
// (apps/android-bridge/app/src/test/resources/secure_vectors.txt), so the watch and the app are held to the same bytes.
#define NEDDY_SECURE_OPENSSL 1   // OpenSSL on the computer (the watch uses mbedtls)
#include <cstdio>
#include <cstring>
#include <string>
#include "neddy_secure.h"

static int fails = 0, passes = 0;
static void check(bool ok, const char *what) { if (ok) passes++; else { fails++; printf("FAIL: %s\n", what); } }

static const char *KEY = "8f1e4c2a9b7d3e6f0a5c8b1d4e7f2a9c3b6d0e8f1a4c7b2d5e9f3a6c0b8d1e4f";
static void fill(uint8_t *p, int n, uint8_t start) { for (int i = 0; i < n; i++) p[i] = (uint8_t)(start + 7 * i); }

int main(int argc, char **argv) {
  LinkSecure watch = {}, app = {};
  check(lsSetKey(watch, KEY) && lsSetKey(app, KEY), "keys set");
  check(!lsSetKey(app, "abc"), "a short key is refused");
  check(!lsSetKey(app, "zz1e4c2a9b7d3e6f0a5c8b1d4e7f2a9c3b6d0e8f1a4c7b2d5e9f3a6c0b8d1e4f"), "a key that isn't hex is refused");
  char id[13];
  lsLinkId(watch, id);
  check(strlen(id) == 12, "link id is 12 hex characters");

  uint8_t nw[16], np[16];
  fill(nw, 16, 3); fill(np, 16, 101);
  lsBegin(watch, nw);
  char nwHex[33]; lsHex(watch.nw, 16, nwHex);
  char mac[65], proof[65];
  check(lsAppProof(app, nwHex, np, mac), "the app makes its proof");
  char npHex[33]; lsHex(np, 16, npHex);
  check(lsAccept(watch, npHex, mac, proof), "the watch accepts the right key");
  check(watch.ready, "the watch is ready");
  check(lsAppCheck(app, proof), "the app accepts the watch's proof");
  check(memcmp(watch.session, app.session, 32) == 0, "both sides make the same session key");

  // A wrong key (an old phone, someone else's) fails on both sides, and never makes the watch ready.
  LinkSecure other = {}, w2 = {};
  lsSetKey(other, "0000000000000000000000000000000000000000000000000000000000000000");
  lsSetKey(w2, KEY);
  lsBegin(w2, nw);
  char badMac[65], p2[65];
  lsAppProof(other, nwHex, np, badMac);
  check(!lsAccept(w2, npHex, badMac, p2) && !w2.ready, "a wrong key is turned away");
  check(!lsAccept(w2, npHex, "00", p2), "a short proof is turned away");
  check(!lsAccept(w2, "xyz", mac, p2), "a bad number is turned away");
  LinkSecure noKey = {};
  lsBegin(noKey, nw);
  check(!lsAccept(noKey, npHex, mac, p2), "a watch with no key accepts nobody");
  // A proof from one connection doesn't work on the next (the watch picks a new number).
  uint8_t nw2[16]; fill(nw2, 16, 55);
  lsBegin(w2, nw2);
  check(!lsAccept(w2, npHex, mac, p2), "an old proof doesn't work on a new connection");
  // The app refuses a watch that doesn't hold the key.
  LinkSecure appB = {}; lsSetKey(appB, KEY);
  char m3[65]; lsAppProof(appB, nwHex, np, m3);
  check(!lsAppCheck(appB, "00000000000000000000000000000000000000000000000000000000000000000"), "a bad watch proof is refused (wrong length)");
  check(!lsAppCheck(appB, std::string(64, '0').c_str()), "a bad watch proof is refused");

  // Messages both ways.
  const char *text = "{\"type\":\"say\",\"text\":\"Hello there\"}";
  uint8_t buf[256], buf2[256];
  int n = lsSeal(watch, LS_TO_APP, 'T', (const uint8_t *)text, (int)strlen(text), buf);
  check(n == (int)strlen(text) + LS_OVERHEAD, "sealed size");
  memcpy(buf2, buf, n);
  char inner; uint8_t *msg; int len;
  check(lsOpen(app, LS_TO_APP, buf, n, &inner, &msg, &len) && inner == 'T' && len == (int)strlen(text) && memcmp(msg, text, len) == 0, "the app opens it");
  check(!lsOpen(app, LS_TO_APP, buf2, n, &inner, &msg, &len), "the same message again is dropped");
  n = lsSeal(watch, LS_TO_APP, 'A', (const uint8_t *)"abc", 3, buf);
  buf[7] ^= 1;
  check(!lsOpen(app, LS_TO_APP, buf, n, &inner, &msg, &len), "a changed byte is dropped");
  n = lsSeal(watch, LS_TO_APP, 'A', (const uint8_t *)"abc", 3, buf);
  check(!lsOpen(app, LS_TO_WATCH, buf, n, &inner, &msg, &len), "a message can't be turned around");
  n = lsSeal(watch, LS_TO_APP, 'A', (const uint8_t *)"abc", 3, buf);   // (a failed open spoils its buffer: it's dropped anyway)
  check(lsOpen(app, LS_TO_APP, buf, n, &inner, &msg, &len) && inner == 'A', "a later message still opens after a dropped one");
  n = lsSeal(app, LS_TO_WATCH, 'C', (const uint8_t *)"{\"c\":\"phone\"}", 13, buf);
  check(lsOpen(watch, LS_TO_WATCH, buf, n, &inner, &msg, &len) && inner == 'C' && len == 13, "the watch opens the app's message");
  uint8_t big[4096 + LS_OVERHEAD];
  memset(big, 'x', 4096);
  n = lsSeal(watch, LS_TO_APP, 'T', big, 4096, big);
  check(n == 4096 + LS_OVERHEAD && lsOpen(app, LS_TO_APP, big, n, &inner, &msg, &len) && len == 4096, "a long message, sealed in place");
  LinkSecure cold = {}; lsSetKey(cold, KEY);
  check(lsSeal(cold, LS_TO_APP, 'T', (const uint8_t *)"x", 1, buf) < 0, "nothing is sent before the handshake");

  // The shared vectors for the app's tests.
  if (argc > 1) {
    FILE *f = fopen(argv[1], "w");
    if (!f) { printf("can't write %s\n", argv[1]); return 1; }
    LinkSecure w = {}, a = {};
    lsSetKey(w, KEY); lsSetKey(a, KEY);
    lsBegin(w, nw);
    char m[65], pr[65], sess[65];
    lsAppProof(a, nwHex, np, m);
    lsAccept(w, npHex, m, pr);
    lsAppCheck(a, pr);
    lsHex(w.session, 32, sess);
    lsLinkId(w, id);
    fprintf(f, "key %s\nid %s\nnw %s\nnp %s\nauth %s\nok %s\nsession %s\n", KEY, id, nwHex, npHex, m, pr, sess);
    uint8_t out[128]; char hex[300];
    int k = lsSeal(w, LS_TO_APP, 'T', (const uint8_t *)text, (int)strlen(text), out);
    lsHex(out, k, hex);
    fprintf(f, "toapp T %s %s\n", text, hex);
    k = lsSeal(a, LS_TO_WATCH, 'C', (const uint8_t *)"{\"c\":\"phone\"}", 13, out);
    lsHex(out, k, hex);
    fprintf(f, "towatch C {\"c\":\"phone\"} %s\n", hex);
    fclose(f);
  }
  printf("%d passed, %d failed\n", passes, fails);
  return fails ? 1 : 0;
}
