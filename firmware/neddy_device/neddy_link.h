// neddy_link.h: the watch's Bluetooth link to the Neddy bridge app on the phone (docs/WATCH-BLUETOOTH-PLAN.md).
//
// The phone is a pipe to the same websocket the watch opens on Wi-Fi. Over Bluetooth, messages are split into packets that each fit
// one GATT write or notification:
//   packet = [header][data...]
//   header: bit 7 = first packet of a message, bit 6 = last packet, bits 0-5 = a count that goes up by one per packet (mod 64).
//   The first packet's data starts with the message type and its length: [type][length low][length high], then the message.
// Types: 'T' text (the websocket's JSON, unchanged), 'A' audio, 'C' control (between the watch and the app only: hello, token,
// "server connected").
// Audio is IMA ADPCM at 16 kHz, one block per 20 ms: [predictor low][predictor high][step index][0] then 160 bytes, two samples a
// byte, low nibble first (320 samples). The block header is the decoder's state BEFORE the block, so a lost block never spoils the
// next. The same codec runs in the app (apps/android-bridge, LinkAdpcm.kt), with shared test vectors (tools/link_test.cpp writes
// them; the app's tests read them). The step tables and the decode formula are the recorder's (neddy_rec.h), which match ffmpeg's.
// No radio and no Arduino in here, so tools/link_test.cpp can run it on a computer.
#pragma once
#include <stdint.h>
#include <string.h>
#include "neddy_rec.h"

#define LINK_FIRST 0x80
#define LINK_LAST 0x40
#define LINK_MAX_MESSAGE 4128                  // the longest message either side sends: 4096 of JSON (a card is well under it) + encryption (21)
#define LINK_BLOCK_SAMPLES 320                 // 20 ms at 16 kHz
#define LINK_BLOCK_BYTES (4 + LINK_BLOCK_SAMPLES / 2)

// ---- Audio: one 20 ms block at a time. `s` carries the encoder's state from block to block.
static void linkEncodeBlock(RecAdpcm &s, const int16_t *pcm, uint8_t *out) {
  out[0] = (uint8_t)(s.pred & 0xFF);
  out[1] = (uint8_t)((s.pred >> 8) & 0xFF);
  out[2] = (uint8_t)s.index;
  out[3] = 0;
  for (int i = 0; i < LINK_BLOCK_SAMPLES; i += 2) {
    uint8_t lo = recEncodeSample(s, pcm[i]);
    uint8_t hi = recEncodeSample(s, pcm[i + 1]);
    out[4 + i / 2] = (uint8_t)(lo | (hi << 4));
  }
}
static inline int linkDecodeNibble(int &pred, int &index, uint8_t code) {
  const int step = RecStepTable[index];
  const int vpdiff = ((2 * (code & 7) + 1) * step) >> 3;
  pred += (code & 8) ? -vpdiff : vpdiff;
  if (pred > 32767) pred = 32767;
  if (pred < -32768) pred = -32768;
  index += RecIndexTable[code & 7];
  if (index < 0) index = 0;
  if (index > 88) index = 88;
  return pred;
}
// Returns false (and writes nothing) for a block that isn't LINK_BLOCK_BYTES long or has an impossible step index.
static bool linkDecodeBlock(const uint8_t *in, int length, int16_t *pcm) {
  if (length != LINK_BLOCK_BYTES || in[2] > 88) return false;
  int pred = (int16_t)(in[0] | (in[1] << 8));
  int index = in[2];
  for (int i = 0; i < LINK_BLOCK_SAMPLES / 2; i++) {
    pcm[2 * i] = (int16_t)linkDecodeNibble(pred, index, in[4 + i] & 0x0F);
    pcm[2 * i + 1] = (int16_t)linkDecodeNibble(pred, index, in[4 + i] >> 4);
  }
  return true;
}

