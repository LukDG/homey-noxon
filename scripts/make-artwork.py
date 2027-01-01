#!/usr/bin/env python3
"""Draws the app image, driver image, icons and widget previews. Requires Pillow + numpy.

    python scripts/make-artwork.py            draw everything
    python scripts/make-artwork.py --check    only check the files against Athom's rules

Everything is drawn from scratch: a generic black hi-fi tuner with the proportions of the
Noxon A550 (430 x 68 x 303 mm), no logos, names or product photos.

Own photos take priority over the drawings. Put them here and run the script again:
    scripts/photos/driver.jpg (or .png)   the radio, cut out or on a white background
    scripts/photos/app.jpg    (or .png)   the radio in use in a room, landscape
"""
import math
import os
import re
import sys

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
APP_SIZES = {'small': (250, 175), 'large': (500, 350), 'xlarge': (1000, 700)}
DRIVER_SIZES = {'small': (75, 75), 'large': (500, 500), 'xlarge': (1000, 1000)}
W, H, D = 430.0, 68.0, 303.0  # mm
PX = 8  # texture pixels per mm
rng = np.random.default_rng(7)


# ---------------------------------------------------------------- helpers
def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(w, h, stops, horizontal=False):
    """stops: [(position 0..1, (r, g, b)), ...]"""
    n = int(w if horizontal else h)
    xs = np.linspace(0, 1, n)
    pos = [s[0] for s in stops]
    line = np.stack([np.interp(xs, pos, [s[1][c] for s in stops]) for c in range(3)], axis=-1)
    arr = np.repeat(line[None, :, :], int(h), 0) if horizontal else np.repeat(line[:, None, :], int(w), 1)
    return Image.fromarray(arr.astype('uint8'), 'RGB')


def glow(img, box, color, blur, alpha):
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).ellipse(box, fill=alpha)
    img.paste(Image.new('RGB', img.size, color), (0, 0), mask.filter(ImageFilter.GaussianBlur(blur)))


def shadow(img, points, blur, alpha, color=(0, 0, 0)):
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).polygon(points, fill=alpha)
    img.paste(Image.new('RGB', img.size, color), (0, 0), mask.filter(ImageFilter.GaussianBlur(blur)))


# ---------------------------------------------------------------- the radio, in perspective
class Camera:
    """Looks at the radio from the right (yaw) and from above (pitch)."""

    def __init__(self, yaw, pitch, distance=1500, size=(W, H, D)):
        self.y, self.p, self.dist, self.size = math.radians(yaw), math.radians(pitch), distance, size
        self.scale, self.cx, self.cy = 1.0, 0.0, 0.0

    def raw(self, x, y, z):
        w, h, d = self.size
        x, y, z = x - w / 2, y - h / 2, z - d / 2           # z runs from the front (0) to the back
        x, z = x * math.cos(self.y) + z * math.sin(self.y), z * math.cos(self.y) - x * math.sin(self.y)
        y, z = y * math.cos(self.p) + z * math.sin(self.p), z * math.cos(self.p) - y * math.sin(self.p)
        f = self.dist / (self.dist + z)
        return x * f, -y * f

    def __call__(self, x, y, z):
        px, py = self.raw(x, y, z)
        return self.cx + px * self.scale, self.cy + py * self.scale

    def corners(self):
        w, h, d = self.size
        return [(x, y, z) for x in (0, w) for y in (0, h) for z in (0, d)]

    def fit(self, x0, y0, x1, y1):
        pts = [self.raw(*c) for c in self.corners()]
        ax, bx = min(p[0] for p in pts), max(p[0] for p in pts)
        ay, by = min(p[1] for p in pts), max(p[1] for p in pts)
        self.scale = min((x1 - x0) / (bx - ax), (y1 - y0) / (by - ay))
        self.cx = (x0 + x1) / 2 - (ax + bx) / 2 * self.scale
        self.cy = (y0 + y1) / 2 - (ay + by) / 2 * self.scale
        return self


