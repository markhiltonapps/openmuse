// The watch's Bluetooth link format (neddy_link.h): ADPCM blocks and splitting messages into packets. Build and run:
//   g++ -O2 -std=c++17 -I firmware/neddy_device firmware/tools/link_test.cpp -o /tmp/link_test && /tmp/link_test [vectors-file]
// With a file name it also writes the shared test vectors the Android bridge app's tests read
// (apps/android-bridge/app/src/test/resources/link_vectors.txt), so both sides are held to the same bytes.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>
#include "neddy_link.h"

static int fails = 0, passes = 0;
static void check(bool ok, const char *what) { if (ok) passes++; else { fails++; printf("FAIL: %s\n", what); } }

// Speech-like test sound: two tones and a little noise, rising and falling, from a fixed seed.
static std::vector<int16_t> testSound(int n) {
  std::vector<int16_t> out(n);
  uint32_t seed = 12345;
  for (int i = 0; i < n; i++) {
    seed = seed * 1103515245u + 12345u;
    double t = i / 16000.0, env = 0.5 - 0.5 * cos(2 * M_PI * t * 1.5);
    double v = env * (9000 * sin(2 * M_PI * 220 * t) + 4000 * sin(2 * M_PI * 1250 * t)) + ((int)(seed >> 16) % 600 - 300);
    out[i] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
  }
  return out;
}

static void hex(FILE *f, const uint8_t *p, int n) { for (int i = 0; i < n; i++) fprintf(f, "%02x", p[i]); fputc('\n', f); }

