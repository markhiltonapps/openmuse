#!/usr/bin/env python3
"""
The Help guide's picture of the watch's own screens (topic "watch-screens"), made from the firmware's real drawing code.

  1. Build and run the screen test for the round screen (it draws exactly what the watch draws):
       g++ -O2 -std=c++17 -DNEDDY_ROUND=1 -I firmware/neddy_device firmware/tools/ui_sim.cpp -o /tmp/ui_sim && /tmp/ui_sim /tmp/frames
  2. Then, from the repo root (needs Pillow):
       python3 firmware/tools/watch_help_shot.py /tmp/frames
  It writes apps/mobile/public/help/shots/watch-screens-{light,dark}.webp (720 px wide) with the numbered marks the steps
  point at: 1 the launcher, 2 Record, 3 Settings, 4 Info, 5 the face picker, 6 the Neddy face, 7 Info's Actions page
  (RESTART, TURN OFF), 8 what Screen off says before it goes dark. Check apps/mobile/src/help-shots.ts has its size (printed below).
  With "wifi" after the folder (python3 firmware/tools/watch_help_shot.py /tmp/frames wifi) it makes watch-wifi-{light,dark}.webp
  instead (topic "watch-wifi"), 2x2: 1 Info's Wi-Fi page with Add Wi-Fi, 2 the Add a Wi-Fi code, 3 the No Wi-Fi screen, 4 Saved on the watch.
  With "phone" it makes watch-phone-{light,dark}.webp, 2x2: 1 Info's Phone page with no phone linked (it points to the Neddy app), 2 the
  Phone page once the watch talks through the phone, 3 Settings > Phone only switched on, 4 the screen while Phone only waits for the
  phone. (Since 2026-12-08 the Help topic "watch-phone" uses the Neddy app's picture from scripts/help-shots.mjs instead; this one is
  kept for reference and would overwrite it.)
  With "notices" it makes watch-notices-{light,dark}.webp (topic "watch-notices"): 1 a notice that can't wait, 2 an ordinary one, on
  Neddy's sheet of paper. With "moments" it makes watch-moments-{light,dark}.webp (topic "watch-moments"), three rows of three: 1 the
  entrance, 2 the goodbye (Turn off), 3 a knock on the glass, 4 the low battery, 5 plugged in (his tea), 6 full (his cheer), 7 a new
  notice's sheet rising (after his knocks), 8 the notice on it, 9 Settings > Demo. Both
  need the frames of the scenes build (-DSIM_SCENES, linking neddy_jpg.c: see ui_sim.cpp).
  With "tour" it makes watch-tour-{light,dark}.webp (topic "watch-tour"), 2x2 from the scenes build: 1 the hello, 2 hold the small
  button and say hi, 3 press the big button, 4 We did it!
  With "alarms" it makes watch-alarms-{light,dark}.webp (topic "alarms"), from the plain round build: 1 an alarm ringing, 2 HOLD TO STOP
  half held.
  With "gadgets" it makes watch-gadgets-{light,dark}.webp (topic "watch-gadgets") from the gadget test's round frames
  (firmware/tools/gadget_test.cpp, built with -DNEDDY_ROUND=1 and run with a folder): 1 the menu's sparkle icon, 2 the Gadgets list,
  3 a gadget playing, 4 the Magic 8-Ball's answer.
"""
import os, sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'apps', 'mobile', 'public', 'help', 'shots')
FRAMES = sys.argv[1] if len(sys.argv) > 1 else '/tmp/frames'
KIND = sys.argv[2] if len(sys.argv) > 2 else ''
WIFI = KIND == 'wifi'
NOTICES = KIND == 'notices'
MOMENTS = KIND == 'moments'
TOUR = KIND == 'tour'
ALARMS = KIND == 'alarms'
GADGETS = KIND == 'gadgets'
SCREENS = (['launcher-round', 'list-round', 'playing-round', 'eightball-ui-round'] if GADGETS else
           ['t1_hello', 't2_talk', 't4_menu', 't6_bye'] if TOUR else
           ['al1_ringing', 'al2_holding'] if ALARMS else
           ['n_notice_paper', 'n_notice_paper_short'] if NOTICES else
           ['e_entrance_1500', 'g_goodbye_2850', 'b_battery_1110', 'b_battery_6400', 'c_tea_1700', 'c_full_1200', 'n_notice_intro_2120', 'n_notice_paper', 'p11_setting'] if MOMENTS else
           ['q2_info', 'w6_add_join', 's6b_no_wifi', 's6e_rec_saved'] if WIFI else
           ['q3d_info_phone_none', 'q3b_info_phone_linked', 'p_phone_only_on', 's6e_phone_only_waiting'] if KIND == 'phone' else
           ['m1_launcher', 'n2_record_2', 'p0_setting', 'q0_info', 'p1_face_picker', 'f3b_neddy_1010', 'q3a_actions', 'q4_screen_off_notice'])   # the numbers, in order
NAME = 'watch-gadgets' if GADGETS else 'watch-alarms' if ALARMS else 'watch-tour' if TOUR else 'watch-moments' if MOMENTS else 'watch-notices' if NOTICES else 'watch-wifi' if WIFI else 'watch-phone' if KIND == 'phone' else 'watch-screens'
BLUE = (20, 115, 200)                                               # the marks' blue (scripts/help-shots.mjs)
W, GAP, PAD = 720, 20, 20
COLS = 3 if MOMENTS else 2
CELL = (W - 2 * PAD - (COLS - 1) * GAP) // COLS

def font(size):
    for f in ('/usr/share/fonts/opentype/inter/Inter-SemiBold.otf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()

def make(dark):
    bg = (18, 24, 32) if dark else (238, 240, 243)
    case = (150, 156, 162) if dark else (178, 182, 188)
    rows = (len(SCREENS) + COLS - 1) // COLS
    H = PAD * 2 + rows * CELL + (rows - 1) * GAP
    img = Image.new('RGB', (W, H), bg)
    d = ImageDraw.Draw(img)
    for i, name in enumerate(SCREENS):
        shot = Image.open(os.path.join(FRAMES, name + '.ppm')).convert('RGB').resize((CELL - 16, CELL - 16), Image.LANCZOS)
        col, row = i % COLS, i // COLS
        x = PAD + col * (CELL + GAP) + (W - 2 * PAD - COLS * CELL - (COLS - 1) * GAP) // 2
        y = PAD + row * (CELL + GAP)
        d.ellipse((x, y, x + CELL - 1, y + CELL - 1), fill=case)            # the watch's metal rim
        mask = Image.new('L', shot.size, 0)
        ImageDraw.Draw(mask).ellipse((0, 0, shot.width - 1, shot.height - 1), fill=255)
        img.paste(shot, (x + 8, y + 8), mask)
        r = 22 if CELL > 300 else 18
        cx, cy = x + r + 8, y + r + 8                                       # the number, on the rim at the top left
        d.ellipse((cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3), fill=(255, 255, 255))
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=BLUE)
        f = font(26 if r > 20 else 22)
        t = str(i + 1)
        tw, th = d.textbbox((0, 0), t, font=f)[2:]
        d.text((cx - tw / 2, cy - th / 2 - 3), t, font=f, fill=(255, 255, 255))
    return img

for dark in (False, True):
    img = make(dark)
    path = os.path.join(OUT, '%s-%s.webp' % (NAME, 'dark' if dark else 'light'))
    img.save(path, 'WEBP', quality=88)
    print(path, img.size)
