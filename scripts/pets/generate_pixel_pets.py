"""Generate the Field Companion pixel-art pet pack.

Run from the repository root:
    python3 scripts/pets/generate_pixel_pets.py

Outputs:
  - shared/pet/palette.json: one strict 48-color sprite palette with hue-shifted ramps.
  - shared/pet/packs/<species>/pixel/spritesheet.png + manifest.json
    Every coat x outfit x frame is included in one native-resolution atlas per species.
  - docs/ux/references/pixel-pets/: contact sheets and animated GIF previews.

The generator follows one grid (72x72 cells, 64px character area + safety margin), one palette, one top-left light, selective
outlines, and frame-by-frame motion. No antialiasing or runtime rotation/scaling is used.
"""

from __future__ import annotations

import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
PACKS_DIR = ROOT / 'shared' / 'pet' / 'packs'
PALETTE_PATH = ROOT / 'shared' / 'pet' / 'palette.json'
RIGS_PATH = ROOT / 'shared' / 'pet' / 'rigs.json'
PREVIEW_DIR = ROOT / 'docs' / 'ux' / 'references' / 'pixel-pets'
PREVIEW_BG = '#f6f1e8'

from PIL import Image, ImageDraw

PALETTE = {
    'ink0': '#241923', 'ink1': '#3c2834', 'ink2': '#5d3d4a',
    'white': '#fff8e6',
    'cream0': '#a88462', 'cream1': '#d7b78c', 'cream2': '#f1d8ae', 'cream3': '#fff0cf',
    'ember0': '#6f2e26', 'ember1': '#a9482b', 'ember2': '#d46a30', 'ember3': '#eda052',
    'marigold0': '#6f4a1d', 'marigold1': '#a66c1f', 'marigold2': '#d89c35', 'marigold3': '#f2c76a',
    'fern0': '#234a3a', 'fern1': '#34704e', 'fern2': '#5a9a5e', 'fern3': '#8bc47a',
    'harbor0': '#1f4157', 'harbor1': '#2e6b82', 'harbor2': '#4c9bb0', 'harbor3': '#83c5d4',
    'dusk0': '#3d2c4f', 'dusk1': '#62457a', 'dusk2': '#8e6a9f', 'dusk3': '#b99ac4',
    'cedar0': '#4b2d2a', 'cedar1': '#744532', 'cedar2': '#a36544', 'cedar3': '#c98d63',
    'stone0': '#3b3a48', 'stone1': '#5d5c6d', 'stone2': '#838394', 'stone3': '#b0afbd',
    'teal0': '#174a4e', 'teal1': '#23716f', 'teal2': '#4c9d92',
    'rust0': '#6e2d28', 'rust1': '#a84b37', 'rust2': '#d57958',
    'berry0': '#8f3e59', 'berry1': '#d58595',
    'saffron0': '#7b4a12', 'saffron1': '#b77820', 'saffron2': '#e2aa4a',
    'gold_hi': '#ffd77a',
}
assert len(PALETTE) == 48, len(PALETTE)

W = H = 72  # 64px character + 4px safety margin on every side

DEFAULT_RIGS = {
    'fox': {'width': 0.84, 'height': 1.0, 'stance': 1.0, 'head': 1.0},
    'kaiju': {'width': 0.88, 'height': 1.0, 'stance': 1.0, 'head': 1.0},
    'cat': {'width': 0.82, 'height': 1.0, 'stance': 1.0, 'head': 1.0},
    'dog': {'width': 0.84, 'height': 1.0, 'stance': 1.0, 'head': 1.0},
    'bison': {'width': 0.88, 'height': 1.0, 'stance': 1.0, 'head': 1.0},
}

RIG_BOUNDS = {
    'width': (0.68, 1.12),
    'height': (0.92, 1.05),
    'stance': (0.65, 1.35),
    'head': (0.82, 1.18),
}

def sanitize_rig(value, fallback=None):
    base = dict(fallback or {'width': 1.0, 'height': 1.0, 'stance': 1.0, 'head': 1.0})
    if isinstance(value, dict):
        for key, (low, high) in RIG_BOUNDS.items():
            raw = value.get(key)
            if isinstance(raw, (int, float)) and not isinstance(raw, bool):
                base[key] = round(max(low, min(high, float(raw))), 3)
    return base

def load_rigs():
    rigs = {species: dict(values) for species, values in DEFAULT_RIGS.items()}
    if RIGS_PATH.exists():
        try:
            data = json.loads(RIGS_PATH.read_text())
            raw_species = data.get('species', {}) if isinstance(data, dict) else {}
            for species in rigs:
                if species in raw_species:
                    rigs[species] = sanitize_rig(raw_species[species], rigs[species])
        except (OSError, ValueError, TypeError):
            pass
    return rigs

RIGS = load_rigs()

class Sprite:
    def __init__(self, rig=None):
        self.grid = [[None]*W for _ in range(H)]
        self.ox = 4
        self.oy = 4
        self.rig = sanitize_rig(rig or DEFAULT_RIGS['fox'])
    def transform(self, x, y):
        width = self.rig['width']
        height = self.rig['height']
        stance = self.rig['stance']
        head = self.rig['head']
        cx = 32.0
        baseline = 60.0
        xx = cx + (x - cx) * width
        yy = baseline + (y - baseline) * height
        if stance != 1.0:
            t = max(0.0, min(1.0, (y - 44.0) / 10.0))
            xx = cx + (xx - cx) * (1.0 + (stance - 1.0) * t)
        if head != 1.0:
            t = max(0.0, min(1.0, (31.0 - y) / 12.0))
            xx = cx + (xx - cx) * (1.0 + (head - 1.0) * t)
        return int(round(xx)) + self.ox, int(round(yy)) + self.oy
    def set_raw(self, x, y, slot):
        if 0 <= x < W and 0 <= y < H:
            self.grid[y][x] = slot
    def set(self, x, y, slot):
        tx, ty = self.transform(x, y)
        self.set_raw(tx, ty, slot)
    def get(self, x, y):
        tx, ty = self.transform(x, y)
        if 0 <= tx < W and 0 <= ty < H:
            return self.grid[ty][tx]
        return None
    def _transform_bbox(self, coords):
        x0, y0, x1, y1 = coords[:4]
        ym = (y0 + y1) / 2.0
        xm = (x0 + x1) / 2.0
        xa, _ = self.transform(x0, ym)
        xb, _ = self.transform(x1, ym)
        _, ya = self.transform(xm, y0)
        _, yb = self.transform(xm, y1)
        return (min(xa, xb), min(ya, yb), max(xa, xb), max(ya, yb))
    def _mask(self, kind, coords):
        m = Image.new('L', (W,H), 0)
        d = ImageDraw.Draw(m)
        if kind == 'poly':
            pts = [self.transform(x, y) for x, y in coords]
            d.polygon(pts, fill=255)
        elif kind == 'ellipse':
            d.ellipse(self._transform_bbox(coords), fill=255)
        elif kind == 'rrect':
            x0, y0, x1, y1 = self._transform_bbox(coords)
            radius = max(1, int(round((coords[4] if len(coords) > 4 else 2) * self.rig['width'])))
            d.rounded_rectangle((x0, y0, x1, y1), radius=radius, fill=255)
        return m
    def shape(self, kind, coords, fill, outline='selective', outline_slots=('ink2','ink0')):
        m = self._mask(kind, coords)
        bbox = m.getbbox()
        if not bbox:
            return
        px = m.load()
        x0, y0, x1, y1 = bbox
        if outline != 'none':
            # boundary ring one pixel outside the shape, limited to its bbox
            for y in range(max(0, y0 - 1), min(H, y1 + 1)):
                for x in range(max(0, x0 - 1), min(W, x1 + 1)):
                    if px[x, y]:
                        continue
                    inside = []
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < W and 0 <= ny < H and px[nx, ny]:
                            inside.append((dx, dy))
                    if inside:
                        if outline == 'dark':
                            slot = outline_slots[1]
                        else:
                            score = sum(dx + dy for dx, dy in inside)
                            slot = outline_slots[0] if score >= 0 else outline_slots[1]
                        self.set_raw(x, y, slot)
        for y in range(y0, y1):
            for x in range(x0, x1):
                if px[x, y]:
                    self.set_raw(x, y, fill)
    def poly(self, points, fill, outline='selective', outline_slots=('ink2','ink0')):
        self.shape('poly', points, fill, outline, outline_slots)
    def ellipse(self, bbox, fill, outline='selective', outline_slots=('ink2','ink0')):
        self.shape('ellipse', bbox, fill, outline, outline_slots)
    def detail_poly(self, points, fill):
        m = self._mask('poly', points)
        bbox = m.getbbox()
        if not bbox:
            return
        px = m.load()
        x0, y0, x1, y1 = bbox
        for y in range(y0, y1):
            for x in range(x0, x1):
                if px[x, y]:
                    self.set_raw(x, y, fill)
    def detail_rect(self, x0,y0,x1,y1,fill):
        pts = [(x0, y0), (x1 + 1, y0), (x1 + 1, y1 + 1), (x0, y1 + 1)]
        m = self._mask('poly', pts)
        bbox = m.getbbox()
        if not bbox:
            return
        px = m.load()
        bx0, by0, bx1, by1 = bbox
        for y in range(by0, by1):
            for x in range(bx0, bx1):
                if px[x, y]:
                    self.set_raw(x, y, fill)
    def detail_ellipse(self, bbox, fill):
        self.shape('ellipse', bbox, fill, 'none')
    def line(self, points, slot):
        pts = [self.transform(x, y) for x, y in points]
        for (x0,y0),(x1,y1) in zip(pts, pts[1:]):
            dx=abs(x1-x0); sx=1 if x0<x1 else -1
            dy=-abs(y1-y0); sy=1 if y0<y1 else -1
            err=dx+dy; x,y=x0,y0
            while True:
                self.set_raw(x,y,slot)
                if x==x1 and y==y1: break
                e2=2*err
                if e2>=dy: err+=dy; x+=sx
                if e2<=dx: err+=dx; y+=sy
    def to_image(self, coat_ramp='ember'):
        ramp = [f'{coat_ramp}{i}' for i in range(4)]
        img = Image.new('RGBA', (W,H), (0,0,0,0))
        px = img.load()
        for y in range(H):
            for x in range(W):
                slot = self.grid[y][x]
                if not slot: continue
                if slot.startswith('coat'):
                    slot = ramp[int(slot[-1])]
                rgb = tuple(int(PALETTE[slot][i:i+2],16) for i in (1,3,5))
                px[x,y] = rgb + (255,)
        return img

def off(points, dx=0, dy=0):
    return [(x+dx, y+dy) for x,y in points]

def draw_tail(s, coat, tip, pose):
    tx, ty = pose.get('tail', (0,0))
    # big fox tail behind on right, curling up
    pts = [(40,47),(45,43),(52,37),(59,33),(61,37),(59,45),(54,51),(47,54),(42,53)]
    pts = off(pts, tx, ty)
    s.poly(pts, 'coat2')
    # cream tip polygon
    tip_pts = off([(54,37),(59,33),(61,37),(59,42),(56,43),(52,41)], tx, ty)
    s.detail_poly(tip_pts, 'cream2')
    s.detail_poly(off([(57,36),(59,35),(60,37),(58,40)],tx,ty), 'cream3')
    # shadow underside
    s.detail_poly(off([(45,49),(52,53),(57,49),(55,45),(49,48)],tx,ty), 'coat1')
    # highlight top
    s.detail_poly(off([(45,45),(51,40),(55,37),(53,42),(48,46)],tx,ty), 'coat3')

