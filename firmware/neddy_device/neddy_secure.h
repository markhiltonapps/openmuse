// neddy_secure.h: the watch's link to the phone app, made safe without Bluetooth pairing (docs/WATCH-BLUETOOTH-PLAN.md, "Version 2").
//
// The owner's watch lost its phone after going out of range, and nothing short of forgetting everything brought it back (2026-12-08).
// So there is no Bluetooth pairing any more: no pop-ups, no codes, no bonds that can get out of step. Instead the watch and the phone
// app share a secret link key that comes from the person's Neddy account (the server gives it to the watch over its own signed-in
// connection, and to the phone app once it is signed in). Over Bluetooth they prove to each other they hold it, then encrypt:
//
//   watch -> app  C {"c":"hi","v":2,"id":<link id>,"n":<16 random bytes, hex>}           (the link id: SHA-256(key), first 6 bytes, hex)
//   app -> watch  C {"c":"auth","n":<16 random bytes, hex>,"m":hex HMAC(key, "neddy-link-app" | nw | np)}
//   watch -> app  C {"c":"ok","m":hex HMAC(key, "neddy-link-watch" | np | nw)}       or  C {"c":"no"} and the watch hangs up
//   session key   S = HMAC(key, "neddy-link-session" | nw | np)
//   then every message: E [seq, 4 bytes little-endian][AES-256-GCM(S, nonce, [inner type][message])][tag, 16 bytes]
//   nonce = [direction, 0, 0, 0, seq (4 bytes LE), 0, 0, 0, 0]; direction 1 = watch to app, 2 = app to watch; seq starts at 1 and
//   must go up (a message replayed or out of order is dropped).
//
// Both sides pick a fresh random number each time, so no recorded session can be played back, and a key that's wrong on either side
// fails the proof instead of hanging. Either side can fetch the key again (it lives on the server), so nothing breaks for good.
// No radio in here: tools/secure_test.cpp runs it on a computer with OpenSSL (NEDDY_SECURE_OPENSSL), the watch with mbedtls.
#pragma once
#include <stdint.h>
#include <string.h>

#if defined(NEDDY_SECURE_OPENSSL)
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/sha.h>
static bool nsHmac(const uint8_t *key, int keyLen, const uint8_t *data, int len, uint8_t out[32]) {
  unsigned int n = 32;
  return HMAC(EVP_sha256(), key, keyLen, data, (size_t)len, out, &n) != nullptr && n == 32;
}
static void nsSha256(const uint8_t *data, int len, uint8_t out[32]) { SHA256(data, (size_t)len, out); }
static bool nsGcm(bool seal, const uint8_t key[32], const uint8_t iv[12], const uint8_t *in, int len, uint8_t *out, uint8_t tag[16]) {
  EVP_CIPHER_CTX *c = EVP_CIPHER_CTX_new();
  if (!c) return false;
  int n = 0, ok = 1;
  if (seal) {
    ok &= EVP_EncryptInit_ex(c, EVP_aes_256_gcm(), nullptr, key, iv);
    ok &= EVP_EncryptUpdate(c, out, &n, in, len);
    ok &= EVP_EncryptFinal_ex(c, out + n, &n);
    ok &= EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_GET_TAG, 16, tag);
  } else {
    ok &= EVP_DecryptInit_ex(c, EVP_aes_256_gcm(), nullptr, key, iv);
    ok &= EVP_DecryptUpdate(c, out, &n, in, len);
    ok &= EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_SET_TAG, 16, tag);
    ok &= EVP_DecryptFinal_ex(c, out + n, &n) > 0;
  }
  EVP_CIPHER_CTX_free(c);
  return ok == 1;
}
#else
#include "mbedtls/gcm.h"
#include "mbedtls/md.h"
#include "mbedtls/sha256.h"
static bool nsHmac(const uint8_t *key, int keyLen, const uint8_t *data, int len, uint8_t out[32]) {
  return mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), key, (size_t)keyLen, data, (size_t)len, out) == 0;
}
static void nsSha256(const uint8_t *data, int len, uint8_t out[32]) { mbedtls_sha256(data, (size_t)len, out, 0); }
static bool nsGcm(bool seal, const uint8_t key[32], const uint8_t iv[12], const uint8_t *in, int len, uint8_t *out, uint8_t tag[16]) {
  mbedtls_gcm_context c;
  mbedtls_gcm_init(&c);
  bool ok = mbedtls_gcm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, 256) == 0;
  if (ok && seal) ok = mbedtls_gcm_crypt_and_tag(&c, MBEDTLS_GCM_ENCRYPT, (size_t)len, iv, 12, nullptr, 0, in, out, 16, tag) == 0;
  else if (ok) ok = mbedtls_gcm_auth_decrypt(&c, (size_t)len, iv, 12, nullptr, 0, tag, 16, in, out) == 0;
  mbedtls_gcm_free(&c);
  return ok;
}
#endif

