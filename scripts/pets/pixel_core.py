"""Shared pixel-grid primitives for legacy and declarative Field Companion pets."""

from __future__ import annotations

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


class Sprite:
    def __init__(self, rig=None):
        self.grid = [[None] * W for _ in range(H)]
        self.ox = 4
        self.oy = 4
        self.rig = sanitize_rig(rig or {})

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
        m = Image.new('L', (W, H), 0)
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

    def shape(self, kind, coords, fill, outline='selective', outline_slots=('ink2', 'ink0')):
        m = self._mask(kind, coords)
        bbox = m.getbbox()
        if not bbox:
            return
        px = m.load()
        x0, y0, x1, y1 = bbox
        if outline != 'none':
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

    def poly(self, points, fill, outline='selective', outline_slots=('ink2', 'ink0')):
        self.shape('poly', points, fill, outline, outline_slots)

    def ellipse(self, bbox, fill, outline='selective', outline_slots=('ink2', 'ink0')):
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

    def detail_rect(self, x0, y0, x1, y1, fill):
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
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            dx = abs(x1 - x0)
            sx = 1 if x0 < x1 else -1
            dy = -abs(y1 - y0)
            sy = 1 if y0 < y1 else -1
            err = dx + dy
            x, y = x0, y0
            while True:
                self.set_raw(x, y, slot)
                if x == x1 and y == y1:
                    break
                e2 = 2 * err
                if e2 >= dy:
                    err += dy
                    x += sx
                if e2 <= dx:
                    err += dx
                    y += sy

    def to_image(self, coat_ramp='ember'):
        ramp = [f'{coat_ramp}{i}' for i in range(4)]
        colors = dict(PALETTE)
        for slot, value in zip(('coat0', 'coat1', 'coat2', 'coat3'), ramp):
            colors[slot] = PALETTE[value]
        return self.to_image_palette(colors)

    def to_image_palette(self, colors):
        img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        px = img.load()
        for y in range(H):
            for x in range(W):
                slot = self.grid[y][x]
                if not slot:
                    continue
                try:
                    hex_value = colors[slot]
                except KeyError as error:
                    raise ValueError(f'Unknown palette slot: {slot}') from error
                rgb = tuple(int(hex_value[i : i + 2], 16) for i in (1, 3, 5))
                px[x, y] = rgb + (255,)
        return img


def off(points, dx=0, dy=0):
    return [(x + dx, y + dy) for x, y in points]