def draw_fox(s, pose, outfit='bandana'):
    jx, jy = pose.get('jump', (0,0))
    body = (jx + pose.get('body',(0,0))[0], jy + pose.get('body',(0,0))[1])
    hx, hy = pose.get('head',(0,0))
    head = (body[0]+hx, body[1]+hy)
    blink = pose.get('blink', False)
    # Tail behind
    draw_tail(s, 'coat', 'cream', {'tail': (body[0]+pose.get('tail',(0,0))[0], body[1]+pose.get('tail',(0,0))[1])})

    # Legs / feet
    leg_l_x = pose.get('leg_l_x', 0) + jx
    leg_r_x = pose.get('leg_r_x', 0) + jx
    foot_y = jy + pose.get('foot_y', 0)
    # left leg
    s.poly(off([(25,45),(31,45),(31,56),(30,60),(24,60),(23,56)], leg_l_x, foot_y), 'coat2')
    s.detail_rect(24+leg_l_x, 53+foot_y, 30+leg_l_x, 60+foot_y, 'coat1')
    s.detail_rect(24+leg_l_x, 58+foot_y, 30+leg_l_x, 60+foot_y, 'coat0')
    s.detail_rect(24+leg_l_x, 55+foot_y, 30+leg_l_x, 56+foot_y, 'coat0')
    # right leg
    s.poly(off([(33,45),(39,45),(40,56),(39,60),(33,60),(32,56)], leg_r_x, foot_y), 'coat2')
    s.detail_rect(33+leg_r_x, 53+foot_y, 39+leg_r_x, 60+foot_y, 'coat1')
    s.detail_rect(33+leg_r_x, 58+foot_y, 39+leg_r_x, 60+foot_y, 'coat0')
    s.detail_rect(33+leg_r_x, 55+foot_y, 39+leg_r_x, 56+foot_y, 'coat0')

    # Torso
    torso = off([(23,29),(41,29),(43,35),(42,43),(39,48),(25,48),(21,43),(21,34)], body[0], body[1])
    s.poly(torso, 'coat2')
    # torso shading / highlight
    s.detail_poly(off([(28,31),(36,31),(39,37),(38,45),(34,48),(30,48),(27,43),(26,36)], body[0], body[1]), 'cream2')
    s.detail_poly(off([(29,32),(34,32),(36,36),(34,41),(29,40)], body[0], body[1]), 'cream3')
    s.detail_poly(off([(22,36),(25,33),(26,42),(24,46),(22,42)], body[0], body[1]), 'coat3')
    s.detail_poly(off([(38,35),(42,36),(41,43),(38,47),(37,44)], body[0], body[1]), 'coat1')
    s.detail_poly(off([(25,46),(38,46),(39,48),(25,48)], body[0], body[1]), 'coat1')

    # Neck outfit under head
    if outfit == 'bandana':
        bx, by = body[0], body[1]
        s.poly(off([(20,29),(44,29),(32,37)], bx, by), 'teal1')
        s.detail_poly(off([(24,30),(31,30),(27,34)], bx, by), 'teal2')
        s.detail_poly(off([(33,34),(39,31),(32,37)], bx, by), 'teal0')
        s.line(off([(21,29),(26,36),(32,37)], bx, by), 'ink1')
        s.line(off([(32,37),(38,35),(44,29)], bx, by), 'ink1')
        s.detail_rect(32+bx, 31+by, 34+bx, 33+by, 'gold_hi')
    elif outfit == 'scarf':
        bx, by = body[0], body[1]
        s.poly(off([(20,29),(43,29),(44,33),(21,34)], bx, by), 'rust1')
        s.detail_poly(off([(21,30),(42,30),(42,32),(22,32)], bx, by), 'rust2')
        s.poly(off([(35,32),(41,32),(43,42),(38,44),(35,39)], bx, by), 'rust1')
        s.detail_rect(37+bx, 36+by, 42+bx, 37+by, 'cream2')
        s.detail_rect(38+bx, 40+by, 42+bx, 41+by, 'rust0')
    elif outfit == 'beanie':
        pass

    # Arms
    arm_l = pose.get('arm_l', 'side')
    arm_r = pose.get('arm_r', 'side')
    # left arm (viewer left)
    if arm_l == 'hip':
        s.poly(off([(22,32),(19,36),(18,41),(22,43),(24,40),(23,36)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(20,36),(22,34),(23,39),(21,41)], body[0], body[1]), 'coat3')
        s.detail_ellipse((19+body[0], 40+body[1], 24+body[0], 44+body[1]), 'coat1')
    elif arm_l == 'up':
        s.poly(off([(23,31),(18,27),(16,22),(20,20),(23,25),(26,28)], body[0], body[1]), 'coat2')
        s.poly(off([(16,22),(18,18),(21,19),(21,22)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(17,21),(19,21),(19,24),(17,24)], body[0], body[1]), 'coat1')
    elif arm_l == 'out':
        s.poly(off([(22,31),(15,34),(10,31),(11,28),(16,30),(22,28)], body[0], body[1]), 'coat2')
        s.detail_ellipse((8+body[0], 28+body[1], 13+body[0], 32+body[1]), 'coat2')
    else:
        s.poly(off([(22,31),(18,36),(18,44),(22,45),(23,40),(24,34)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(20,35),(22,33),(22,42),(20,43)], body[0], body[1]), 'coat3')
        s.detail_poly(off([(18,40),(22,41),(22,45),(19,44)], body[0], body[1]), 'coat1')

    # right arm (viewer right)
    if arm_r == 'up':
        s.poly(off([(41,31),(46,27),(48,21),(44,18),(41,24),(39,28)], body[0], body[1]), 'coat2')
        s.poly(off([(48,20),(46,15),(43,15),(43,18),(45,20)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(45,18),(47,19),(46,22),(44,21)], body[0], body[1]), 'coat3')
        s.detail_poly(off([(42,28),(45,26),(46,29),(43,31)], body[0], body[1]), 'coat1')
    elif arm_r == 'out':
        s.poly(off([(42,31),(49,33),(54,30),(53,27),(48,29),(42,28)], body[0], body[1]), 'coat2')
        s.detail_ellipse((53+body[0], 27+body[1], 58+body[0], 31+body[1]), 'coat2')
    elif arm_r == 'up2':
        s.poly(off([(41,31),(47,28),(50,22),(46,19),(42,25),(39,28)], body[0], body[1]), 'coat2')
        s.poly(off([(50,21),(51,16),(48,15),(46,18)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(48,18),(50,19),(49,22),(47,21)], body[0], body[1]), 'coat3')
    else:
        s.poly(off([(41,31),(45,36),(45,44),(41,45),(40,40),(39,34)], body[0], body[1]), 'coat2')
        s.detail_poly(off([(43,34),(45,36),(44,42),(42,43)], body[0], body[1]), 'coat3')
        s.detail_poly(off([(41,41),(45,42),(44,45),(41,45)], body[0], body[1]), 'coat1')

    # Head ears
    ear_l = off([(24,15),(19,4),(29,10)], head[0], head[1])
    ear_r = off([(40,15),(45,4),(35,10)], head[0], head[1])
    s.poly(ear_l, 'coat2')
    s.detail_poly(off([(23,12),(21,6),(26,10)], head[0], head[1]), 'ink2')
    s.detail_poly(off([(24,11),(22,7),(25,10)], head[0], head[1]), 'berry1')
    s.poly(ear_r, 'coat2')
    s.detail_poly(off([(41,12),(43,6),(38,10)], head[0], head[1]), 'ink2')
    s.detail_poly(off([(40,11),(42,7),(39,10)], head[0], head[1]), 'berry1')
    # Head base
    s.ellipse((21+head[0], 11+head[1], 43+head[0], 28+head[1]), 'coat2')
    # cheek tufts
    s.detail_poly(off([(21,19),(17,21),(21,23),(23,22)], head[0], head[1]), 'coat2')
    s.detail_poly(off([(43,19),(47,21),(43,23),(41,22)], head[0], head[1]), 'coat2')
    # muzzle cream
    s.detail_ellipse((24+head[0], 19+head[1], 40+head[0], 28+head[1]), 'cream2')
    s.detail_ellipse((33+head[0], 22+head[1], 40+head[0], 28+head[1]), 'cream1')
    s.detail_ellipse((26+head[0], 20+head[1], 35+head[0], 26+head[1]), 'cream3')
    # forehead highlight
    s.detail_poly(off([(25,15),(29,13),(32,13),(28,17),(24,18)], head[0], head[1]), 'coat3')
    # cheek shadow
    s.detail_poly(off([(37,25),(41,22),(41,25),(37,27)], head[0], head[1]), 'coat1')
    # Eyes
    if blink:
        s.detail_rect(26+head[0], 18+head[1], 28+head[0], 18+head[1], 'ink0')
        s.detail_rect(36+head[0], 18+head[1], 38+head[0], 18+head[1], 'ink0')
    else:
        s.detail_rect(26+head[0], 16+head[1], 28+head[0], 19+head[1], 'ink0')
        s.detail_rect(36+head[0], 16+head[1], 38+head[0], 19+head[1], 'ink0')
        s.detail_rect(26+head[0], 16+head[1], 26+head[0], 16+head[1], 'white')
        s.detail_rect(36+head[0], 16+head[1], 36+head[0], 16+head[1], 'white')
        s.detail_rect(27+head[0], 19+head[1], 28+head[0], 19+head[1], 'ember0')
        s.detail_rect(37+head[0], 19+head[1], 38+head[0], 19+head[1], 'ember0')
    # brows / expression
    s.line(off([(25,14),(29,14)], head[0], head[1]), 'ink1')
    s.line(off([(35,14),(39,15)], head[0], head[1]), 'ink1')
    # nose and smile
    s.detail_rect(31+head[0], 21+head[1], 33+head[0], 22+head[1], 'ink0')
    s.line(off([(32,23),(32,24)], head[0], head[1]), 'ink0')
    s.line(off([(29,24),(31,25),(32,24),(34,25),(36,23)], head[0], head[1]), 'ink0')
    # head outline? ellipses already, add jaw shadow
    s.detail_poly(off([(29,27),(35,27),(38,25),(33,28),(27,27)], head[0], head[1]), 'ink1')

    # Headwear over head
    if outfit == 'beanie':
        hx0, hy0 = head[0], head[1]
        s.poly(off([(22,13),(23,8),(27,4),(32,3),(37,4),(41,8),(42,13)], hx0, hy0), 'saffron2')
        s.detail_poly(off([(24,10),(27,6),(31,5),(29,9),(25,12)], hx0, hy0), 'gold_hi')
        s.detail_poly(off([(36,6),(40,9),(41,12),(37,12),(34,8)], hx0, hy0), 'saffron1')
        s.poly(off([(21,12),(43,12),(43,15),(21,15)], hx0, hy0), 'saffron1')
        s.detail_rect(22+hx0, 12+hy0, 42+hx0, 12+hy0, 'saffron2')
        s.detail_ellipse((30+hx0, 1+hy0, 34+hx0, 5+hy0), 'cream2')
        s.detail_rect(31+hx0, 1+hy0, 32+hx0, 1+hy0, 'cream3')