int main(int argc, char **argv) {
  // ---- Audio round trip: close to the original, and the same bytes every time.
  const int blocks = 50;                                     // one second
  std::vector<int16_t> pcm = testSound(blocks * LINK_BLOCK_SAMPLES), back(pcm.size());
  std::vector<uint8_t> enc(blocks * LINK_BLOCK_BYTES);
  RecAdpcm s = { 0, 0 };
  for (int b = 0; b < blocks; b++) linkEncodeBlock(s, &pcm[b * LINK_BLOCK_SAMPLES], &enc[b * LINK_BLOCK_BYTES]);
  bool decoded = true;
  for (int b = 0; b < blocks; b++) decoded &= linkDecodeBlock(&enc[b * LINK_BLOCK_BYTES], LINK_BLOCK_BYTES, &back[b * LINK_BLOCK_SAMPLES]);
  check(decoded, "every block decodes");
  double err = 0, sig = 0;
  for (size_t i = 0; i < pcm.size(); i++) { double d = pcm[i] - back[i]; err += d * d; sig += (double)pcm[i] * pcm[i]; }
  double snr = 10 * log10(sig / (err + 1));
  printf("ADPCM signal-to-noise: %.1f dB\n", snr);
  check(snr > 20, "speech comes back clearly (over 20 dB)");
  check(LINK_BLOCK_BYTES == 164, "a 20 ms block is 164 bytes (64 kbit/s)");
  // The encoder's idea of the sound matches the decoder's exactly: decoding is what the encoder predicted.
  {
    RecAdpcm e = { 0, 0 };
    int16_t one[LINK_BLOCK_SAMPLES]; uint8_t blk[LINK_BLOCK_BYTES];
    linkEncodeBlock(e, &pcm[0], blk);
    linkDecodeBlock(blk, LINK_BLOCK_BYTES, one);
    check(one[LINK_BLOCK_SAMPLES - 1] == e.pred, "the decoder ends where the encoder's prediction ended");
  }
  // A block lost on the way doesn't spoil the next: each carries its own starting state.
  {
    int16_t b2[LINK_BLOCK_SAMPLES];
    linkDecodeBlock(&enc[2 * LINK_BLOCK_BYTES], LINK_BLOCK_BYTES, b2);
    check(memcmp(b2, &back[2 * LINK_BLOCK_SAMPLES], sizeof(b2)) == 0, "a block decodes the same on its own");
  }
  int16_t junk[LINK_BLOCK_SAMPLES];
  check(!linkDecodeBlock(&enc[0], LINK_BLOCK_BYTES - 1, junk), "a short block is refused");
  uint8_t bad[LINK_BLOCK_BYTES]; memcpy(bad, &enc[0], LINK_BLOCK_BYTES); bad[2] = 89;
  check(!linkDecodeBlock(bad, LINK_BLOCK_BYTES, junk), "an impossible step index is refused");

  // ---- Splitting and joining.
  for (int room : { 20, 61, 182, 244, 509 }) {
    for (int len : { 0, 1, 15, 16, 17, 164, 640, 1000, LINK_MAX_MESSAGE }) {
      std::vector<uint8_t> msg(len);
      for (int i = 0; i < len; i++) msg[i] = (uint8_t)(i * 7 + len);
      LinkSplitter sp = { 60 };                              // a count about to wrap past 63
      std::vector<std::vector<uint8_t>> packets;
      bool ok = linkSplit(sp, 'T', msg.data(), len, room, [&](const uint8_t *p, int n) {
        packets.emplace_back(p, p + n); return n <= room; });
      LinkJoiner j; linkJoinReset(j);
      int done = 0;
      for (auto &p : packets) if (linkFeed(j, p.data(), (int)p.size())) done++;
      char what[80]; snprintf(what, sizeof(what), "a %d-byte message in %d-byte packets comes back whole", len, room);
      check(ok && done == 1 && j.type == 'T' && j.want == len && memcmp(j.msg, msg.data(), len) == 0, what);
    }
  }
  {
    LinkSplitter sp = { 0 };
    std::vector<uint8_t> msg(LINK_MAX_MESSAGE + 1);
    check(!linkSplit(sp, 'T', msg.data(), (int)msg.size(), 182, [](const uint8_t *, int) { return true; }), "a message over the limit is refused");
  }
  // A packet lost in the middle: that message is dropped, and the next one still arrives.
  {
    LinkSplitter sp = { 0 };
    std::vector<std::vector<uint8_t>> packets;
    std::vector<uint8_t> a(500, 'a'), b(30, 'b');
    auto keep = [&](const uint8_t *p, int n) { packets.emplace_back(p, p + n); return true; };
    linkSplit(sp, 'T', a.data(), 500, 182, keep);
    linkSplit(sp, 'C', b.data(), 30, 182, keep);
    packets.erase(packets.begin() + 1);                      // the middle of the first message is lost
    LinkJoiner j; linkJoinReset(j);
    int done = 0; char got = 0;
    for (auto &p : packets) if (linkFeed(j, p.data(), (int)p.size())) { done++; got = j.type; }
    check(done == 1 && got == 'C' && j.want == 30, "a lost packet drops only its own message");
    check(j.dropped >= 1, "the drop is counted");
  }
  // Packets arriving with no first packet are ignored.
  {
    LinkJoiner j; linkJoinReset(j);
    uint8_t p[5] = { 3 | LINK_LAST, 1, 2, 3, 4 };
    check(!linkFeed(j, p, 5), "a stray last packet isn't a message");
  }

  // ---- The shared vectors for the app: input PCM, the encoded blocks, the decoded PCM, and one split message.
  if (argc > 1) {
    FILE *f = fopen(argv[1], "w");
    if (!f) { printf("can't write %s\n", argv[1]); return 1; }
    fprintf(f, "# neddy_link.h test vectors, written by firmware/tools/link_test.cpp. One hex line each.\n");
    fprintf(f, "# pcm: %d blocks of %d samples, 16-bit little-endian; adpcm: the blocks; decoded: what they decode to.\n", blocks, LINK_BLOCK_SAMPLES);
    fprintf(f, "pcm "); hex(f, (const uint8_t *)pcm.data(), (int)(pcm.size() * 2));
    fprintf(f, "adpcm "); hex(f, enc.data(), (int)enc.size());
    fprintf(f, "decoded "); hex(f, (const uint8_t *)back.data(), (int)(back.size() * 2));
    const char *json = "{\"type\":\"hello\",\"name\":\"Watch \xe2\x80\x99s\",\"pad\":\"0123456789012345678901234567890123456789\"}";
    LinkSplitter sp = { 62 };
    fprintf(f, "message %s\n", json);
    linkSplit(sp, 'T', (const uint8_t *)json, (int)strlen(json), 40, [&](const uint8_t *p, int n) {
      fprintf(f, "packet "); hex(f, p, n); return true; });
    fclose(f);
    printf("wrote %s\n", argv[1]);
  }

  // ---- Phone only: the owner's test. Tapped on (unconfirmed), the server's pushes come within 4 s: the agreeing one confirms.
  check(phoneOnlyPush(1, true, true, 2000, true, false) == PO_CONFIRM, "phone only: an agreeing push confirms the tap, even 2 s after it");
  check(phoneOnlyPush(0, true, true, 1500, true, false) == PO_IGNORE, "phone only: the server's older value just after the tap is ignored");
  // Confirmed, then "turn Phone only off" by voice: taken (queued until the answer has played).
  check(phoneOnlyPush(0, true, false, 90000, true, false) == PO_TAKE, "phone only: a later voice change is taken");
  // Never confirmed (the confirming push was lost), and a voice change long after the tap: taken, not ignored for ever.
  check(phoneOnlyPush(0, true, true, 45000, true, false) == PO_TAKE, "phone only: a disagreeing push 45 s after the tap is a newer choice");
  // A voice value still queued, and a push that agrees with the watch's current state: replaces the queued one.
  check(phoneOnlyPush(0, false, false, 90000, true, true) == PO_TAKE, "phone only: a newer push replaces a queued one");
  check(phoneOnlyPush(1, true, false, 90000, true, false) == PO_NOTHING, "phone only: the usual 5-minute push changes nothing");
  check(phoneOnlyPush(-1, true, true, 0, true, false) == PO_NOTHING, "phone only: no value in the push");
  check(phoneOnlyPush(0, true, true, 0, false, false) == PO_IGNORE, "phone only: unconfirmed and not yet sent since a restart: the server's value waits");

  printf("%d passed, %d failed\n", passes, fails);
  return fails ? 1 : 0;
}