// ---- Splitting a message into packets. `room` is how many bytes one packet may hold (the GATT MTU minus 3).
// Calls send(packet, length) for each; returns false if the message is too long or a send fails.
struct LinkSplitter { uint8_t count; };
template <typename Send>
static bool linkSplit(LinkSplitter &sp, char type, const uint8_t *msg, int length, int room, Send send) {
  if (length < 0 || length > LINK_MAX_MESSAGE || room < 8 || room > 512) return false;
  uint8_t packet[512];
  int at = 0;
  bool first = true;
  do {
    int head = first ? 4 : 1;
    int take = length - at;
    if (take > room - head) take = room - head;
    uint8_t h = (uint8_t)(sp.count++ & 0x3F);
    if (first) h |= LINK_FIRST;
    if (at + take >= length) h |= LINK_LAST;
    packet[0] = h;
    if (first) { packet[1] = (uint8_t)type; packet[2] = (uint8_t)(length & 0xFF); packet[3] = (uint8_t)(length >> 8); }
    if (take) memcpy(packet + head, msg + at, take);
    if (!send(packet, head + take)) return false;
    at += take;
    first = false;
  } while (at < length);
  return true;
}

// ---- Putting packets back together. feed() returns true when a whole message is ready (in type, msg, length); a packet out of
// order, a missing first packet or a length that doesn't add up drops what was collected, and the next first packet starts afresh.
struct LinkJoiner {
  uint8_t msg[LINK_MAX_MESSAGE];
  int have;                                    // bytes collected; -1 while waiting for a first packet
  int want;
  char type;
  uint8_t next;                                // the count the next packet should carry
  uint32_t dropped;                            // messages thrown away (for the screen's diagnostics)
};
static void linkJoinReset(LinkJoiner &j) { j.have = -1; j.want = 0; j.type = 0; j.next = 0; }
static bool linkFeed(LinkJoiner &j, const uint8_t *packet, int length) {
  if (length < 1) return false;
  uint8_t h = packet[0];
  uint8_t count = h & 0x3F;
  if (h & LINK_FIRST) {
    if (j.have >= 0) j.dropped++;              // a new message before the last one finished
    if (length < 4) { j.have = -1; return false; }
    j.type = (char)packet[1];
    j.want = packet[2] | (packet[3] << 8);
    if (j.want > LINK_MAX_MESSAGE) { j.have = -1; j.dropped++; return false; }
    j.have = 0;
    packet += 4; length -= 4;
  } else {
    if (j.have < 0) return false;
    if (count != j.next) { j.have = -1; j.dropped++; return false; }
    packet += 1; length -= 1;
  }
  j.next = (uint8_t)((count + 1) & 0x3F);
  if (j.have + length > j.want) { j.have = -1; j.dropped++; return false; }
  memcpy(j.msg + j.have, packet, length);
  j.have += length;
  if (h & LINK_LAST) {
    bool whole = j.have == j.want;
    if (!whole) j.dropped++;
    j.have = -1;
    return whole;
  }
  return false;
}

// Settings > Phone only: what to do with the server's value (po, 0 or 1) in an idle push.
//   confirm: it agrees with a change made on the watch that wasn't confirmed yet (always, however soon it comes).
//   ignore:  it disagrees with that unconfirmed change and came within 30 s of the watch sending it: the server's older value.
//   take:    a newer choice (by voice): queue it until Neddy's answer has played (also when it replaces a value still queued).
//   nothing: it agrees and nothing is waiting.
enum { PO_NOTHING, PO_CONFIRM, PO_IGNORE, PO_TAKE };
static int phoneOnlyPush(int po, bool phoneOnly, bool unconfirmed, unsigned long msSinceSent, bool sentEver, bool wantQueued) {
  if (po < 0) return PO_NOTHING;
  bool agrees = (po != 0) == phoneOnly;
  if (unconfirmed && agrees) return PO_CONFIRM;
  if (unconfirmed && (!sentEver || msSinceSent < 30000UL)) return PO_IGNORE;   // (not sent yet since a restart: it is, on connecting)
  if (!agrees || wantQueued) return PO_TAKE;
  return PO_NOTHING;
}