def draw_kaiju(s, pose, outfit='none'):
    jx, jy = pose.get('jump', (0,0))
    body = (jx + pose.get('body',(0,0))[0], jy + pose.get('body',(0,0))[1])
    hx, hy = pose.get('head',(0,0))
    head = (body[0]+hx, body[1]+hy)
    tail_off = pose.get('tail',(0,0))
    blink = pose.get('blink', False)
    tx, ty = body[0]+tail_off[0], body[1]+tail_off[1]

    # Tail behind, thick with plates
    tail_pts = off([(43,47),(50,48),(56,50),(61,54),(58,58),(50,57),(44,54),(40,52)], tx, ty)
    s.poly(tail_pts, 'coat2')
    s.detail_poly(off([(47,53),(54,55),(59,58),(53,58),(46,55)], tx, ty), 'coat1')
    s.detail_poly(off([(45,49),(52,50),(56,52),(52,53),(45,52)], tx, ty), 'coat3')
    # tail plates
    s.poly(off([(47,45),(50,48),(46,49)], tx, ty), 'coat1')
    s.poly(off([(53,46),(56,49),(52,50)], tx, ty), 'coat3')
    s.poly(off([(58,49),(61,52),(57,53)], tx, ty), 'coat1')

    # Back plates behind shoulders/head
    for pts in [
        [(16,30),(9,25),(18,23)],
        [(18,22),(13,14),(23,18)],
        [(24,17),(24,9),(30,16)],
        [(34,15),(38,8),(40,17)],
        [(43,18),(50,13),(48,23)],
        [(47,23),(56,21),(50,29)],
    ]:
        s.poly(off(pts, body[0], body[1]), 'coat1')
    # highlight tips on plates
    s.detail_poly(off([(12,15),(16,18),(15,20)], body[0], body[1]), 'coat3')
    s.detail_poly(off([(25,10),(27,15),(25,16)], body[0], body[1]), 'coat3')
    s.detail_poly(off([(46,15),(43,18),(45,19)], body[0], body[1]), 'coat3')

    # Legs and feet
    leg_l_x = jx + pose.get('leg_l_x', 0)
    leg_r_x = jx + pose.get('leg_r_x', 0)
    foot_y = jy + pose.get('foot_y', 0)
    # left leg
    s.poly(off([(17,44),(29,44),(29,55),(28,59),(17,59),(15,55)], leg_l_x, foot_y), 'coat2')
    s.detail_poly(off([(17,45),(22,45),(21,55),(18,56)], leg_l_x, foot_y), 'coat3')
    s.detail_poly(off([(25,48),(29,48),(28,57),(24,59)], leg_l_x, foot_y), 'coat1')
    # feet claws left
    s.poly(off([(14,56),(29,56),(31,60),(14,60)], leg_l_x, foot_y), 'coat2')
    s.detail_rect(16+leg_l_x, 58+foot_y, 18+leg_l_x, 59+foot_y, 'cream2')
    s.detail_rect(21+leg_l_x, 58+foot_y, 23+leg_l_x, 59+foot_y, 'cream2')
    s.detail_rect(26+leg_l_x, 58+foot_y, 28+leg_l_x, 59+foot_y, 'cream2')
    # right leg
    s.poly(off([(35,44),(47,44),(49,55),(48,59),(37,59),(35,55)], leg_r_x, foot_y), 'coat2')
    s.detail_poly(off([(36,45),(40,45),(39,55),(37,56)], leg_r_x, foot_y), 'coat3')
    s.detail_poly(off([(43,48),(47,48),(47,57),(43,59)], leg_r_x, foot_y), 'coat1')
    # foot claws right
    s.poly(off([(35,56),(50,56),(50,60),(33,60)], leg_r_x, foot_y), 'coat2')
    s.detail_rect(36+leg_r_x, 58+foot_y, 38+leg_r_x, 59+foot_y, 'cream2')
    s.detail_rect(41+leg_r_x, 58+foot_y, 43+leg_r_x, 59+foot_y, 'cream2')
    s.detail_rect(46+leg_r_x, 58+foot_y, 48+leg_r_x, 59+foot_y, 'cream2')

    # Torso bulky
    torso = off([(14,29),(50,29),(49,36),(46,44),(43,48),(21,48),(18,44),(15,36)], body[0], body[1])
    s.poly(torso, 'coat2')
    # belly cream segmented
    s.detail_poly(off([(24,31),(40,31),(42,36),(41,45),(38,48),(26,48),(23,44),(22,36)], body[0], body[1]), 'cream2')
    s.detail_poly(off([(25,32),(33,32),(33,36),(25,36)], body[0], body[1]), 'cream3')
    s.detail_poly(off([(32,36),(41,36),(41,39),(32,39)], body[0], body[1]), 'cream3')
    s.detail_poly(off([(28,43),(39,43),(38,47),(27,47)], body[0], body[1]), 'cream1')
    s.line(off([(24,36),(40,36)], body[0], body[1]), 'cream1')
    s.line(off([(25,41),(40,41)], body[0], body[1]), 'cream1')
    s.line(off([(33,32),(33,36)], body[0], body[1]), 'cream1')
    s.line(off([(32,37),(32,41)], body[0], body[1]), 'cream1')
    # torso highlights/shadows
    s.detail_poly(off([(15,31),(20,30),(20,40),(18,44),(15,38)], body[0], body[1]), 'coat3')
    s.detail_poly(off([(46,33),(49,34),(47,43),(43,47),(42,42)], body[0], body[1]), 'coat1')
    s.detail_poly(off([(21,46),(43,46),(42,48),(22,48)], body[0], body[1]), 'coat1')

    # Neck outfit
    bx, by = body[0], body[1]
    if outfit == 'bandana':
        s.poly(off([(15,28),(49,28),(32,37)], bx, by), 'teal1')
        s.detail_poly(off([(19,29),(29,29),(25,33)], bx, by), 'teal2')
        s.detail_poly(off([(37,34),(45,31),(32,37)], bx, by), 'teal0')
        s.line(off([(16,29),(26,36),(32,37)], bx, by), 'ink1')
        s.line(off([(32,37),(40,35),(48,29)], bx, by), 'ink1')
        s.detail_rect(31+bx, 30+by, 33+bx, 32+by, 'gold_hi')
    elif outfit == 'scarf':
        s.poly(off([(15,28),(49,28),(49,34),(16,35)], bx, by), 'rust1')
        s.detail_poly(off([(16,29),(48,29),(48,31),(17,32)], bx, by), 'rust2')
        s.poly(off([(39,33),(47,33),(49,44),(42,46),(39,40)], bx, by), 'rust1')
        s.detail_rect(42+bx, 37+by, 47+bx, 38+by, 'cream2')
        s.detail_rect(43+bx, 41+by, 48+bx, 42+by, 'rust0')

    # Arms bulky
    arm_l = pose.get('arm_l', 'side')
    arm_r = pose.get('arm_r', 'side')
    if arm_l == 'up':
        s.poly(off([(16,31),(9,28),(7,20),(12,18),(16,26),(20,29)], bx, by), 'coat2')
        s.poly(off([(8,19),(8,13),(12,12),(14,17)], bx, by), 'coat2')
        s.detail_poly(off([(9,21),(12,17),(13,25),(11,27)], bx, by), 'coat3')
        s.detail_poly(off([(9,14),(11,14),(11,18),(9,17)], bx, by), 'cream2')
    elif arm_l == 'out':
        s.poly(off([(16,31),(9,34),(4,32),(4,28),(9,29),(16,28)], bx, by), 'coat2')
        s.poly(off([(1,27),(5,25),(7,28),(4,31)], bx, by), 'coat2')
        s.detail_poly(off([(3,28),(5,27),(6,29),(4,30)], bx, by), 'cream2')
    elif arm_l == 'up2':
        s.poly(off([(16,31),(10,29),(10,22),(13,20),(14,26),(19,29)], bx, by), 'coat2')
        s.poly(off([(10,22),(11,16),(15,17),(14,21)], bx, by), 'coat2')
        s.detail_poly(off([(11,23),(13,20),(13,25)], bx, by), 'coat3')
    else:
        s.poly(off([(15,31),(11,36),(11,44),(15,48),(18,45),(17,37),(20,32)], bx, by), 'coat2')
        s.detail_poly(off([(12,36),(14,33),(14,42),(12,43)], bx, by), 'coat3')
        s.detail_poly(off([(12,44),(17,44),(17,48),(14,47)], bx, by), 'coat1')
        s.detail_rect(12+bx, 46+by, 13+bx, 48+by, 'cream2')
        s.detail_rect(15+bx, 46+by, 16+bx, 48+by, 'cream2')
    if arm_r == 'up':
        s.poly(off([(48,31),(55,28),(57,20),(52,18),(48,26),(44,29)], bx, by), 'coat2')
        s.poly(off([(56,19),(56,13),(52,12),(50,17)], bx, by), 'coat2')
        s.detail_poly(off([(54,21),(52,17),(51,25),(53,27)], bx, by), 'coat1')
        s.detail_poly(off([(52,14),(54,14),(54,18),(52,17)], bx, by), 'cream2')
    elif arm_r == 'up2':
        s.poly(off([(48,31),(54,29),(54,22),(51,20),(50,26),(45,29)], bx, by), 'coat2')
        s.poly(off([(54,22),(53,16),(49,17),(50,21)], bx, by), 'coat2')
        s.detail_poly(off([(52,23),(51,20),(51,25)], bx, by), 'coat1')
    elif arm_r == 'out':
        s.poly(off([(48,31),(55,34),(60,32),(60,28),(55,29),(48,28)], bx, by), 'coat2')
        s.poly(off([(59,27),(63,25),(63,29),(59,31)], bx, by), 'coat2')
        s.detail_poly(off([(58,28),(61,27),(61,29),(59,30)], bx, by), 'cream2')
    else:
        s.poly(off([(49,31),(53,36),(53,44),(49,48),(46,45),(47,37),(44,32)], bx, by), 'coat2')
        s.detail_poly(off([(51,36),(52,42),(50,44),(49,38)], bx, by), 'coat1')
        s.detail_poly(off([(48,44),(53,44),(52,48),(49,47)], bx, by), 'coat1')
        s.detail_rect(48+bx, 46+by, 49+bx, 48+by, 'cream2')
        s.detail_rect(51+bx, 46+by, 52+bx, 48+by, 'cream2')

    # Head
    hx0, hy0 = head[0], head[1]
    # head base
    s.ellipse((18+hx0, 11+hy0, 46+hx0, 28+hy0), 'coat2')
    # jaw/snout
    s.poly(off([(20,23),(44,23),(43,28),(38,31),(26,31),(21,28)], hx0, hy0), 'coat2')
    # brow/head highlight
    s.detail_poly(off([(22,15),(28,12),(31,12),(27,16),(23,18)], hx0, hy0), 'coat3')
    s.detail_poly(off([(37,13),(43,16),(43,21),(39,18)], hx0, hy0), 'coat1')
    # snout/muzzle cream
    s.detail_ellipse((22+hx0, 20+hy0, 42+hx0, 29+hy0), 'cream2')
    s.detail_ellipse((25+hx0, 21+hy0, 33+hx0, 26+hy0), 'cream3')
    s.detail_poly(off([(34,26),(41,24),(41,28),(36,29)], hx0, hy0), 'cream1')
    # eyes
    if blink:
        s.detail_rect(25+hx0, 18+hy0, 29+hx0, 18+hy0, 'ink0')
        s.detail_rect(35+hx0, 18+hy0, 39+hx0, 18+hy0, 'ink0')
    else:
        s.detail_rect(25+hx0, 16+hy0, 28+hx0, 19+hy0, 'white')
        s.detail_rect(36+hx0, 16+hy0, 39+hx0, 19+hy0, 'white')
        s.detail_rect(27+hx0, 17+hy0, 28+hx0, 19+hy0, 'ink0')
        s.detail_rect(36+hx0, 17+hy0, 37+hx0, 19+hy0, 'ink0')
        s.detail_rect(27+hx0, 17+hy0, 27+hx0, 17+hy0, 'white')
        s.detail_rect(36+hx0, 17+hy0, 36+hx0, 17+hy0, 'white')
    # brows
    s.line(off([(23,14),(29,15)], hx0, hy0), 'ink1')
    s.line(off([(40,14),(34,15)], hx0, hy0), 'ink1')
    # nostrils + smile
    s.detail_rect(28+hx0, 22+hy0, 29+hx0, 23+hy0, 'ink0')
    s.detail_rect(36+hx0, 22+hy0, 37+hx0, 23+hy0, 'ink0')
    s.line(off([(26,25),(31,27),(34,26),(37,27),(41,24)], hx0, hy0), 'ink0')
    s.detail_rect(29+hx0, 27+hy0, 30+hx0, 28+hy0, 'white')
    s.detail_rect(34+hx0, 27+hy0, 35+hx0, 28+hy0, 'white')
    # cheek shadow
    s.detail_poly(off([(39,21),(44,22),(43,26),(40,25)], hx0, hy0), 'coat1')

    # Headwear
    if outfit == 'beanie':
        s.poly(off([(18,14),(20,7),(26,4),(38,4),(44,7),(46,14)], hx0, hy0), 'saffron2')
        s.detail_poly(off([(21,10),(25,6),(31,5),(28,10),(23,12)], hx0, hy0), 'gold_hi')
        s.detail_poly(off([(38,6),(43,9),(44,13),(39,13),(35,8)], hx0, hy0), 'saffron1')
        s.poly(off([(17,13),(47,13),(47,17),(17,17)], hx0, hy0), 'saffron1')
        s.detail_rect(18+hx0, 13+hy0, 46+hx0, 13+hy0, 'saffron2')
        s.detail_ellipse((30+hx0, 2+hy0, 34+hx0, 6+hy0), 'cream2')
        s.detail_rect(31+hx0, 2+hy0, 32+hx0, 2+hy0, 'cream3')


