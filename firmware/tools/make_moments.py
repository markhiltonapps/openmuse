#!/usr/bin/env python3
"""
Neddy's "moments" for the watch: bigger, one-off animations (not loops) that make him feel alive inside it.
firmware/art/moments/*.mp4 and *.png -> firmware/neddy_device/neddy_moments.h

  entrance  the jetpack fly-in at start-up (the watch moves him up the screen; the clip is his own motion)
  knock     he walks up to the glass and knocks twice (low battery, a new notice)
  tired     he yawns and points to his side (low battery; the battery is drawn beside him)
  tea       he sits with a cup of tea, sips and sighs happily (plugged in to charge; the battery is drawn beside him)
  cheer     he jumps with both arms up and cheers (fully charged)
  peek      a still: the bottom of his sheet of paper, his head peeking up below it and his hands at its corners. The watch draws the
            rest of the sheet above it in the same colour (MO_PAPER_565) and writes a notice on it.

Each clip has its own size and speed (a moment is drawn bigger than the small scenes of make_scenes.py). Frames are baseline JPEG
(4:2:0, decoded on the watch by neddy_jpg.c), cropped to the box he fills over the whole clip, edges faded to the AMOLED's true black
and near-black made true black, so on the screen only he shows. The whole set must fit the program space left (app0 is 6 MB).
Usage (from the repo root; needs ffmpeg, Pillow, numpy):  python3 firmware/tools/make_moments.py [--preview DIR]
"""
import glob, io, os, subprocess, sys, tempfile
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
ART = os.path.join(ROOT, 'firmware', 'art', 'moments')
OUT = os.path.join(ROOT, 'firmware', 'neddy_device', 'neddy_moments.h')

# name, source, start s, end s, frames a second (of the source's time), height on the watch (px), JPEG quality. 12 a second is
# animation "on twos", as hand-drawn films are; the watch moves him and his smoke on every screen frame, so the motion is smoother.
# The heights are even (the AMOLED wants even windows); widths follow the crop's shape and are made even too.
MOMENTS = [
    ('entrance', 'entrance.mp4', 0.0, 4.9, 12, 280, 82),
    ('knock',    'knock.mp4',    0.4, 3.4, 12, 260, 80),
    ('tired',    'tired.mp4',    1.6, 4.0, 12, 230, 80),
    ('tea',      'tea.mp4',      0.0, 4.0, 12, 200, 78),
    ('cheer',    'cheer.mp4',    0.0, 3.9, 12, 240, 78),
]
# The peek: from the art's sheet (paper.png, 1200 x 1600: the sheet spans x 87-1112 and ends at y 1330; his head starts at y 1240),
# rows from 1180 down, scaled so the sheet is PEEK_W wide on the watch.
PEEK_W, PEEK_X0, PEEK_X1, PEEK_Y0 = 320, 87, 1113, 1180
FADE = 8

def video_frames(path, t0, t1, fps):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(t0), '-t', str(t1 - t0), '-i', path, '-vf', f'fps={fps}',
                        os.path.join(d, 'f_%03d.png')], check=True)
        return [np.asarray(Image.open(p).convert('RGB')).astype(np.float32) for p in sorted(glob.glob(os.path.join(d, '*.png')))]

def lit_box(fs, thresh=30):
    lit = np.zeros(fs[0].shape[:2], bool)
    for f in fs: lit |= f.max(axis=2) > thresh
    ys, xs = np.where(lit)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1

def even(v): return int(round(v / 2.0)) * 2

def fade_mask(w, h):
    m = np.ones((h, w), np.float32)
    for i in range(FADE):
        a = (i + 0.5) / FADE
        m[:, i] *= a; m[:, w - 1 - i] *= a; m[i, :] *= a; m[h - 1 - i, :] *= a
    return m[..., None]

def jpeg(a, q):
    a = a.copy(); a[a.max(axis=2) < 16] = 0                   # the AMOLED's true black: no glowing grey box round him
    buf = io.BytesIO()
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).save(buf, 'JPEG', quality=q, subsampling=2, optimize=True, progressive=False)
    return buf.getvalue()