#define LS_NONCE 16
#define LS_OVERHEAD 21                          // seq (4) + inner type (1) + tag (16)
#define LS_TO_APP 1
#define LS_TO_WATCH 2

struct LinkSecure {
  uint8_t key[32];
  bool haveKey;
  uint8_t nw[LS_NONCE], np[LS_NONCE];           // the watch's and the app's random numbers for this connection
  uint8_t session[32];
  bool ready;                                   // the app proved it holds the key: messages are encrypted from here on
  uint32_t sendSeq, recvSeq;                    // the last sent / the last accepted
};

static const char LS_HEX[] = "0123456789abcdef";
static void lsHex(const uint8_t *in, int n, char *out) {
  for (int i = 0; i < n; i++) { out[2 * i] = LS_HEX[in[i] >> 4]; out[2 * i + 1] = LS_HEX[in[i] & 15]; }
  out[2 * n] = 0;
}
static int lsNibble(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }
// Exactly n bytes of hex (2n characters, nothing else), or false.
static bool lsUnhex(const char *in, uint8_t *out, int n) {
  if (!in || (int)strlen(in) != 2 * n) return false;
  for (int i = 0; i < n; i++) {
    int a = lsNibble(in[2 * i]), b = lsNibble(in[2 * i + 1]);
    if (a < 0 || b < 0) return false;
    out[i] = (uint8_t)(a << 4 | b);
  }
  return true;
}
static bool lsSame(const uint8_t *a, const uint8_t *b, int n) {   // in constant time
  uint8_t d = 0;
  for (int i = 0; i < n; i++) d |= a[i] ^ b[i];
  return d == 0;
}

// The key from the server (64 hex characters).
static bool lsSetKey(LinkSecure &ls, const char *hex64) {
  uint8_t k[32];
  if (!lsUnhex(hex64, k, 32)) return false;
  memcpy(ls.key, k, 32);
  ls.haveKey = true;
  return true;
}
// The id the watch says in its hello: the first 6 bytes of SHA-256(key), as 12 hex characters.
static void lsLinkId(const LinkSecure &ls, char out[13]) {
  uint8_t h[32];
  nsSha256(ls.key, 32, h);
  lsHex(h, 6, out);
}

// HMAC(key, label | a | b), with a and b LS_NONCE bytes each.
static bool lsMac(const uint8_t key[32], const char *label, const uint8_t *a, const uint8_t *b, uint8_t out[32]) {
  uint8_t buf[32 + 2 * LS_NONCE];
  int n = (int)strlen(label);
  if (n > 32) return false;
  memcpy(buf, label, n);
  memcpy(buf + n, a, LS_NONCE);
  memcpy(buf + n + LS_NONCE, b, LS_NONCE);
  return nsHmac(key, 32, buf, n + 2 * LS_NONCE, out);
}