def draw_cat(s, pose, outfit='none'):
    jx, jy = pose.get('jump', (0,0))
    body = (jx + pose.get('body',(0,0))[0], jy + pose.get('body',(0,0))[1])
    hx, hy = pose.get('head',(0,0))
    head = (body[0]+hx, body[1]+hy)
    tail_off = pose.get('tail',(0,0))
    blink = pose.get('blink', False)
    tx, ty = body[0]+tail_off[0], body[1]+tail_off[1]

    # Tail curving right with stripes
    tail_pts = off([(39,45),(45,47),(52,48),(57,45),(59,39),(57,34),(53,36),(54,41),(51,44),(44,43)], tx, ty)
    s.poly(tail_pts, 'coat2')
    s.detail_poly(off([(48,46),(54,46),(57,43),(55,40),(51,43),(45,44)], tx, ty), 'coat1')
    s.detail_poly(off([(47,47),(53,48),(55,46),(50,45)], tx, ty), 'coat0')
    s.detail_poly(off([(51,42),(54,42),(54,45),(51,45)], tx, ty), 'coat0')
    s.detail_ellipse((54+tx, 33+ty, 59+tx, 38+ty), 'coat2')
    s.detail_poly(off([(56,34),(58,35),(58,37),(56,36)], tx, ty), 'coat3')

    # Legs
    leg_l_x = jx + pose.get('leg_l_x', 0)
    leg_r_x = jx + pose.get('leg_r_x', 0)
    foot_y = jy + pose.get('foot_y', 0)
    s.poly(off([(25,45),(31,45),(31,56),(30,60),(23,60),(23,56)], leg_l_x, foot_y), 'coat2')
    s.detail_poly(off([(25,46),(28,46),(27,55),(24,56)], leg_l_x, foot_y), 'coat3')
    s.detail_poly(off([(29,51),(31,51),(30,58),(28,59)], leg_l_x, foot_y), 'coat1')
    s.poly(off([(23,58),(30,58),(30,60),(23,60)], leg_l_x, foot_y), 'coat3')
    s.detail_rect(24+leg_l_x, 59+foot_y, 25+leg_l_x, 59+foot_y, 'cream2')
    s.detail_rect(27+leg_l_x, 59+foot_y, 28+leg_l_x, 59+foot_y, 'cream2')
    s.poly(off([(33,45),(39,45),(41,56),(41,60),(34,60),(33,56)], leg_r_x, foot_y), 'coat2')
    s.detail_poly(off([(34,46),(37,46),(37,55),(34,56)], leg_r_x, foot_y), 'coat3')
    s.detail_poly(off([(38,50),(40,50),(40,58),(38,59)], leg_r_x, foot_y), 'coat1')
    s.poly(off([(33,58),(41,58),(41,60),(33,60)], leg_r_x, foot_y), 'coat2')
    s.detail_rect(34+leg_r_x, 59+foot_y, 35+leg_r_x, 59+foot_y, 'cream2')
    s.detail_rect(37+leg_r_x, 59+foot_y, 38+leg_r_x, 59+foot_y, 'cream2')

    # Torso slim
    bx, by = body[0], body[1]
    s.poly(off([(24,29),(40,29),(41,35),(40,44),(37,48),(27,48),(24,44),(23,35)], bx, by), 'coat2')
    s.detail_poly(off([(28,31),(36,31),(38,36),(37,44),(34,47),(30,47),(27,43),(26,36)], bx, by), 'cream2')
    s.detail_poly(off([(29,32),(34,32),(35,36),(33,41),(29,40)], bx, by), 'cream3')
    s.detail_poly(off([(24,35),(27,33),(27,42),(25,45)], bx, by), 'coat3')
    s.detail_poly(off([(38,34),(40,36),(39,43),(36,47),(36,42)], bx, by), 'coat1')
    # strips on torso sides
    s.detail_poly(off([(24,38),(26,38),(26,41),(24,41)], bx, by), 'coat0')
    s.detail_poly(off([(37,38),(39,38),(38,44),(36,44)], bx, by), 'coat0')

    # Neck outfit
    if outfit == 'bandana':
        s.poly(off([(22,29),(42,29),(32,37)], bx, by), 'teal1')
        s.detail_poly(off([(25,30),(31,30),(28,33)], bx, by), 'teal2')
        s.detail_poly(off([(34,34),(39,31),(32,37)], bx, by), 'teal0')
        s.line(off([(23,29),(27,35),(32,37)], bx, by), 'ink1')
        s.line(off([(32,37),(37,35),(41,29)], bx, by), 'ink1')
        s.detail_rect(31+bx, 31+by, 33+bx, 33+by, 'gold_hi')
    elif outfit == 'scarf':
        s.poly(off([(22,29),(41,29),(42,33),(23,34)], bx, by), 'rust1')
        s.detail_poly(off([(23,30),(40,30),(40,32),(24,32)], bx, by), 'rust2')
        s.poly(off([(35,32),(40,32),(42,42),(37,44),(35,39)], bx, by), 'rust1')
        s.detail_rect(37+bx, 36+by, 41+bx, 37+by, 'cream2')
        s.detail_rect(38+bx, 40+by, 41+bx, 41+by, 'rust0')

    # Arms (default crossed for cat)
    arm_l = pose.get('arm_l', 'cross')
    arm_r = pose.get('arm_r', 'cross')
    # arms behind/front. Draw shoulders/upper arms
    if arm_l == 'up':
        s.poly(off([(24,31),(19,27),(18,21),(22,20),(24,25),(27,29)], bx, by), 'coat2')
        s.poly(off([(18,21),(19,16),(22,16),(23,20)], bx, by), 'coat2')
        s.detail_poly(off([(19,20),(21,20),(21,23),(19,23)], bx, by), 'cream2')
    elif arm_l == 'out':
        s.poly(off([(24,31),(17,33),(12,31),(13,28),(18,29),(24,28)], bx, by), 'coat2')
        s.poly(off([(10,29),(13,27),(15,30),(12,32)], bx, by), 'coat2')
        s.detail_poly(off([(11,30),(13,29),(13,31)], bx, by), 'cream2')
    elif arm_l == 'cross':
        s.poly(off([(25,32),(20,35),(22,38),(27,37)], bx, by), 'coat2')
        s.detail_poly(off([(22,34),(25,34),(25,36),(22,36)], bx, by), 'coat3')
    else:
        s.poly(off([(24,31),(20,36),(20,43),(24,45),(26,41),(26,35)], bx, by), 'coat2')
        s.detail_poly(off([(21,36),(23,34),(23,42),(21,43)], bx, by), 'coat3')
        s.detail_poly(off([(21,42),(25,42),(24,45),(21,44)], bx, by), 'coat1')
        s.detail_ellipse((20+bx, 42+by, 26+bx, 46+by), 'coat2')
    if arm_r == 'up':
        s.poly(off([(39,31),(46,27),(48,21),(44,19),(41,25),(37,29)], bx, by), 'coat2')
        s.poly(off([(48,20),(47,15),(44,15),(44,19)], bx, by), 'coat2')
        s.detail_poly(off([(45,18),(47,19),(46,22),(44,21)], bx, by), 'coat3')
        s.detail_poly(off([(47,15),(48,16),(47,19)], bx, by), 'cream2')
    elif arm_r == 'up2':
        s.poly(off([(39,31),(47,29),(50,23),(46,20),(42,25),(37,29)], bx, by), 'coat2')
        s.poly(off([(50,22),(51,17),(48,16),(46,19)], bx, by), 'coat2')
        s.detail_poly(off([(48,19),(50,20),(49,23),(47,22)], bx, by), 'coat3')
    elif arm_r == 'out':
        s.poly(off([(39,31),(46,33),(51,31),(50,28),(45,29),(39,28)], bx, by), 'coat2')
        s.poly(off([(52,29),(55,27),(56,30),(53,32)], bx, by), 'coat2')
    elif arm_r == 'cross':
        s.poly(off([(38,33),(33,36),(34,39),(40,38)], bx, by), 'coat2')
        s.detail_poly(off([(36,35),(38,35),(38,37),(36,37)], bx, by), 'coat3')
        # overlapped paws center
        s.detail_ellipse((29+bx, 34+by, 35+bx, 38+by), 'coat3')
        s.detail_rect(31+bx, 37+by, 32+bx, 37+by, 'cream2')
        s.detail_rect(34+bx, 37+by, 35+bx, 37+by, 'cream2')
    else:
        s.poly(off([(39,31),(43,36),(43,43),(39,45),(37,41),(37,35)], bx, by), 'coat2')
        s.detail_poly(off([(41,34),(43,36),(42,42),(40,43)], bx, by), 'coat3')
        s.detail_ellipse((38+bx, 42+by, 44+bx, 46+by), 'coat2')

    # Head ears
    hx0, hy0 = head[0], head[1]
    s.poly(off([(22,16),(18,4),(29,10)], hx0, hy0), 'coat2')
    s.detail_poly(off([(22,13),(20,6),(26,10)], hx0, hy0), 'ink2')
    s.detail_poly(off([(22,12),(21,8),(24,11)], hx0, hy0), 'berry1')
    s.poly(off([(42,16),(46,4),(35,10)], hx0, hy0), 'coat2')
    s.detail_poly(off([(42,13),(44,6),(38,10)], hx0, hy0), 'ink2')
    s.detail_poly(off([(42,12),(43,8),(40,11)], hx0, hy0), 'berry1')
    # Head round
    s.ellipse((20+hx0, 10+hy0, 44+hx0, 28+hy0), 'coat2')
    # stripes on forehead
    s.detail_poly(off([(29,12),(30,17),(31,17),(31,12)], hx0, hy0), 'coat0')
    s.detail_poly(off([(34,12),(34,17),(36,17),(35,12)], hx0, hy0), 'coat0')
    s.detail_poly(off([(24,13),(26,17),(27,16),(26,13)], hx0, hy0), 'coat1')
    s.detail_poly(off([(39,13),(38,17),(40,16),(41,14)], hx0, hy0), 'coat1')
    # cheek fur
    s.detail_poly(off([(20,19),(16,21),(20,23)], hx0, hy0), 'coat3')
    s.detail_poly(off([(44,19),(48,21),(44,23)], hx0, hy0), 'coat1')
    # muzzle
    s.detail_ellipse((25+hx0, 19+hy0, 39+hx0, 27+hy0), 'cream2')
    s.detail_ellipse((27+hx0, 20+hy0, 34+hx0, 25+hy0), 'cream3')
    s.detail_poly(off([(34,24),(39,22),(38,26),(35,27)], hx0, hy0), 'cream1')
    # Eyes behind glasses
    if blink:
        s.detail_rect(26+hx0, 18+hy0, 29+hx0, 18+hy0, 'ink0')
        s.detail_rect(35+hx0, 18+hy0, 38+hx0, 18+hy0, 'ink0')
    else:
        s.detail_rect(26+hx0, 16+hy0, 29+hx0, 19+hy0, 'gold_hi')
        s.detail_rect(35+hx0, 16+hy0, 38+hx0, 19+hy0, 'gold_hi')
        s.detail_rect(27+hx0, 16+hy0, 28+hx0, 19+hy0, 'ink0')
        s.detail_rect(36+hx0, 16+hy0, 37+hx0, 19+hy0, 'ink0')
        s.detail_rect(27+hx0, 16+hy0, 27+hx0, 16+hy0, 'white')
        s.detail_rect(36+hx0, 16+hy0, 36+hx0, 16+hy0, 'white')
        # half-lids
        s.detail_rect(26+hx0, 15+hy0, 29+hx0, 15+hy0, 'coat1')
        s.detail_rect(35+hx0, 15+hy0, 38+hx0, 15+hy0, 'coat1')
    # contour round glasses
    def glasses_ring(cx, cy, r):
        pts=[]
        for x in range(cx-r, cx+r+1):
            for y in range(cy-r, cy+r+1):
                d=(x-cx)**2+(y-cy)**2
                if (r-0.4)**2 < d <= r*r:
                    s.set(x+hx0, y+hy0, 'ink0')
    glasses_ring(27,18,6)
    glasses_ring(37,18,6)
    s.detail_rect(33+hx0, 18+hy0, 34+hx0, 18+hy0, 'ink1')
    s.detail_rect(21+hx0, 18+hy0, 21+hx0, 18+hy0, 'ink0')
    s.detail_rect(43+hx0, 18+hy0, 43+hx0, 18+hy0, 'ink0')
    s.detail_rect(23+hx0, 14+hy0, 23+hx0, 14+hy0, 'white')
    s.detail_rect(33+hx0, 14+hy0, 33+hx0, 14+hy0, 'white')
    # nose + mouth
    s.detail_rect(31+hx0, 22+hy0, 33+hx0, 23+hy0, 'berry1')
    s.line(off([(32,23),(32,24)], hx0, hy0), 'ink0')
    s.line(off([(29,25),(32,24),(35,25)], hx0, hy0), 'ink0')
    # whiskers
    s.line(off([(23,22),(17,21)], hx0, hy0), 'ink2')
    s.line(off([(23,24),(17,25)], hx0, hy0), 'ink2')
    s.line(off([(41,22),(47,21)], hx0, hy0), 'ink2')
    s.line(off([(41,24),(47,25)], hx0, hy0), 'ink2')
    # cheek blush
    s.detail_rect(23+hx0, 23+hy0, 24+hx0, 24+hy0, 'berry1')
    s.detail_rect(40+hx0, 23+hy0, 41+hx0, 24+hy0, 'berry1')

    if outfit == 'beanie':
        s.poly(off([(22,13),(23,8),(27,5),(32,4),(37,5),(41,8),(42,13)], hx0, hy0), 'saffron2')
        s.detail_poly(off([(24,10),(27,7),(31,6),(29,10),(25,12)], hx0, hy0), 'gold_hi')
        s.detail_poly(off([(36,7),(40,10),(41,13),(37,13),(34,9)], hx0, hy0), 'saffron1')
        s.poly(off([(21,12),(43,12),(43,15),(21,15)], hx0, hy0), 'saffron1')
        s.detail_rect(22+hx0, 12+hy0, 42+hx0, 12+hy0, 'saffron2')
        s.detail_ellipse((30+hx0, 2+hy0, 34+hx0, 6+hy0), 'cream2')
        s.detail_rect(31+hx0, 2+hy0, 32+hx0, 2+hy0, 'cream3')