def pale_steam(a):
    """The tea's steam was drawn warm brown, which reads as smoke at the watch's size: above the cup and left of his far side,
    mid-tone pixels that are warm and nearly grey (not his cream, teal, dark visor or orange eyes) become a pale neutral grey."""
    h, w, _ = a.shape
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(axis=2), a.min(axis=2)
    yy, xx = np.mgrid[0:h, 0:w]
    steam = (yy < h * 0.5) & (xx < w * 0.62) & (mx > 22) & (mx < 196) & (r >= g) & (r >= b) & ((mx - mn) < 0.38 * mx + 4)
    steam &= ~((mx < 75) & (xx > w * 0.3))                   # his dark visor stays as it is
    lum = 0.3 * r + 0.59 * g + 0.11 * b
    grey = np.clip(lum * 1.35, 0, 225)
    out = a.copy()
    out[steam, 0] = grey[steam]; out[steam, 1] = grey[steam]; out[steam, 2] = np.clip(grey[steam] + 6, 0, 255)
    return out

def jet_tips(a):
    """Where the two jet flames end in a frame (the watch puffs its smoke from there): the lowest flame pixel in each half, or
    (-1, -1) when that side has no flame. Flame is warm and bright: red high, blue well below it (his cream body is far less
    orange: red minus blue about 40)."""
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    flame = (r > 200) & (g > 100) & (r - b > 90)
    h, w = flame.shape
    flame[: h // 2] = False                                  # flames are below his middle
    out = []
    for x0, x1 in ((0, w // 2), (w // 2, w)):
        ys, xs = np.where(flame[:, x0:x1])
        if len(ys) < 12: out += [-1, -1]; continue
        y = ys.max(); sel = ys >= y - 3
        out += [int(xs[sel].mean()) + x0, int(y)]
    return out

def build(preview=None):
    data, offs, table, jets = bytearray(), [], [], []
    for name, src, t0, t1, fps, height, q in MOMENTS:
        path = os.path.join(ART, src)
        fs = [np.asarray(Image.open(path).convert('RGB')).astype(np.float32)] if src.endswith('.png') else video_frames(path, t0, t1, fps)
        x0, y0, x1, y1 = lit_box(fs)
        pad = 0.03 * (y1 - y0)
        x0, y0, x1, y1 = max(0, x0 - pad), max(0, y0 - pad), min(fs[0].shape[1], x1 + pad), min(fs[0].shape[0], y1 + pad)
        H = even(height); W = even((x1 - x0) * H / (y1 - y0))
        mask = fade_mask(W, H)
        first = len(offs)
        for i, f in enumerate(fs):
            im = Image.fromarray(f.clip(0, 255).astype(np.uint8)).crop((int(x0), int(y0), int(x1), int(y1))).resize((W, H), Image.LANCZOS)
            a = np.asarray(im).astype(np.float32) * mask
            if name == 'tea': a = pale_steam(a)
            offs.append(len(data)); data += jpeg(a, q)
            if name == 'entrance': jets.append(jet_tips(a))
            if preview:
                os.makedirs(os.path.join(preview, name), exist_ok=True)
                Image.open(io.BytesIO(bytes(data[offs[-1]:]))).save(os.path.join(preview, name, f'{i:03d}.png'))
        table.append((name, W, H, fps, first, len(fs)))
        print(f'{name:9s} {len(fs):3d} frames {W}x{H} @ {fps} fps  {(len(data) - offs[first]) / 1024:7.1f} KB')
    offs.append(len(data))
    # The peek, cropped as it is (no fade: its top rows are the sheet and must meet the sheet the watch draws).
    im = Image.open(os.path.join(ART, 'paper.png')).convert('RGB')
    crop = im.crop((PEEK_X0, PEEK_Y0, PEEK_X1, im.height))
    ph = even(crop.height * PEEK_W / crop.width)
    a = np.asarray(crop.resize((PEEK_W, ph), Image.LANCZOS)).astype(np.float32)
    paper = a[2:10, 8:60].reshape(-1, 3).mean(axis=0)
    head = int(np.argmax((a[:, PEEK_W // 2].max(axis=1) < 180) | (np.abs(a[:, PEEK_W // 2] - paper).max(axis=1) > 40)))
    # The sheet's own pixels (above his head, and beside it) take one colour, so no seam shows where the watch's sheet meets it; his
    # cream head, close to the sheet's colour, is left alone.
    near = np.abs(a - paper).max(axis=2) < 14
    yy, xx = np.mgrid[0:ph, 0:PEEK_W]
    near &= (yy < head - 4) | (xx < 50) | (xx >= PEEK_W - 50)
    near |= (np.abs(a - paper).max(axis=2) < 9) & (yy < 64)      # the sheet beside his head too (his cream dome is further off)
    a[near] = paper
    first = len(offs); offs.append(len(data)); data += jpeg(a, 92)
    # The watch's sheet takes the colour the decoded picture really has there (JPEG shifts it a little).
    dec = np.asarray(Image.open(io.BytesIO(bytes(data[offs[first]:]))).convert('RGB')).astype(np.float32)
    paper = dec[2:10, 8:60].reshape(-1, 3).mean(axis=0)
    table.append(('peek', PEEK_W, ph, 1, first, 1))
    if preview: Image.open(io.BytesIO(bytes(data[offs[-1]:]))).save(os.path.join(preview, 'peek.png'))
    print(f'peek        1 frame  {PEEK_W}x{ph}  paper {paper.astype(int)}  his head from row {head}  {(len(data) - offs[first]) / 1024:.1f} KB')
    print(f'total {len(data) / 1024:.1f} KB in {len(offs) - 1} frames')
    r, g, b = (int(v) for v in paper)
    with open(OUT, 'w') as o:
        o.write('// Neddy\'s moments (the entrance, the knock, tired, tea, the cheer, the paper): baseline JPEG frames. Made by firmware/tools/make_moments.py\n')
        o.write('// from firmware/art/moments; do not edit.\n#pragma once\n#include <stdint.h>\n')
        o.write(f'#define MO_COUNT {len(table)}\n')
        o.write('enum { ' + ', '.join(f'MO_{n.upper()}' for n, *_ in table) + ' };\n')
        o.write(f'#define MO_PAPER_565 0x{((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3):04X}   // the sheet\'s colour (rgb {r}, {g}, {b})\n')
        o.write(f'#define MO_PEEK_HEAD {head}   // the peek\'s first row with his head in the middle: anything drawn on the sheet stays above\n')
        o.write('struct MoClip { const char *name; uint16_t w, h, fps, first, count; };\n')
        o.write('static const MoClip MO_CLIPS[MO_COUNT] = {\n' + ''.join(f'  {{ "{n}", {w}, {h}, {fp}, {a}, {c} }},\n' for n, w, h, fp, a, c in table) + '};\n')
        o.write('// The entrance\'s two jet flame tips in each frame (x, y in the frame; -1 when that jet is off): smoke puffs from there.\n')
        o.write(f'static const int16_t MO_JETS[{len(jets)}][4] = {{\n')
        for i in range(0, len(jets), 6): o.write('  ' + ', '.join('{ ' + ', '.join(str(v) for v in j) + ' }' for j in jets[i:i + 6]) + ',\n')
        o.write('};\n')
        o.write(f'static const uint32_t MO_OFF[{len(offs)}] = {{\n')
        for i in range(0, len(offs), 12): o.write('  ' + ', '.join(str(v) for v in offs[i:i + 12]) + ',\n')
        o.write('};\n')
        o.write(f'static const uint8_t MO_DATA[{len(data)}] = {{\n')
        for i in range(0, len(data), 32): o.write('  ' + ','.join(str(v) for v in data[i:i + 32]) + ',\n')
        o.write('};\n')
    print('wrote', OUT, f'({os.path.getsize(OUT) / 1e6:.1f} MB of source)')

if __name__ == '__main__':
    build(sys.argv[sys.argv.index('--preview') + 1] if '--preview' in sys.argv else None)