// ---- The watch's side.
// A new connection: forget the last session; `random16` is the watch's fresh random number.
static void lsBegin(LinkSecure &ls, const uint8_t random16[LS_NONCE]) {
  memcpy(ls.nw, random16, LS_NONCE);
  memset(ls.np, 0, LS_NONCE);
  memset(ls.session, 0, 32);
  ls.ready = false;
  ls.sendSeq = 0;
  ls.recvSeq = 0;
}
// The app's "auth": true when it holds the key; then `proofHex` (65 bytes) is the watch's answer and the session is ready.
static bool lsAccept(LinkSecure &ls, const char *npHex, const char *macHex, char proofHex[65]) {
  uint8_t np[LS_NONCE], mac[32], want[32], proof[32];
  if (!ls.haveKey || !lsUnhex(npHex, np, LS_NONCE) || !lsUnhex(macHex, mac, 32)) return false;
  if (!lsMac(ls.key, "neddy-link-app", ls.nw, np, want) || !lsSame(want, mac, 32)) return false;
  memcpy(ls.np, np, LS_NONCE);
  if (!lsMac(ls.key, "neddy-link-session", ls.nw, ls.np, ls.session)) return false;
  if (!lsMac(ls.key, "neddy-link-watch", ls.np, ls.nw, proof)) return false;
  lsHex(proof, 32, proofHex);
  ls.ready = true;
  return true;
}

// ---- The app's side (the Android app does the same in Kotlin; here for the tests and the shared vectors).
static bool lsAppProof(LinkSecure &ls, const char *nwHex, const uint8_t random16[LS_NONCE], char macHex[65]) {
  uint8_t mac[32];
  if (!ls.haveKey || !lsUnhex(nwHex, ls.nw, LS_NONCE)) return false;
  memcpy(ls.np, random16, LS_NONCE);
  ls.ready = false; ls.sendSeq = 0; ls.recvSeq = 0;
  if (!lsMac(ls.key, "neddy-link-app", ls.nw, ls.np, mac)) return false;
  lsHex(mac, 32, macHex);
  return true;
}
static bool lsAppCheck(LinkSecure &ls, const char *proofHex) {
  uint8_t proof[32], want[32];
  if (!lsUnhex(proofHex, proof, 32) || !lsMac(ls.key, "neddy-link-watch", ls.np, ls.nw, want) || !lsSame(want, proof, 32)) return false;
  if (!lsMac(ls.key, "neddy-link-session", ls.nw, ls.np, ls.session)) return false;
  ls.ready = true;
  return true;
}

// ---- Messages, once ready. `out` needs len + LS_OVERHEAD bytes; returns its length, or -1.
static void lsIv(uint8_t dir, uint32_t seq, uint8_t iv[12]) {
  memset(iv, 0, 12);
  iv[0] = dir;
  iv[4] = (uint8_t)seq; iv[5] = (uint8_t)(seq >> 8); iv[6] = (uint8_t)(seq >> 16); iv[7] = (uint8_t)(seq >> 24);
}
static int lsSeal(LinkSecure &ls, uint8_t dir, char inner, const uint8_t *msg, int len, uint8_t *out) {
  if (!ls.ready || len < 0 || ls.sendSeq == 0xFFFFFFFFu) return -1;
  const uint32_t seq = ++ls.sendSeq;
  uint8_t iv[12];
  lsIv(dir, seq, iv);
  out[0] = (uint8_t)seq; out[1] = (uint8_t)(seq >> 8); out[2] = (uint8_t)(seq >> 16); out[3] = (uint8_t)(seq >> 24);
  // The plain text is [inner][msg]: built in place in `out` after the seq, then encrypted over itself.
  memmove(out + 5, msg, len);
  out[4] = (uint8_t)inner;
  if (!nsGcm(true, ls.session, iv, out + 4, len + 1, out + 4, out + 5 + len)) return -1;
  return len + LS_OVERHEAD;
}
// Opens one 'E' message in place; false for anything that isn't a new, untouched message of this session.
static bool lsOpen(LinkSecure &ls, uint8_t dir, uint8_t *in, int len, char *inner, uint8_t **msg, int *msgLen) {
  if (!ls.ready || len < LS_OVERHEAD) return false;
  const uint32_t seq = (uint32_t)in[0] | (uint32_t)in[1] << 8 | (uint32_t)in[2] << 16 | (uint32_t)in[3] << 24;
  if (seq <= ls.recvSeq) return false;
  uint8_t iv[12];
  lsIv(dir, seq, iv);
  const int body = len - 4 - 16;
  if (!nsGcm(false, ls.session, iv, in + 4, body, in + 4, in + len - 16)) return false;
  ls.recvSeq = seq;
  *inner = (char)in[4];
  *msg = in + 5;
  *msgLen = body - 1;
  return true;
}