def draw_dog(s, pose, outfit='bandana'):
    jx, jy = pose.get('jump', (0,0))
    body = (jx + pose.get('body',(0,0))[0], jy + pose.get('body',(0,0))[1])
    hx, hy = pose.get('head',(0,0))
    head = (body[0]+hx, body[1]+hy)
    tail_off = pose.get('tail',(0,0))
    blink = pose.get('blink', False)
    open_mouth = pose.get('mouth', 'smile') == 'open'
    tx, ty = body[0]+tail_off[0], body[1]+tail_off[1]

    # Tail wagging behind right
    s.poly(off([(40,45),(46,42),(51,37),(56,34),(58,37),(55,42),(50,47),(44,49)], tx, ty), 'coat2')
    s.detail_poly(off([(51,37),(56,34),(58,37),(54,40),(50,42)], tx, ty), 'cream2')
    s.detail_poly(off([(44,47),(50,46),(54,42),(51,46),(45,49)], tx, ty), 'coat1')

    leg_l_x = jx + pose.get('leg_l_x', 0)
    leg_r_x = jx + pose.get('leg_r_x', 0)
    foot_y = jy + pose.get('foot_y', 0)
    # legs sturdy
    s.poly(off([(25,45),(32,45),(32,56),(31,60),(23,60),(23,56)], leg_l_x, foot_y), 'coat2')
    s.detail_poly(off([(25,46),(29,46),(29,55),(24,56)], leg_l_x, foot_y), 'coat3')
    s.detail_poly(off([(29,51),(32,51),(31,58),(29,59)], leg_l_x, foot_y), 'coat1')
    s.poly(off([(23,58),(31,58),(32,60),(23,60)], leg_l_x, foot_y), 'cream2')
    s.detail_rect(25+leg_l_x, 59+foot_y, 26+leg_l_x, 59+foot_y, 'cream1')
    s.detail_rect(28+leg_l_x, 59+foot_y, 29+leg_l_x, 59+foot_y, 'cream1')
    s.poly(off([(32,45),(39,45),(41,56),(41,60),(33,60),(32,56)], leg_r_x, foot_y), 'coat2')
    s.detail_poly(off([(33,46),(36,46),(36,55),(33,56)], leg_r_x, foot_y), 'coat3')
    s.detail_poly(off([(37,50),(40,50),(40,58),(38,59)], leg_r_x, foot_y), 'coat1')
    s.poly(off([(32,58),(41,58),(41,60),(33,60)], leg_r_x, foot_y), 'cream2')
    s.detail_rect(34+leg_r_x, 59+foot_y, 35+leg_r_x, 59+foot_y, 'cream1')
    s.detail_rect(37+leg_r_x, 59+foot_y, 38+leg_r_x, 59+foot_y, 'cream1')

    # Torso
    bx, by = body[0], body[1]
    s.poly(off([(23,29),(41,29),(43,36),(42,44),(38,48),(26,48),(22,44),(21,36)], bx, by), 'coat2')
    s.detail_poly(off([(27,31),(37,31),(39,36),(38,44),(34,47),(30,47),(26,43),(25,36)], bx, by), 'cream2')
    s.detail_poly(off([(28,32),(34,32),(35,36),(33,41),(28,40)], bx, by), 'cream3')
    s.detail_poly(off([(22,35),(26,32),(26,42),(24,45)], bx, by), 'coat3')
    s.detail_poly(off([(39,34),(42,36),(41,43),(37,47),(37,42)], bx, by), 'coat1')
    s.detail_poly(off([(25,46),(39,46),(38,48),(26,48)], bx, by), 'coat1')

    # Neck outfit
    if outfit == 'bandana':
        s.poly(off([(21,29),(43,29),(32,37)], bx, by), 'teal1')
        s.detail_poly(off([(25,30),(31,30),(27,34)], bx, by), 'teal2')
        s.detail_poly(off([(34,34),(40,31),(32,37)], bx, by), 'teal0')
        s.line(off([(22,29),(27,36),(32,37)], bx, by), 'ink1')
        s.line(off([(32,37),(38,35),(42,29)], bx, by), 'ink1')
        s.detail_rect(31+bx, 31+by, 33+bx, 33+by, 'gold_hi')
        s.detail_ellipse((24+bx, 35+by, 27+bx, 38+by), 'gold_hi')
    elif outfit == 'scarf':
        s.poly(off([(21,29),(42,29),(43,33),(22,34)], bx, by), 'rust1')
        s.detail_poly(off([(22,30),(41,30),(41,32),(23,32)], bx, by), 'rust2')
        s.poly(off([(35,32),(41,32),(43,42),(38,44),(35,39)], bx, by), 'rust1')
        s.detail_rect(37+bx, 36+by, 42+bx, 37+by, 'cream2')
        s.detail_rect(38+bx, 40+by, 42+bx, 41+by, 'rust0')

    # Arms
    arm_l = pose.get('arm_l', 'side')
    arm_r = pose.get('arm_r', 'side')
    if arm_l == 'up':
        s.poly(off([(23,31),(18,27),(16,21),(20,19),(23,25),(26,29)], bx, by), 'coat2')
        s.poly(off([(16,21),(16,16),(20,15),(21,19),(19,21)], bx, by), 'cream2')
        s.detail_poly(off([(17,20),(19,19),(19,22)], bx, by), 'cream3')
    elif arm_l == 'out':
        s.poly(off([(23,31),(16,34),(11,32),(12,28),(17,29),(23,28)], bx, by), 'coat2')
        s.poly(off([(9,29),(12,27),(14,30),(11,32)], bx, by), 'cream2')
    elif arm_l == 'up2':
        s.poly(off([(23,31),(19,28),(18,23),(21,21),(22,26),(26,29)], bx, by), 'coat2')
        s.poly(off([(18,23),(18,18),(21,17),(22,21)], bx, by), 'cream2')
    else:
        s.poly(off([(23,31),(19,36),(19,43),(23,45),(25,41),(25,35)], bx, by), 'coat2')
        s.detail_poly(off([(20,36),(22,34),(22,42),(20,43)], bx, by), 'coat3')
        s.detail_poly(off([(20,42),(24,42),(23,45),(20,44)], bx, by), 'coat1')
        s.detail_ellipse((19+bx, 42+by, 25+bx, 46+by), 'cream2')
    if arm_r == 'up':
        s.poly(off([(40,31),(46,27),(48,21),(44,18),(41,24),(38,28)], bx, by), 'coat2')
        s.poly(off([(48,20),(48,15),(44,14),(43,18),(45,20)], bx, by), 'cream2')
        s.detail_poly(off([(46,19),(47,18),(47,21)], bx, by), 'cream3')
    elif arm_r == 'up2':
        s.poly(off([(40,31),(45,29),(48,24),(45,21),(41,25),(38,28)], bx, by), 'coat2')
        s.poly(off([(48,23),(49,18),(45,17),(44,21)], bx, by), 'cream2')
    elif arm_r == 'out':
        s.poly(off([(40,31),(47,34),(52,32),(51,28),(46,29),(40,28)], bx, by), 'coat2')
        s.poly(off([(53,29),(56,27),(57,30),(54,32)], bx, by), 'cream2')
    else:
        s.poly(off([(40,31),(44,36),(44,43),(40,45),(38,41),(38,35)], bx, by), 'coat2')
        s.detail_poly(off([(42,34),(44,36),(43,42),(41,43)], bx, by), 'coat3')
        s.detail_ellipse((39+bx, 42+by, 45+bx, 46+by), 'cream2')

    # Head and floppy ears
    hx0, hy0 = head[0], head[1]
    # ears behind head
    s.poly(off([(20,14),(15,15),(12,22),(13,29),(18,31),(22,25)], hx0, hy0), 'coat1')
    s.detail_poly(off([(16,18),(14,23),(15,28),(18,28),(17,22)], hx0, hy0), 'coat2')
    s.poly(off([(44,14),(49,15),(52,22),(51,29),(46,31),(42,25)], hx0, hy0), 'coat1')
    s.detail_poly(off([(48,18),(50,23),(49,28),(46,28),(47,22)], hx0, hy0), 'coat2')
    # head base
    s.ellipse((20+hx0, 10+hy0, 44+hx0, 28+hy0), 'coat2')
    s.detail_poly(off([(23,13),(28,11),(32,11),(28,15),(24,17)], hx0, hy0), 'coat3')
    s.detail_poly(off([(39,12),(44,15),(43,21),(39,17)], hx0, hy0), 'coat1')
    # light eye patch
    s.detail_ellipse((34+hx0, 14+hy0, 42+hx0, 21+hy0), 'coat3')
    # muzzle cream
    s.detail_ellipse((23+hx0, 18+hy0, 41+hx0, 29+hy0), 'cream2')
    s.detail_ellipse((26+hx0, 19+hy0, 34+hx0, 25+hy0), 'cream3')
    s.detail_ellipse((34+hx0, 22+hy0, 41+hx0, 29+hy0), 'cream1')
    # eyes
    if blink:
        s.detail_rect(27+hx0, 17+hy0, 29+hx0, 17+hy0, 'ink0')
        s.detail_rect(36+hx0, 17+hy0, 38+hx0, 17+hy0, 'ink0')
    else:
        s.detail_rect(26+hx0, 15+hy0, 29+hx0, 18+hy0, 'ink0')
        s.detail_rect(36+hx0, 15+hy0, 39+hx0, 18+hy0, 'ink0')
        s.detail_rect(26+hx0, 15+hy0, 26+hx0, 15+hy0, 'white')
        s.detail_rect(36+hx0, 15+hy0, 36+hx0, 15+hy0, 'white')
        s.detail_rect(27+hx0, 17+hy0, 28+hx0, 18+hy0, 'coat1')
        s.detail_rect(37+hx0, 17+hy0, 38+hx0, 18+hy0, 'coat1')
    # eyebrows happy
    s.line(off([(25,13),(29,12)], hx0, hy0), 'ink1')
    s.line(off([(40,12),(36,13)], hx0, hy0), 'ink1')
    # nose
    s.detail_ellipse((29+hx0, 20+hy0, 35+hx0, 24+hy0), 'ink0')
    s.detail_rect(30+hx0, 20+hy0, 31+hx0, 20+hy0, 'white')
    # mouth / tongue
    if open_mouth:
        s.detail_ellipse((28+hx0, 23+hy0, 37+hx0, 30+hy0), 'ink1')
        s.detail_ellipse((30+hx0, 25+hy0, 35+hx0, 30+hy0), 'berry1')
        s.detail_rect(32+hx0, 26+hy0, 33+hx0, 27+hy0, 'berry0')
    else:
        s.line(off([(32,24),(32,25)], hx0, hy0), 'ink0')
        s.line(off([(28,26),(32,25),(36,26)], hx0, hy0), 'ink0')
        s.detail_ellipse((31+hx0, 26+hy0, 35+hx0, 30+hy0), 'berry1')
    s.detail_rect(23+hx0, 22+hy0, 24+hx0, 23+hy0, 'berry1')
    s.detail_rect(40+hx0, 22+hy0, 41+hx0, 23+hy0, 'berry1')

    if outfit == 'beanie':
        s.poly(off([(21,13),(22,8),(26,5),(32,4),(38,5),(42,8),(43,13)], hx0, hy0), 'saffron2')
        s.detail_poly(off([(24,10),(27,7),(31,6),(29,10),(25,12)], hx0, hy0), 'gold_hi')
        s.detail_poly(off([(37,7),(41,10),(42,13),(38,13),(35,9)], hx0, hy0), 'saffron1')
        s.poly(off([(20,12),(44,12),(44,15),(20,15)], hx0, hy0), 'saffron1')
        s.detail_rect(21+hx0, 12+hy0, 43+hx0, 12+hy0, 'saffron2')
        s.detail_ellipse((30+hx0, 2+hy0, 34+hx0, 6+hy0), 'cream2')
        s.detail_rect(31+hx0, 2+hy0, 32+hx0, 2+hy0, 'cream3')