def warp(img, tex, quad):
    """Paste a texture onto a quad (top-left, top-right, bottom-right, bottom-left)."""
    wide = max(math.dist(quad[0], quad[1]), math.dist(quad[3], quad[2]))
    high = max(math.dist(quad[0], quad[3]), math.dist(quad[1], quad[2]))
    tex = tex.resize((min(tex.width, int(wide * 1.2) + 2), min(tex.height, int(high * 1.2) + 2)), Image.LANCZOS)
    tw, th = tex.size
    src = [(0, 0), (tw, 0), (tw, th), (0, th)]
    a, b = [], []
    for (X, Y), (u, v) in zip(quad, src):
        a.append([X, Y, 1, 0, 0, 0, -u * X, -u * Y]); b.append(u)
        a.append([0, 0, 0, X, Y, 1, -v * X, -v * Y]); b.append(v)
    coeffs = np.linalg.solve(np.array(a, float), np.array(b, float))
    layer = tex.transform(img.size, Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    big = Image.new('L', (img.width * 2, img.height * 2), 0)
    ImageDraw.Draw(big).polygon([(x * 2, y * 2) for x, y in quad], fill=255)
    img.paste(layer, (0, 0), big.resize(img.size, Image.BOX))


def on_air(d, cx, cy, r, color, width):
    """Broadcast symbol: a dot with waves to the left and the right."""
    d.ellipse((cx - r * .17, cy - r * .17, cx + r * .17, cy + r * .17), fill=color)
    for k in (.55, 1):
        for a in (-50, 130):
            d.arc((cx - r * k, cy - r * k, cx + r * k, cy + r * k), a, a + 100, fill=color, width=int(width))


def brushed(w, h, top, bottom, strength):
    base = np.array(gradient(w, h, [(0, top), (1, bottom)]), float)
    noise = rng.normal(0, strength, (h, 1)) + rng.normal(0, strength * .35, (h, max(1, w // 60))).repeat(60, 1)[:, :w] \
        if w >= 60 else rng.normal(0, strength, (h, 1))
    if noise.shape[1] not in (1, w):
        noise = np.pad(noise, ((0, 0), (0, w - noise.shape[1])), 'edge')
    return Image.fromarray(np.clip(base + noise[..., None], 0, 255).astype('uint8'), 'RGB')


def display(w, h):
    """Colour display: cover with radio waves, station lines and a level bar. No readable text."""
    s = gradient(w, h, [(0, (18, 34, 92)), (.55, (62, 36, 120)), (1, (150, 48, 110))])
    d = ImageDraw.Draw(s)
    m = h * .09
    c = h * .5
    tile = gradient(int(c), int(c), [(0, (255, 176, 64)), (1, (232, 78, 72))])
    td = ImageDraw.Draw(tile)
    on_air(td, c / 2, c / 2, c * .34, 'white', c * .06)
    mask = Image.new('L', tile.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, c, c), c * .1, fill=255)
    s.paste(tile, (int(m), int(m * 1.5)), mask)
    x = m * 2 + c
    for i, (ww, col) in enumerate([(.92, (255, 255, 255)), (.66, (200, 205, 235)), (.8, (200, 205, 235))]):
        y = m * 1.9 + i * h * .155
        d.rounded_rectangle((x, y, x + (w - x - m) * ww, y + h * (.085 if i == 0 else .05)), h * .03, fill=col)
    n = 16
    bw = (w - 2 * m) / n
    for i in range(n):
        v = .06 + .17 * abs(math.sin(i * .9) * math.cos(i * .37 + .4))
        d.rounded_rectangle((m + i * bw, h - m - h * v, m + i * bw + bw * .6, h - m), bw * .2,
                            fill=lerp((90, 200, 250), (255, 176, 64), i / n))
    return s


def front_texture():
    w, h = int(W * PX), int(H * PX)
    t = brushed(w, h, (62, 63, 68), (24, 25, 28), 2.2)
    d = ImageDraw.Draw(t)
    mm = lambda *v: tuple(x * PX for x in v)
    d.rectangle(mm(0, 0, W, .9), fill=(128, 130, 138))
    d.rectangle(mm(0, H - .9, W, H), fill=(10, 10, 12))
    # power button with a light ring
    d.ellipse(mm(22, 24, 42, 44), fill=(16, 17, 19), outline=(92, 94, 101), width=int(.9 * PX))
    d.arc(mm(28, 30, 36, 38), 305, 235, fill=(120, 205, 255), width=int(1 * PX))
    d.line(mm(32, 28.6, 32, 33.5), fill=(120, 205, 255), width=int(1 * PX))
    # headphones and USB
    d.ellipse(mm(62, 29, 72, 39), fill=(6, 6, 7), outline=(120, 122, 128), width=int(1.2 * PX))
    d.rounded_rectangle(mm(84, 30, 99, 38), .8 * PX, fill=(6, 6, 7), outline=(110, 112, 118), width=int(.8 * PX))
    d.rectangle(mm(86, 31.6, 97, 34), fill=(52, 54, 60))
    # display behind glass
    d.rounded_rectangle(mm(132, 5, 262, 63), 2.5 * PX, fill=(7, 8, 10), outline=(78, 80, 86), width=int(.6 * PX))
    scr = display(int(112 * PX), int(48 * PX))
    t.paste(scr, (int(141 * PX), int(10 * PX)))
    sheen = Image.new('L', (w, h), 0)
    ImageDraw.Draw(sheen).polygon([*mm(132, 5), *mm(200, 5), *mm(168, 63), *mm(132, 63)], fill=20)
    t.paste(Image.new('RGB', (w, h), 'white'), (0, 0), sheen)
    # buttons
    for row in range(2):
        for col in range(3):
            x, y = 281 + col * 21, 20 + row * 17
            d.rounded_rectangle(mm(x, y, x + 15, y + 9), 2 * PX, fill=(14, 15, 17), outline=(104, 106, 113), width=int(.7 * PX))
            d.rounded_rectangle(mm(x + 5, y + 4, x + 10, y + 5), .4 * PX, fill=(190, 193, 200))
    return t


def draw_radio(img, cam):
    d = ImageDraw.Draw(img)
    # feet
    for fx in (34, W - 34):
        for fz in (D - 40, 26):
            pts = [cam(fx + 15 * math.cos(a), y, fz + 15 * math.sin(a)) for y in (-9, 2) for a in np.linspace(0, 2 * math.pi, 40)]
            hull = convex(pts)
            d.polygon(hull, fill=(15, 15, 17))
    # top, right side, front
    warp(img, brushed(int(W * 2), int(D * 2), (70, 72, 78), (104, 106, 113), 1.6),
         [cam(0, H, D), cam(W, H, D), cam(W, H, 0), cam(0, H, 0)])
    if cam.y > 0:
        side = brushed(int(D * 2), int(H * 4), (40, 41, 45), (18, 18, 21), 1.2)
        sd = ImageDraw.Draw(side)
        for i in range(16):
            x = D * 2 * (.45 + i * .026)
            sd.rounded_rectangle((x, H * 1.3, x + 6, H * 2.8), 3, fill=(9, 9, 10))
        warp(img, side, [cam(W, H, 0), cam(W, H, D), cam(W, 0, D), cam(W, 0, 0)])
    warp(img, front_texture(), [cam(0, H, 0), cam(W, H, 0), cam(W, 0, 0), cam(0, 0, 0)])
    # rotary knob, sticking out of the front
    kx, ky, r, depth = 385, H / 2, 24, 17
    ring = lambda rr, z: [cam(kx + rr * math.cos(a), ky + rr * math.sin(a), z) for a in np.linspace(0, 2 * math.pi, 120)]
    d.polygon(ring(r + 2.4, 0), fill=(8, 8, 10))
    steps = 34
    for i in range(steps):
        d.polygon(ring(r, -depth * i / steps), fill=lerp((34, 35, 39), (96, 98, 105), i / steps))
    face = ring(r, -depth)
    xs, ys = [p[0] for p in face], [p[1] for p in face]
    fw, fh = int(max(xs) - min(xs)) + 2, int(max(ys) - min(ys)) + 2
    yy, xx = np.mgrid[0:fh, 0:fw]
    ang = np.arctan2(yy - fh / 2, xx - fw / 2)
    v = 150 + 62 * np.cos(2 * (ang + 2.2)) + 18 * np.cos(4 * ang)
    metal = Image.fromarray(np.stack([v, v + 1, v + 6], -1).clip(0, 255).astype('uint8'), 'RGB')
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).polygon(face, fill=255)
    layer = Image.new('RGB', img.size)
    layer.paste(metal, (int(min(xs)), int(min(ys))))
    img.paste(layer, (0, 0), mask)
    d.line([*face, face[0]], fill=(214, 216, 222), width=max(1, int(.7 * cam.scale)))
    a = math.radians(118)
    d.line([cam(kx + 13 * math.cos(a), ky + 13 * math.sin(a), -depth), cam(kx + 20 * math.cos(a), ky + 20 * math.sin(a), -depth)],
           fill=(20, 20, 24), width=max(1, int(2.2 * cam.scale)))


def convex(points):
    pts = sorted(set(points))
    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]
    return half(pts) + half(reversed(pts))


# ---------------------------------------------------------------- driver image (white background)
def driver_image():
    s = 2000
    img = Image.new('RGB', (s, s), 'white')
    cam = Camera(27, 24).fit(s * .05, s * .05, s * .95, s * .95)
    base = [cam(-6, -9, -4), cam(W + 10, -9, -4), cam(W + 10, -9, D + 4), cam(-6, -9, D + 4)]
    shadow(img, base, s * .018, 120, (60, 62, 70))
    draw_radio(img, cam)
    # keep the border exactly white
    edge = int(s * .01)
    ImageDraw.Draw(img).rectangle((0, 0, s - 1, s - 1), outline='white', width=edge)
    return img


# ---------------------------------------------------------------- app image (the radio in use)
def speaker(img, x, base, w, h):
    d = ImageDraw.Draw(img)
    shadow(img, [(x - w * .05, base - h * .03), (x + w * 1.15, base - h * .03), (x + w * 1.25, base + h * .05), (x, base + h * .05)], w * .07, 150)
    body = gradient(w, h, [(0, (150, 96, 58)), (1, (104, 62, 36))])
    arr = np.array(body, float) + rng.normal(0, 5, (1, int(w), 1)).repeat(int(h), 0)
    img.paste(Image.fromarray(arr.clip(0, 255).astype('uint8')), (int(x), int(base - h)))
    d.rectangle((x, base - h, x + w, base), outline=(78, 46, 28), width=max(2, int(w * .012)))
    m = w * .08
    d.rounded_rectangle((x + m, base - h + m, x + w - m, base - m), w * .04, fill=(26, 26, 29))
    for cy, r in ((base - h * .73, w * .15), (base - h * .33, w * .31)):
        cx = x + w / 2
        for k, col in ((1, (58, 59, 64)), (.9, (17, 17, 19)), (.8, (44, 45, 50)), (.36, (70, 72, 78)), (.28, (30, 30, 34))):
            d.ellipse((cx - r * k, cy - r * k, cx + r * k, cy + r * k), fill=col)
        d.arc((cx - r * .7, cy - r * .7, cx + r * .7, cy + r * .7), 200, 260, fill=(96, 98, 106), width=max(2, int(r * .05)))


def leaf(d, x, y, length, angle, color, width=.3):
    a = math.radians(angle)
    pts = []
    for side in (1, -1):
        seq = np.linspace(0, 1, 16) if side == 1 else np.linspace(1, 0, 16)
        for t in seq:
            off = math.sin(math.pi * t) * length * width / 2 * side
            bend = t * t * length * .18 * (1 if math.cos(a) > 0 else -1)
            px = x + math.cos(a) * length * t - math.sin(a) * off + bend
            py = y - math.sin(a) * length * t - math.cos(a) * off + abs(bend) * .7
            pts.append((px, py))
    d.polygon(pts, fill=color)


def app_image():
    w, h = 2000, 1400
    top = h * .72
    # wall with morning light
    img = gradient(w, h, [(0, (238, 214, 186)), (.7, (222, 184, 150)), (1, (200, 160, 128))])
    d = ImageDraw.Draw(img)
    # window with a sunrise over the hills
    wx, wy, ww, wh = w * .1, h * .06, w * .42, h * .45
    sky = gradient(ww, wh, [(0, (112, 170, 222)), (.55, (252, 214, 160)), (1, (255, 178, 110))])
    sd = ImageDraw.Draw(sky)
    glow(sky, (ww * .56, wh * .36, ww * .84, wh * .36 + ww * .28), (255, 246, 214), ww * .04, 230)
    for col, base, amp, ph in (((142, 160, 150), .68, .05, .4), ((92, 128, 106), .78, .06, 1.9), ((58, 96, 74), .9, .04, 3.1)):
        pts = [(0, wh)] + [(ww * k / 40, wh * (base - amp * math.sin(k * .22 + ph) - amp * .4 * math.sin(k * .6 + ph))) for k in range(41)] + [(ww, wh)]
        sd.polygon(pts, fill=col)
    f = w * .011
    d.rectangle((wx - f * 1.6, wy - f * 1.6, wx + ww + f * 1.6, wy + wh + f * 1.6), fill=(252, 248, 242))
    img.paste(sky, (int(wx), int(wy)))
    d.rectangle((wx + ww / 2 - f / 2, wy, wx + ww / 2 + f / 2, wy + wh), fill=(252, 248, 242))
    d.rectangle((wx - f * 3, wy + wh + f * 1.2, wx + ww + f * 3, wy + wh + f * 3.4), fill=(255, 252, 247))
    # light falling on the wall
    beam = Image.new('L', (w, h), 0)
    ImageDraw.Draw(beam).polygon([(w * .58, 0), (w * .9, 0), (w * .78, top), (w * .46, top)], fill=70)
    img.paste(Image.new('RGB', (w, h), (255, 240, 212)), (0, 0), beam.filter(ImageFilter.GaussianBlur(50)))
    # shelf with books
    sy = h * .25
    d.rectangle((w * .62, sy, w * .95, sy + h * .018), fill=(140, 90, 56))
    shadow(img, [(w * .62, sy + h * .018), (w * .95, sy + h * .018), (w * .94, sy + h * .05), (w * .63, sy + h * .05)], 14, 60, (90, 50, 20))
    x = w * .64
    for bw, bh, col in ((.022, .15, (196, 72, 60)), (.016, .17, (44, 84, 110)), (.026, .14, (236, 190, 92)), (.018, .16, (92, 130, 112)), (.02, .15, (236, 226, 208)), (.015, .165, (150, 62, 84))):
        d.rectangle((x, sy - h * bh, x + w * bw, sy), fill=col)
        d.rectangle((x, sy - h * bh * .84, x + w * bw, sy - h * bh * .8), fill=lerp(col, (255, 255, 255), .45))
        x += w * bw + 2
    d.ellipse((w * .84, sy - h * .12, w * .9, sy - h * .12 + w * .06), outline=(120, 76, 46), width=12)
    d.rectangle((w * .866, sy - h * .037, w * .874, sy), fill=(120, 76, 46))
    # sideboard
    wood = np.array(gradient(w, h - top, [(0, (168, 112, 70)), (.12, (150, 98, 60)), (1, (112, 70, 42))]), float)
    wood += (rng.normal(0, 4.5, (wood.shape[0], 1, 1)) + rng.normal(0, 1.5, (wood.shape[0], w // 50, 1)).repeat(50, 1))
    img.paste(Image.fromarray(wood.clip(0, 255).astype('uint8')), (0, int(top)))
    edge = h * .9
    d.rectangle((0, edge, w, edge + 8), fill=(198, 140, 92))
    img.paste(gradient(w, h - edge - 8, [(0, (96, 58, 34)), (1, (72, 43, 26))]), (0, int(edge + 8)))
    for k in (.33, .67):
        d.line((w * k, edge + 8, w * k, h), fill=(52, 30, 18), width=6)
    # speakers, plant
    speaker(img, w * .055, h * .8, w * .145, h * .37)
    speaker(img, w * .8, h * .8, w * .145, h * .37)
    px, py = w * .68, h * .74
    for ang, ln, col in ((150, .2, (52, 108, 72)), (35, .2, (60, 120, 80)), (122, .25, (74, 138, 92)), (62, .25, (66, 128, 84)), (92, .28, (88, 152, 102)), (170, .14, (60, 118, 78)), (15, .14, (74, 138, 92))):
        leaf(d, px, py - h * .1, h * ln, ang, col)
    d.polygon([(px - w * .034, py - h * .11), (px + w * .034, py - h * .11), (px + w * .026, py + h * .0), (px - w * .026, py + h * .0)], fill=(240, 236, 228))
    d.rectangle((px - w * .037, py - h * .122, px + w * .037, py - h * .1), fill=(252, 249, 243))
    # the radio, large in front
    cam = Camera(12, 15).fit(w * .215, h * .6, w * .785, h * .885)
    base = [cam(-8, -9, -14), cam(W + 16, -9, -14), cam(W + 12, -9, D), cam(-8, -9, D)]
    shadow(img, base, 20, 190, (40, 20, 8))
    draw_radio(img, cam)
    # reflection of the display on the wood
    glow(img, (w * .38, h * .875, w * .56, h * .9), (150, 110, 190), 26, 90)
    # mug with steam
    mx, my, mw = w * .085, h * .935, w * .06
    shadow(img, [(mx - 10, my - 20), (mx + mw + 30, my - 20), (mx + mw + 40, my + 16), (mx, my + 16)], 14, 150, (40, 20, 8))
    d.arc((mx + mw * .72, my - h * .085, mx + mw * 1.35, my - h * .03), 270, 90, fill=(36, 92, 122), width=16)
    img.paste(gradient(mw, h * .1, [(0, (36, 92, 122)), (.5, (58, 132, 166)), (1, (30, 78, 106))], True), (int(mx), int(my - h * .1)))
    d.ellipse((mx, my - 14, mx + mw, my + 14), fill=(44, 106, 138))
    d.ellipse((mx, my - h * .1 - 16, mx + mw, my - h * .1 + 16), fill=(92, 164, 196))
    d.ellipse((mx + 9, my - h * .1 - 10, mx + mw - 9, my - h * .1 + 11), fill=(74, 42, 26))
    steam = Image.new('L', (w, h), 0)
    st = ImageDraw.Draw(steam)
    for off in (.3, .62):
        st.line([(mx + mw * off + math.sin(k * .5 + off * 7) * 13, my - h * .115 - k * 9) for k in range(18)], fill=150, width=15, joint='curve')
    img.paste(Image.new('RGB', (w, h), 'white'), (0, 0), steam.filter(ImageFilter.GaussianBlur(9)))
    return img


# ---------------------------------------------------------------- widget previews
def widget_preview(dark):
    s = 2048
    u = s / 1024
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    card = (52, 54, 60) if dark else (255, 255, 255)
    soft = (82, 85, 94) if dark else (226, 230, 238)
    line = (224, 227, 234) if dark else (96, 104, 122)
    box = (112 * u, 142 * u, 912 * u, 882 * u)
    sh = Image.new('L', (s, s), 0)
    ImageDraw.Draw(sh).rounded_rectangle((box[0], box[1] + 18 * u, box[2], box[3] + 18 * u), 84 * u, fill=90)
    img.paste(Image.new('RGBA', (s, s), (20, 26, 44, 255)), (0, 0), sh.filter(ImageFilter.GaussianBlur(24 * u)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(box, 84 * u, fill=card + (255,))
    R = lambda x0, y0, x1, y1, r, c: d.rounded_rectangle((x0 * u, y0 * u, x1 * u, y1 * u), r * u, fill=c + (255,))
    # cover with radio waves
    accent, warm = (0, 130, 250), (255, 150, 60)
    R(184, 214, 430, 460, 44, warm)
    on_air(d, 307 * u, 337 * u, 84 * u, (255, 255, 255, 255), 16 * u)
    R(478, 252, 800, 292, 20, line)
    R(478, 326, 700, 356, 15, soft)
    R(478, 392, 610, 440, 24, accent)
    R(628, 392, 720, 440, 24, soft)
    R(738, 392, 840, 440, 24, soft)
    # transport buttons
    for cx, r, c in ((300, 56, soft), (512, 76, accent), (724, 56, soft)):
        d.ellipse(((cx - r) * u, (590 - r) * u, (cx + r) * u, (590 + r) * u), fill=c + (255,))
    P = lambda pts, c: d.polygon([(x * u, y * u) for x, y in pts], fill=c + (255,))
    P([(492, 554), (492, 626), (550, 590)], (255, 255, 255))
    P([(316, 564), (316, 616), (280, 590)], line)
    P([(708, 564), (708, 616), (744, 590)], line)
    # volume
    R(184, 756, 840, 780, 12, soft)
    R(184, 756, 560, 780, 12, accent)
    d.ellipse((532 * u, 740 * u, 588 * u, 796 * u), fill=((240, 242, 246) if dark else (255, 255, 255)) + (255,), outline=accent + (255,), width=int(10 * u))
    return img


# ---------------------------------------------------------------- icons (line drawings, 960 x 960)
def svg(paths, stroke=34):
    body = '\n'.join(f'    {p}' for p in paths)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960">\n  <g fill="none" stroke="#000" '
            f'stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">\n{body}\n  </g>\n</svg>\n')


def app_icon():
    """A home that receives radio."""
    return svg([
        '<path d="M40 458 480 52l440 406"/>',
        '<path d="M142 372v500a36 36 0 0 0 36 36h604a36 36 0 0 0 36-36V372"/>',
        '<circle cx="480" cy="540" r="44"/>',
        '<path d="M480 584v324"/>',
        '<path d="M376 436a147 147 0 0 0 0 208M584 436a147 147 0 0 1 0 208"/>',
        '<path d="M295 355a262 262 0 0 0 0 370M665 355a262 262 0 0 1 0 370"/>',
    ], 40)


def driver_icon():
    """The radio seen from the right (slightly higher than in reality, so the details stay readable)."""
    w, h, dd = 430.0, 132.0, 250.0
    cam = Camera(30, 27, 1700, (w, h, dd)).fit(22, 22, 938, 938)
    p = lambda *c: '%.0f %.0f' % cam(*c)
    poly = lambda pts: '<path d="M' + 'L'.join(p(*c) for c in pts) + 'z"/>'
    circ = lambda x, y, r: '<path d="M' + 'L'.join(p(x + r * math.cos(a), y + r * math.sin(a), 0) for a in np.linspace(0, 2 * math.pi, 37)[:-1]) + 'z"/>'
    return svg([
        poly([(0, h, 0), (w, h, 0), (w, 0, 0), (0, 0, 0)]),
        '<path d="M' + 'L'.join(p(*c) for c in [(0, h, 0), (0, h, dd), (w, h, dd), (w, h, 0)]) + '"/>',
        '<path d="M' + 'L'.join(p(*c) for c in [(w, h, dd), (w, 0, dd), (w, 0, 0)]) + '"/>',
        poly([(44, 104, 0), (226, 104, 0), (226, 28, 0), (44, 28, 0)]),
        circ(346, 66, 42),
        f'<path d="M{p(346, 82, 0)}L{p(346, 102, 0)}"/>',
    ], 26)


# ---------------------------------------------------------------- write / check
def photo(name):
    for ext in ('png', 'jpg', 'jpeg'):
        p = os.path.join(ROOT, 'scripts', 'photos', f'{name}.{ext}')
        if os.path.exists(p):
            print('using own photo', os.path.relpath(p, ROOT))
            return ImageOps.exif_transpose(Image.open(p)).convert('RGBA')
    return None


def on_white(pic):
    """Crop a photo to its subject and centre it on a white square."""
    flat = Image.new('RGBA', pic.size, 'white')
    flat.alpha_composite(pic)
    flat = flat.convert('RGB')
    diff = ImageChops.difference(flat, Image.new('RGB', flat.size, 'white')).convert('L').point(lambda v: 255 if v > 12 else 0)
    flat = flat.crop(diff.getbbox() or (0, 0, *flat.size))
    flat.thumbnail((1840, 1840), Image.LANCZOS)
    out = Image.new('RGB', (2000, 2000), 'white')
    out.paste(flat, ((2000 - flat.width) // 2, (2000 - flat.height) // 2))
    return out


def save(img, rel, size):
    p = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    img.resize(size, Image.LANCZOS).save(p, optimize=True)
    print('wrote', rel, size)


def save_text(text, rel):
    with open(os.path.join(ROOT, rel), 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    print('wrote', rel)


def draw():
    pic = photo('app')
    app = ImageOps.fit(pic.convert('RGB'), (2000, 1400), Image.LANCZOS) if pic else app_image()
    pic = photo('driver')
    drv = on_white(pic) if pic else driver_image()
    for name, size in APP_SIZES.items():
        save(app, f'assets/images/{name}.png', size)
    for name, size in DRIVER_SIZES.items():
        save(drv, f'drivers/radio/assets/images/{name}.png', size)
    save(widget_preview(False), 'widgets/noxon/preview-light.png', (1024, 1024))
    save(widget_preview(True), 'widgets/noxon/preview-dark.png', (1024, 1024))
    save_text(app_icon(), 'assets/icon.svg')
    save_text(driver_icon(), 'drivers/radio/assets/icon.svg')


def check():
    bad = []
    def expect(ok, msg):
        if not ok:
            bad.append(msg)
    def load(rel):
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p):
            bad.append(f'{rel}: missing')
            return None
        return Image.open(p)
    for folder, sizes in (('assets/images', APP_SIZES), ('drivers/radio/assets/images', DRIVER_SIZES)):
        for name, size in sizes.items():
            rel = f'{folder}/{name}.png'
            im = load(rel)
            if im is None:
                continue
            expect(im.size == size, f'{rel}: is {im.size}, must be {size}')
            if folder.startswith('drivers'):
                a = np.array(im.convert('RGB'))
                border = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
                expect((border >= 250).all(), f'{rel}: background is not white')
    for theme in ('light', 'dark'):
        rel = f'widgets/noxon/preview-{theme}.png'
        im = load(rel)
        if im is not None:
            expect(im.size == (1024, 1024), f'{rel}: is {im.size}, must be 1024 x 1024')
            a = np.array(im.convert('RGBA'))[..., 3]
            expect(max(a[0, 0], a[0, -1], a[-1, 0], a[-1, -1]) == 0, f'{rel}: background is not transparent')
    icons = {}
    for rel in ('assets/icon.svg', 'drivers/radio/assets/icon.svg'):
        with open(os.path.join(ROOT, rel), encoding='utf-8') as f:
            icons[rel] = f.read()
        expect('viewBox="0 0 960 960"' in icons[rel], f'{rel}: canvas is not 960 x 960')
        expect(not re.search(r'fill="(?!none)|[gG]radient|<image|<metadata|<text', icons[rel]), f'{rel}: must be a plain line drawing')
    expect(len(set(icons.values())) == len(icons), 'the driver icon is the same as the app icon')
    print('\n'.join('FAIL  ' + b for b in bad) if bad else 'Artwork OK: sizes, white driver background, transparent previews, line icons')
    return not bad


if __name__ == '__main__':
    if '--check' not in sys.argv:
        draw()
    sys.exit(0 if check() else 1)
