#!/usr/bin/env python3
"""
Makes neddy_clockface.h: Neddy without arms, for the watch face whose clock hands are his arms (face 3, "Neddy").

  Needs: Pillow, numpy.   Run from the repo root:   python3 firmware/tools/make_clockface.py

  The source is firmware/art/clockface/neddy-armless.webp: Neddy's own picture (apps/mobile/public/home/neddy-full.webp) redrawn
  without arms by an image model (Higgsfield, nano_banana_2, 2026-11-30), cut out onto black. The watch draws the arms itself, so
  they can turn: both swing from the middle of his chest emblem, which is the clock's centre.
"""
import os
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'firmware', 'art', 'clockface', 'neddy-armless.webp')
OUT = os.path.join(ROOT, 'firmware', 'neddy_device', 'neddy_clockface.h')

H = 300                                  # his height on the watch, in pixels
EMBLEM = (87, 171, 29)                   # the chest emblem at this size: centre x, centre y, radius (measured on the art)

im = Image.open(SRC).convert('RGB')
W = int(round(im.width * H / im.height))
W += W % 2                               # even sizes: the screen wants even windows
im = im.resize((W, H), Image.LANCZOS)
a = np.array(im).astype(np.uint32)
px = ((a[..., 0] >> 3) << 11) | ((a[..., 1] >> 2) << 5) | (a[..., 2] >> 3)
px[(a[..., 0] < 10) & (a[..., 1] < 10) & (a[..., 2] < 10)] = 0      # the background stays pure black (AMOLED: off)

lines = [
    '// Made by firmware/tools/make_clockface.py from firmware/art/clockface/neddy-armless.webp. Do not edit.',
    '#pragma once',
    '#include <stdint.h>',
    '#ifndef PROGMEM',
    '#define PROGMEM',
    '#endif',
    '#define NEDDY_CF_W %d' % W,
    '#define NEDDY_CF_H %d' % H,
    '#define NEDDY_CF_EX %d      // the chest emblem\'s centre in the picture: the clock\'s centre' % EMBLEM[0],
    '#define NEDDY_CF_EY %d' % EMBLEM[1],
    '#define NEDDY_CF_ER %d      // and its radius: the arms go in under it' % EMBLEM[2],
    'static const uint16_t NEDDY_CF[%d] PROGMEM = {' % (W * H),
]
flat = px.flatten()
for i in range(0, len(flat), 16):
    lines.append('  ' + ', '.join('0x%04X' % v for v in flat[i:i + 16]) + ',')
lines.append('};')
open(OUT, 'w').write('\n'.join(lines) + '\n')
print(OUT, W, H)