def draw_bison(s, pose, outfit='scarf'):
    jx, jy = pose.get('jump', (0,0))
    body = (jx + pose.get('body',(0,0))[0], jy + pose.get('body',(0,0))[1])
    hx, hy = pose.get('head',(0,0))
    head = (body[0]+hx, body[1]+hy)
    tail_off = pose.get('tail',(0,0))
    blink = pose.get('blink', False)
    tx, ty = body[0]+tail_off[0], body[1]+tail_off[1]

    # Tail with tuft
    s.poly(off([(45,44),(51,44),(56,46),(58,50),(55,52),(51,49),(46,48)], tx, ty), 'coat2')
    s.poly(off([(54,50),(58,49),(61,53),(57,56),(53,54)], tx, ty), 'coat0')
    s.detail_poly(off([(55,52),(58,51),(59,53),(57,54)], tx, ty), 'coat1')

    # Legs thick with hooves
    leg_l_x = jx + pose.get('leg_l_x', 0)
    leg_r_x = jx + pose.get('leg_r_x', 0)
    foot_y = jy + pose.get('foot_y', 0)
    s.poly(off([(18,44),(29,44),(29,55),(28,60),(17,60),(16,55)], leg_l_x, foot_y), 'coat2')
    s.detail_poly(off([(18,45),(24,45),(23,55),(19,56)], leg_l_x, foot_y), 'coat3')
    s.detail_poly(off([(25,49),(29,49),(28,58),(24,59)], leg_l_x, foot_y), 'coat1')
    s.poly(off([(16,57),(29,57),(29,60),(16,60)], leg_l_x, foot_y), 'ink2')
    s.detail_rect(18+leg_l_x, 58+foot_y, 20+leg_l_x, 59+foot_y, 'ink0')
    s.detail_rect(23+leg_l_x, 58+foot_y, 25+leg_l_x, 59+foot_y, 'ink0')
    s.poly(off([(35,44),(46,44),(48,55),(47,60),(36,60),(35,55)], leg_r_x, foot_y), 'coat2')
    s.detail_poly(off([(36,45),(41,45),(40,55),(37,56)], leg_r_x, foot_y), 'coat3')
    s.detail_poly(off([(42,49),(46,49),(46,58),(42,59)], leg_r_x, foot_y), 'coat1')
    s.poly(off([(35,57),(48,57),(48,60),(35,60)], leg_r_x, foot_y), 'ink2')
    s.detail_rect(37+leg_r_x, 58+foot_y, 39+leg_r_x, 59+foot_y, 'ink0')
    s.detail_rect(42+leg_r_x, 58+foot_y, 44+leg_r_x, 59+foot_y, 'ink0')

    # Torso big shaggy
    bx, by = body[0], body[1]
    s.poly(off([(14,32),(21,27),(43,27),(50,32),(49,40),(46,48),(42,51),(22,51),(18,48),(15,40)], bx, by), 'coat2')
    # shaggy shoulder/chest fur
    s.detail_poly(off([(18,32),(23,28),(30,29),(28,35),(22,40),(19,38)], bx, by), 'coat3')
    s.detail_poly(off([(34,29),(43,28),(47,33),(39,36),(32,35)], bx, by), 'coat3')
    s.detail_poly(off([(15,36),(18,34),(19,43),(17,47),(15,42)], bx, by), 'coat3')
    s.detail_poly(off([(45,36),(49,35),(47,44),(44,49),(41,48),(43,42)], bx, by), 'coat1')
    s.detail_poly(off([(21,46),(42,46),(42,51),(22,51)], bx, by), 'coat1')
    # chest fur zigzag
    s.detail_poly(off([(24,35),(28,40),(26,44),(31,41),(34,46),(37,41),(41,39),(39,35)], bx, by), 'coat1')
    # belly-ish lighter center
    s.detail_poly(off([(28,38),(36,38),(38,45),(34,49),(29,47),(27,43)], bx, by), 'coat3')

    # Arms/front limbs
    arm_l = pose.get('arm_l', 'side')
    arm_r = pose.get('arm_r', 'side')
    if arm_l == 'up':
        s.poly(off([(15,34),(9,30),(7,23),(11,21),(15,27),(19,31)], bx, by), 'coat2')
        s.poly(off([(7,23),(6,18),(10,17),(12,21)], bx, by), 'coat2')
        s.detail_rect(7+bx, 18+by, 8+bx, 20+by, 'ink2')
    elif arm_l == 'out':
        s.poly(off([(15,34),(8,36),(3,33),(4,29),(10,31),(16,30)], bx, by), 'coat2')
        s.poly(off([(1,29),(4,27),(6,30),(3,33)], bx, by), 'coat2')
    elif arm_l == 'up2':
        s.poly(off([(15,34),(10,31),(10,25),(13,23),(14,28),(19,31)], bx, by), 'coat2')
        s.poly(off([(10,25),(9,20),(12,19),(14,22)], bx, by), 'coat2')
    else:
        s.poly(off([(15,34),(11,39),(12,46),(16,48),(18,44),(18,38)], bx, by), 'coat2')
        s.detail_poly(off([(12,38),(14,35),(15,42),(13,44)], bx, by), 'coat3')
        s.detail_poly(off([(12,45),(17,45),(17,48),(14,48)], bx, by), 'ink2')
        s.detail_rect(13+bx, 46+by, 14+bx, 47+by, 'ink0')
        s.detail_rect(15+bx, 46+by, 16+bx, 47+by, 'ink0')
    if arm_r == 'up':
        s.poly(off([(49,34),(55,30),(57,23),(53,21),(49,27),(45,31)], bx, by), 'coat2')
        s.poly(off([(57,23),(58,18),(54,17),(52,21)], bx, by), 'coat2')
        s.detail_rect(55+bx, 18+by, 56+bx, 20+by, 'ink2')
    elif arm_r == 'out':
        s.poly(off([(49,34),(56,36),(61,33),(60,29),(54,31),(48,30)], bx, by), 'coat2')
        s.poly(off([(62,29),(60,27),(58,30),(61,33)], bx, by), 'coat2')
        s.detail_rect(59+bx, 30+by, 60+bx, 31+by, 'ink2')
    elif arm_r == 'up2':
        s.poly(off([(49,34),(54,31),(54,25),(51,23),(50,28),(45,31)], bx, by), 'coat2')
        s.poly(off([(54,25),(55,20),(52,19),(50,22)], bx, by), 'coat2')
    else:
        s.poly(off([(49,34),(53,39),(52,46),(48,48),(46,44),(46,38)], bx, by), 'coat2')
        s.detail_poly(off([(51,37),(52,43),(50,44),(48,38)], bx, by), 'coat1')
        s.detail_poly(off([(47,45),(52,45),(52,48),(48,48)], bx, by), 'ink2')

    # Head/neck outfit over body, under head
    if outfit == 'scarf':
        s.poly(off([(14,29),(50,29),(50,36),(16,37)], bx, by), 'rust1')
        s.detail_poly(off([(15,30),(49,30),(49,32),(16,33)], bx, by), 'rust2')
        s.detail_poly(off([(16,34),(49,34),(48,36),(17,36)], bx, by), 'rust0')
        s.poly(off([(38,35),(46,35),(49,46),(42,49),(38,42)], bx, by), 'rust1')
        s.detail_rect(41+bx, 39+by, 47+bx, 40+by, 'cream2')
        s.detail_rect(42+bx, 44+by, 48+bx, 45+by, 'rust0')
        s.detail_poly(off([(40,36),(44,36),(45,43),(41,45)], bx, by), 'rust2')
    elif outfit == 'bandana':
        s.poly(off([(14,29),(50,29),(32,39)], bx, by), 'teal1')
        s.detail_poly(off([(18,30),(29,30),(25,34)], bx, by), 'teal2')
        s.detail_poly(off([(37,35),(45,32),(32,39)], bx, by), 'teal0')
        s.line(off([(15,30),(26,38),(32,39)], bx, by), 'ink1')
        s.line(off([(32,39),(40,37),(49,30)], bx, by), 'ink1')
        s.detail_rect(31+bx, 31+by, 33+bx, 33+by, 'gold_hi')

    # Head horns behind
    hx0, hy0 = head[0], head[1]
    # horns curving out/up
    s.poly(off([(22,18),(16,16),(12,11),(14,8),(20,11),(25,14)], hx0, hy0), 'cream2')
    s.detail_poly(off([(14,9),(18,11),(22,14),(21,16),(16,14),(13,11)], hx0, hy0), 'cream3')
    s.poly(off([(42,18),(48,16),(52,11),(50,8),(44,11),(39,14)], hx0, hy0), 'cream2')
    s.detail_poly(off([(50,9),(46,11),(42,14),(43,16),(48,14),(51,11)], hx0, hy0), 'cream1')
    # ears
    s.poly(off([(20,18),(15,20),(17,25),(22,24)], hx0, hy0), 'coat2')
    s.detail_poly(off([(19,21),(17,21),(18,23)], hx0, hy0), 'berry1')
    s.poly(off([(44,18),(49,20),(47,25),(42,24)], hx0, hy0), 'coat2')
    # shaggy mane behind head
    for pts in [
        [(22,17),(17,21),(19,27),(23,30),(23,24)],
        [(42,17),(47,21),(45,27),(41,30),(41,24)],
        [(25,10),(28,6),(32,8),(36,6),(39,10),(37,14),(27,14)],
    ]:
        s.poly(off(pts, hx0, hy0), 'coat1')
    s.detail_poly(off([(27,8),(30,7),(31,11),(28,12)], hx0, hy0), 'coat3')
    s.detail_poly(off([(35,7),(38,9),(37,12),(34,10)], hx0, hy0), 'coat3')
    # Head face
    s.ellipse((22+hx0, 13+hy0, 42+hx0, 30+hy0), 'coat2')
    # forehead shaggy fringe
    s.detail_poly(off([(23,17),(26,13),(29,16),(32,13),(35,16),(39,14),(41,18),(38,21),(27,21)], hx0, hy0), 'coat1')
    s.detail_poly(off([(25,18),(29,15),(31,19),(27,23),(24,22)], hx0, hy0), 'coat3')
    # cheek shading
    s.detail_poly(off([(22,21),(25,25),(24,28),(22,25)], hx0, hy0), 'coat3')
    s.detail_poly(off([(42,21),(39,26),(41,29)], hx0, hy0), 'coat1')
    # big muzzle
    s.detail_ellipse((24+hx0, 21+hy0, 40+hx0, 31+hy0), 'cream2')
    s.detail_ellipse((26+hx0, 22+hy0, 34+hx0, 27+hy0), 'cream3')
    s.detail_poly(off([(34,25),(40,24),(39,29),(34,30)], hx0, hy0), 'cream1')
    # eyes sleepy/calm
    if blink:
        s.detail_rect(26+hx0, 19+hy0, 29+hx0, 19+hy0, 'ink0')
        s.detail_rect(35+hx0, 19+hy0, 38+hx0, 19+hy0, 'ink0')
    else:
        s.detail_rect(26+hx0, 17+hy0, 29+hx0, 19+hy0, 'ink0')
        s.detail_rect(35+hx0, 17+hy0, 38+hx0, 19+hy0, 'ink0')
        s.detail_rect(27+hx0, 17+hy0, 28+hx0, 17+hy0, 'white')
        s.detail_rect(36+hx0, 17+hy0, 37+hx0, 17+hy0, 'white')
        # eyelids
        s.detail_rect(25+hx0, 16+hy0, 29+hx0, 16+hy0, 'coat1')
        s.detail_rect(35+hx0, 16+hy0, 39+hx0, 16+hy0, 'coat1')
    # brows
    s.line(off([(25,15),(29,15)], hx0, hy0), 'ink1')
    s.line(off([(35,15),(39,15)], hx0, hy0), 'ink1')
    # nose/mouth
    s.detail_ellipse((29+hx0, 24+hy0, 36+hx0, 28+hy0), 'ink0')
    s.detail_rect(30+hx0, 24+hy0, 31+hx0, 24+hy0, 'white')
    s.line(off([(32,28),(32,29)], hx0, hy0), 'ink0')
    s.line(off([(28,29),(32,29),(36,29)], hx0, hy0), 'ink0')
    # blush
    s.detail_rect(24+hx0, 25+hy0, 25+hx0, 26+hy0, 'berry1')
    s.detail_rect(39+hx0, 25+hy0, 40+hx0, 26+hy0, 'berry1')

    if outfit == 'beanie':
        s.poly(off([(23,13),(24,9),(28,6),(33,5),(38,6),(42,9),(43,13)], hx0, hy0), 'saffron2')
        s.detail_poly(off([(26,10),(29,7),(32,6),(30,10),(27,12)], hx0, hy0), 'gold_hi')
        s.detail_poly(off([(37,7),(41,10),(42,13),(38,13),(35,9)], hx0, hy0), 'saffron1')
        s.poly(off([(22,12),(44,12),(44,15),(22,15)], hx0, hy0), 'saffron1')
        s.detail_rect(23+hx0, 12+hy0, 43+hx0, 12+hy0, 'saffron2')
        s.detail_ellipse((31+hx0, 2+hy0, 35+hx0, 6+hy0), 'cream2')


DRAWERS = {'fox': draw_fox, 'kaiju': draw_kaiju, 'cat': draw_cat, 'dog': draw_dog, 'bison': draw_bison}

SPECIES_INFO = {
    'fox': {'label': 'Fox', 'defaultCoat': 'ember', 'defaultOutfit': 'bandana', 'dance': 'hop'},
    'kaiju': {'label': 'Kaiju', 'defaultCoat': 'fern', 'defaultOutfit': 'none', 'dance': 'stomp'},
    'cat': {'label': 'Cat', 'defaultCoat': 'stone', 'defaultOutfit': 'none', 'dance': 'sway'},
    'dog': {'label': 'Dog', 'defaultCoat': 'marigold', 'defaultOutfit': 'bandana', 'dance': 'hop'},
    'bison': {'label': 'Bison', 'defaultCoat': 'cedar', 'defaultOutfit': 'scarf', 'dance': 'stomp'},
}

COATS = {
    'fox': ['ember', 'fern', 'harbor', 'dusk'],
    'kaiju': ['fern', 'harbor', 'dusk', 'marigold'],
    'cat': ['stone', 'dusk', 'harbor', 'marigold'],
    'dog': ['marigold', 'ember', 'harbor', 'fern'],
    'bison': ['cedar', 'dusk', 'fern', 'harbor'],
}

COAT_LABELS = {
    'ember': 'Ember', 'marigold': 'Marigold', 'fern': 'Fern', 'harbor': 'Harbor',
    'dusk': 'Dusk', 'cedar': 'Cedar', 'stone': 'Stone',
}

OUTFITS = ['bandana', 'beanie', 'scarf', 'none']
OUTFIT_LABELS = {
    'bandana': 'Trail bandana', 'beanie': 'Camp beanie', 'scarf': 'Pine scarf', 'none': 'No outfit',
}

# Frame-by-frame animation: each frame is a deliberate whole-pixel drawing.
# Key poses are held; no engine tweening, rotation, scaling, or opacity fading.
IDLE = [
    (520, {'body': (0, 0), 'tail': (0, 0)}),
    (220, {'body': (0, -1), 'tail': (1, 0)}),
    (460, {'body': (0, -1), 'tail': (0, 1)}),
    (160, {'body': (0, 0), 'tail': (0, 0), 'blink': True}),
]

GREET = [
    (180, {'arm_r': 'up', 'body': (0, 0), 'head': (0, 0), 'tail': (1, 0), 'mouth': 'open'}),
    (180, {'arm_r': 'up2', 'body': (0, 0), 'head': (0, -1), 'tail': (-1, 0), 'mouth': 'open'}),
    (180, {'arm_r': 'up', 'body': (0, -1), 'head': (0, 0), 'tail': (1, 1), 'mouth': 'open'}),
    (220, {'arm_r': 'up2', 'body': (0, 0), 'head': (0, 0), 'tail': (0, 0), 'mouth': 'open'}),
]

DANCE_HOP = [
    # wind-up, takeoff, apex, descent, landing, settle
    (110, {'body': (0, 1), 'head': (0, 1), 'arm_l': 'out', 'arm_r': 'out', 'tail': (-1, 0)}),
    (100, {'jump': (0, -1), 'body': (0, -1), 'arm_l': 'side', 'arm_r': 'out', 'leg_l_x': -1, 'leg_r_x': 1, 'tail': (0, -1)}),
    (140, {'jump': (0, -3), 'body': (0, -1), 'head': (0, 0), 'arm_l': 'up', 'arm_r': 'up', 'leg_l_x': -1, 'leg_r_x': 1, 'foot_y': -1, 'tail': (1, -1)}),
    (110, {'jump': (0, -2), 'arm_l': 'out', 'arm_r': 'up', 'leg_l_x': -2, 'leg_r_x': 2, 'tail': (1, 0)}),
    (120, {'body': (0, 1), 'head': (0, 1), 'arm_l': 'out', 'arm_r': 'out', 'leg_l_x': -2, 'leg_r_x': 2, 'tail': (-1, 1)}),
    (220, {'body': (0, 0), 'head': (0, 0), 'arm_l': 'side', 'arm_r': 'side', 'tail': (0, 0)}),
]

DANCE_SWAY = [
    (130, {'body': (-1, 0), 'head': (-1, 0), 'arm_l': 'side', 'arm_r': 'up', 'tail': (-1, 0)}),
    (120, {'jump': (0, -2), 'body': (0, 1), 'head': (0, -1), 'arm_l': 'up', 'arm_r': 'up', 'leg_l_x': -1, 'leg_r_x': 1, 'tail': (-1, -1)}),
    (140, {'jump': (0, -1), 'body': (1, 0), 'head': (1, 0), 'arm_l': 'out', 'arm_r': 'up2', 'tail': (1, 0)}),
    (120, {'body': (1, 1), 'head': (1, 1), 'arm_l': 'out', 'arm_r': 'out', 'tail': (1, 1)}),
    (120, {'body': (-1, 0), 'head': (-1, 0), 'arm_l': 'up', 'arm_r': 'side', 'tail': (-1, 0)}),
    (220, {'body': (0, 0), 'head': (0, 0), 'arm_l': 'cross', 'arm_r': 'cross', 'tail': (0, 0)}),
]

DANCE_STOMP = [
    (140, {'body': (0, 1), 'head': (0, 1), 'arm_l': 'out', 'arm_r': 'out', 'tail': (-1, 0)}),
    (110, {'jump': (0, -1), 'body': (0, -1), 'arm_l': 'side', 'arm_r': 'out', 'leg_l_x': -1, 'leg_r_x': 1, 'tail': (0, -1)}),
    (150, {'jump': (0, -3), 'body': (0, -1), 'head': (0, -1), 'arm_l': 'up', 'arm_r': 'up', 'leg_l_x': -1, 'leg_r_x': 1, 'foot_y': -1, 'tail': (1, -1)}),
    (130, {'body': (0, 1), 'head': (0, 1), 'arm_l': 'out', 'arm_r': 'out', 'leg_l_x': -2, 'leg_r_x': 2, 'tail': (1, 1)}),
    (120, {'jump': (0, -1), 'arm_l': 'up2', 'arm_r': 'up', 'leg_l_x': -1, 'leg_r_x': 1, 'tail': (-1, 0)}),
    (230, {'body': (0, 0), 'head': (0, 0), 'arm_l': 'side', 'arm_r': 'side', 'tail': (0, 0)}),
]

ANIMATION_SETS = {
    'fox': {'idle': IDLE, 'greet': GREET, 'dance': DANCE_HOP},
    'kaiju': {'idle': IDLE, 'greet': GREET, 'dance': DANCE_STOMP},
    'cat': {'idle': IDLE, 'greet': GREET, 'dance': DANCE_SWAY},
    'dog': {'idle': IDLE, 'greet': GREET, 'dance': DANCE_HOP},
    'bison': {'idle': IDLE, 'greet': GREET, 'dance': DANCE_STOMP},
}

COAT_RAMPS = {
    'ember': ['ember0', 'ember1', 'ember2', 'ember3'],
    'marigold': ['marigold0', 'marigold1', 'marigold2', 'marigold3'],
    'fern': ['fern0', 'fern1', 'fern2', 'fern3'],
    'harbor': ['harbor0', 'harbor1', 'harbor2', 'harbor3'],
    'dusk': ['dusk0', 'dusk1', 'dusk2', 'dusk3'],
    'cedar': ['cedar0', 'cedar1', 'cedar2', 'cedar3'],
    'stone': ['stone0', 'stone1', 'stone2', 'stone3'],
}

ATLAS_COLUMNS = 6
ATLAS_WIDTH = ATLAS_COLUMNS * W
ROWS_PER_VARIANT = 3
OUTFIT_ORDER = ['bandana', 'beanie', 'scarf', 'none']
ANIM_ORDER = ['idle', 'greet', 'dance']
ROW_FOR_ANIM = {'idle': 0, 'greet': 1, 'dance': 2}


def frame_image(species: str, coat: str, outfit: str, anim: str, frame_index: int, rig=None) -> Image.Image:
    pose = ANIMATION_SETS[species][anim][frame_index][1]
    s = Sprite(rig=rig or RIGS[species])
    DRAWERS[species](s, pose, outfit)
    return s.to_image(coat)


def validate_image(img: Image.Image, label: str) -> tuple[int, int, int, int] | None:
    px = img.load()
    palette_colors = {tuple(int(v[i:i+2], 16) for i in (1, 3, 5)) for v in PALETTE.values()}
    minx, miny, maxx, maxy = W, H, -1, -1
    for y in range(H):
        for x in range(W):
            r, g, b, a = px[x, y]
            if a not in (0, 255):
                raise ValueError(f'{label}: partial alpha at {x},{y}')
            if a == 0:
                continue
            if (r, g, b) not in palette_colors:
                raise ValueError(f'{label}: off-palette color {(r, g, b)} at {x},{y}')
            minx, miny = min(minx, x), min(miny, y)
            maxx, maxy = max(maxx, x), max(maxy, y)
    if maxx < 0:
        raise ValueError(f'{label}: empty frame')
    if minx == 0 or miny == 0 or maxx == W - 1 or maxy == H - 1:
        print(f'WARN {label}: content touches cell edge bbox=({minx},{miny},{maxx},{maxy})')
    return minx, miny, maxx, maxy


def write_palette() -> None:
    PALETTE_PATH.parent.mkdir(parents=True, exist_ok=True)
    data = {
        'schemaVersion': 1,
        'name': 'Field Companion 48',
        'description': 'One 48-color palette; every ramp shifts hue from deep purple/brown shadows toward warm yellow lights.',
        'colors': PALETTE,
        'coatRamps': COAT_RAMPS,
        'coatLabels': COAT_LABELS,
        'outfitLabels': OUTFIT_LABELS,
    }
    PALETTE_PATH.write_text(json.dumps(data, indent=2) + '\n')


def export_species(species: str) -> dict:
    info = SPECIES_INFO[species]
    variants = []
    rows = len(COATS[species]) * len(OUTFIT_ORDER) * ROWS_PER_VARIANT
    atlas = Image.new('RGBA', (ATLAS_WIDTH, rows * H), (0, 0, 0, 0))
    variant_index = 0
    frame_count = 0
    for coat in COATS[species]:
        for outfit in OUTFIT_ORDER:
            base_row = variant_index * ROWS_PER_VARIANT
            variant_entry = {'coat': coat, 'outfit': outfit, 'animations': {}}
            for anim in ANIM_ORDER:
                frames = ANIMATION_SETS[species][anim]
                row = base_row + ROW_FOR_ANIM[anim]
                frame_entries = []
                for i, (duration, pose) in enumerate(frames):
                    img = frame_image(species, coat, outfit, anim, i)
                    bbox = validate_image(img, f'{species}/{coat}/{outfit}/{anim}/{i}')
                    if anim == 'dance' and i == 2 and bbox and bbox[1] < 1:
                        print(f'NOTE {species}: peak dance frame top margin={bbox[1]}')
                    atlas.paste(img, (i * W, row * H))
                    frame_entries.append({
                        'x': i * W,
                        'y': row * H,
                        'width': W,
                        'height': H,
                        'durationMs': duration,
                    })
                    frame_count += 1
                variant_entry['animations'][anim] = {
                    'loop': anim == 'idle',
                    'frames': frame_entries,
                }
            variants.append(variant_entry)
            variant_index += 1

    out_dir = PACKS_DIR / species / 'pixel'
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet_path = out_dir / 'spritesheet.png'
    atlas.save(sheet_path, optimize=True)

    manifest = {
        'schemaVersion': 1,
        'species': species,
        'label': info['label'],
        'style': 'pixel',
        'grid': {'cellWidth': W, 'cellHeight': H, 'scaleHint': 'Use whole-number nearest-neighbor scaling only (1x, 2x, 3x, 4x).'},
        'palette': '../../../palette.json',
        'rig': RIGS[species],
        'atlas': {
            'file': 'spritesheet.png',
            'columns': ATLAS_COLUMNS,
            'rows': rows,
            'width': ATLAS_WIDTH,
            'height': rows * H,
        },
        'coats': [{'id': c, 'label': COAT_LABELS[c], 'ramp': COAT_RAMPS[c]} for c in COATS[species]],
        'outfits': [{'id': o, 'label': OUTFIT_LABELS[o]} for o in OUTFIT_ORDER],
        'animations': {
            anim: {
                'frameCount': len(ANIMATION_SETS[species][anim]),
                'loop': anim == 'idle',
                'durationsMs': [f[0] for f in ANIMATION_SETS[species][anim]],
            }
            for anim in ANIM_ORDER
        },
        'variants': variants,
    }
    (out_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    return {'species': species, 'variants': len(variants), 'frames': frame_count, 'rows': rows}


def load_font(size: int, bold: bool = False):
    candidates = (
        [
            '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
            '/System/Library/Fonts/Supplemental/Arial.ttf',
            '/System/Library/Fonts/Helvetica.ttc',
            '/Library/Fonts/Arial Bold.ttf',
            'C:/Windows/Fonts/arialbd.ttf',
            'C:/Windows/Fonts/arial.ttf',
        ]
        if bold
        else [
            '/System/Library/Fonts/Supplemental/Arial.ttf',
            '/System/Library/Fonts/Helvetica.ttc',
            '/Library/Fonts/Arial.ttf',
            'C:/Windows/Fonts/arial.ttf',
        ]
    )
    candidates += (
        [
            '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
        ]
        if bold
        else [
            '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
        ]
    )
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def scaled(img: Image.Image, scale: int) -> Image.Image:
    resampling = getattr(Image, 'Resampling', Image)
    return img.resize((W * scale, H * scale), resampling.NEAREST)


def paste_on_bg(canvas: Image.Image, img: Image.Image, x: int, y: int) -> None:
    canvas.paste(img, (x, y), img)


def draw_label(draw: ImageDraw.ImageDraw, text: str, x: int, y: int, font, fill='#2e2925', anchor='la') -> None:
    draw.text((x, y), text, font=font, fill=fill, anchor=anchor)


def make_lineup() -> None:
    scale = 4
    cell = W * scale
    cols = 5
    pad = 28
    width = cols * cell + (cols + 1) * pad
    height = 84 + cell + 94
    canvas = Image.new('RGB', (width, height), PREVIEW_BG)
    d = ImageDraw.Draw(canvas)
    draw_label(d, 'FIELD COMPANION', pad, 24, load_font(30, True), '#143d2e')
    draw_label(d, '72×72 native cells · 48-color palette · one grid · frame-by-frame motion', pad, 60, load_font(15), '#504943')
    for i, species in enumerate(SPECIES_INFO):
        info = SPECIES_INFO[species]
        img = frame_image(species, info['defaultCoat'], info['defaultOutfit'], 'idle', 0)
        big = scaled(img, scale)
        x = pad + i * (cell + pad)
        paste_on_bg(canvas, big, x, 92)
        draw_label(d, info['label'], x + cell // 2, 92 + cell + 16, load_font(18, True), '#143d2e', 'ma')
        draw_label(d, f"{COAT_LABELS[info['defaultCoat']]} · {OUTFIT_LABELS[info['defaultOutfit']]}", x + cell // 2, 92 + cell + 42, load_font(12), '#6f675f', 'ma')
    canvas.save(PREVIEW_DIR / 'lineup.png')


def make_colors_sheet() -> None:
    scale = 2
    cell = W * scale
    left = 160
    pad = 18
    header = 100
    cols = 4
    row_h = cell + 42
    width = left + cols * (cell + pad) + pad
    height = header + len(SPECIES_INFO) * row_h + pad
    canvas = Image.new('RGB', (width, height), PREVIEW_BG)
    d = ImageDraw.Draw(canvas)
    draw_label(d, 'COAT VARIANTS', 24, 22, load_font(22, True), '#143d2e')
    draw_label(d, 'Each species has four authored coat ramps. Same pixels, strict palette swaps.', 24, 52, load_font(13), '#504943')
    for r, species in enumerate(SPECIES_INFO):
        info = SPECIES_INFO[species]
        y = header + r * row_h
        draw_label(d, info['label'], 24, y + cell // 2 - 10, load_font(18, True), '#143d2e')
        for c, coat in enumerate(COATS[species]):
            x = left + c * (cell + pad)
            img = frame_image(species, coat, info['defaultOutfit'], 'idle', 0)
            paste_on_bg(canvas, scaled(img, scale), x, y)
            draw_label(d, COAT_LABELS[coat], x + cell // 2, y + cell + 4, load_font(13, True), '#143d2e', 'ma')
    canvas.save(PREVIEW_DIR / 'colors.png')


def make_matrix_sheet(filename: str, title: str, subtitle: str, value_ids, value_labels) -> None:
    scale = 2
    cell = W * scale
    left = 160
    pad = 18
    header = 92
    width = left + len(value_ids) * (cell + pad) + pad
    height = header + len(SPECIES_INFO) * (cell + 34) + pad
    canvas = Image.new('RGB', (width, height), PREVIEW_BG)
    d = ImageDraw.Draw(canvas)
    draw_label(d, title, 24, 22, load_font(22, True), '#143d2e')
    draw_label(d, subtitle, 24, 52, load_font(13), '#504943')
    for c, value in enumerate(value_ids):
        draw_label(d, value_labels[value], left + c * (cell + pad) + cell // 2, 70, load_font(13, True), '#143d2e', 'ma')
    for r, species in enumerate(SPECIES_INFO):
        y = header + r * (cell + 34)
        info = SPECIES_INFO[species]
        draw_label(d, info['label'], 24, y + cell // 2 - 10, load_font(18, True), '#143d2e')
        for c, value in enumerate(value_ids):
            if filename.startswith('animations'):
                anim = filename.split('-')[1].split('.')[0]
                coat = info['defaultCoat']
                outfit = info['defaultOutfit']
                img = frame_image(species, coat, outfit, anim, c)
            elif filename.startswith('colors'):
                img = frame_image(species, value, info['defaultOutfit'], 'idle', 0)
            else:
                img = frame_image(species, info['defaultCoat'], value, 'idle', 0)
            paste_on_bg(canvas, scaled(img, scale), left + c * (cell + pad), y)
    canvas.save(PREVIEW_DIR / filename)


def make_gif(species: str, coat: str, outfit: str, anim: str, filename: str) -> None:
    scale = 4
    frames = ANIMATION_SETS[species][anim]
    images = []
    durations = []
    for i, (duration, _pose) in enumerate(frames):
        img = frame_image(species, coat, outfit, anim, i)
        big = img.resize((W * scale, H * scale), Image.Resampling.NEAREST)
        bg = Image.new('RGB', big.size, PREVIEW_BG)
        bg.paste(big, (0, 0), big)
        images.append(bg)
        durations.append(duration)
    images[0].save(
        PREVIEW_DIR / filename,
        save_all=True,
        append_images=images[1:],
        duration=durations,
        loop=0,
        optimize=False,
        disposal=2,
    )


def main() -> None:
    if len(PALETTE) != 48:
        raise ValueError(f'Expected 48 palette colors, found {len(PALETTE)}')
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    write_palette()
    RIGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    if not RIGS_PATH.exists():
        RIGS_PATH.write_text(json.dumps({'schemaVersion': 1, 'species': RIGS}, indent=2) + '\n')

    summary = []
    for species in SPECIES_INFO:
        summary.append(export_species(species))

    make_lineup()
    make_colors_sheet()
    make_matrix_sheet(
        'outfits.png',
        'OUTFIT VARIANTS',
        'Every species in all four outfits, default coat.',
        OUTFIT_ORDER,
        OUTFIT_LABELS,
    )
    for anim, max_frames in [('idle', 4), ('greet', 4), ('dance', 6)]:
        make_matrix_sheet(
            f'animations-{anim}.png',
            f'{anim.upper()} FRAMES',
            'Native 72×72 cells shown at 2×. Played by stepping frames; no tweening or scaling.',
            list(range(max_frames)),
            {i: str(i + 1) for i in range(max_frames)},
        )
    for species, info in SPECIES_INFO.items():
        for anim in ANIM_ORDER:
            make_gif(
                species,
                info['defaultCoat'],
                info['defaultOutfit'],
                anim,
                f'{species}-{anim}.gif',
            )

    total_frames = sum(item['frames'] for item in summary)
    print(json.dumps({'paletteColors': len(PALETTE), 'species': summary, 'totalFrames': total_frames}, indent=2))


if __name__ == '__main__':
    main()
