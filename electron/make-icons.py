#!/usr/bin/env python3
"""Generate the Electron desktop icons from the Omni mark (ShellMark geometry).

The mark is the 48-grid drawing in `src/app/ShellMark.tsx`: an outer ring
(centre 24,24 radius 17, stroke 2.6), a centre dot (r 3.4) and three satellites
(r 2) at (41,24), (15.5,39.2), (15.5,8.8). Python's standard library is enough to
rasterise it with 8x supersampling, so the assets can be regenerated anywhere:

    python electron/make-icons.py

Outputs (committed next to this script):
    electron/tray.png   32x32  brand-blue mark on a transparent background
    electron/icon.png  256x256 white mark on a rounded brand-blue tile (window / taskbar)
"""

import math
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))

BRAND = (0x25, 0x63, 0xEB)  # --accent
WHITE = (0xFF, 0xFF, 0xFF)

CENTRE = (24.0, 24.0)
RING = 17.0
RING_HALF = 1.3  # stroke 2.6
DOT = 3.4
SATELLITE = 2.0
SATELLITES = [(41.0, 24.0), (15.5, 39.2), (15.5, 8.8)]


def mark_alpha(x, y):
    """Coverage in [0,1] of the mark at mark-space point (x, y) on the 48 grid."""
    def dot(cx, cy, radius):
        return math.hypot(x - cx, y - cy) <= radius

    if dot(CENTRE[0], CENTRE[1], DOT):
        return True
    if abs(math.hypot(x - CENTRE[0], y - CENTRE[1]) - RING) <= RING_HALF:
        return True
    return any(dot(cx, cy, SATELLITE) for cx, cy in SATELLITES)


def rounded_rect(x, y, w, h, radius):
    if x < 0 or y < 0 or x > w or y > h:
        return False
    cx = min(max(x, radius), w - radius)
    cy = min(max(y, radius), h - radius)
    return math.hypot(x - cx, y - cy) <= radius


def render(size, background, foreground, mark_scale, supersample=8):
    """Rasterise RGBA pixels with supersampled coverage."""
    pixels = [[(0, 0, 0, 0)] * size for _ in range(size)]
    for py in range(size):
        for px in range(size):
            mark_hits = 0
            bg_hits = 0
            for sy in range(supersample):
                for sx in range(supersample):
                    fx = px + (sx + 0.5) / supersample
                    fy = py + (sy + 0.5) / supersample
                    if background is not None and rounded_rect(fx, fy, size, size, size * 0.225):
                        bg_hits += 1
                    # mark is centred; coordinates in the 48 grid
                    mx = (fx - size / 2.0) / mark_scale + 24.0
                    my = (fy - size / 2.0) / mark_scale + 24.0
                    if mark_alpha(mx, my):
                        mark_hits += 1
            total = supersample * supersample
            bg_a = bg_hits / total
            fg_a = mark_hits / total
            # foreground over background
            out_a = fg_a + bg_a * (1 - fg_a)
            if out_a <= 0:
                pixels[py][px] = (0, 0, 0, 0)
                continue
            r = (foreground[0] * fg_a + (background[0] if background else 0) * bg_a * (1 - fg_a)) / out_a
            g = (foreground[1] * fg_a + (background[1] if background else 0) * bg_a * (1 - fg_a)) / out_a
            b = (foreground[2] * fg_a + (background[2] if background else 0) * bg_a * (1 - fg_a)) / out_a
            pixels[py][px] = (round(r), round(g), round(b), round(out_a * 255))
    return pixels


def write_png(path, pixels):
    height = len(pixels)
    width = len(pixels[0])

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    for row in pixels:
        raw.append(0)  # filter type 0
        for r, g, b, a in row:
            raw.extend((r, g, b, a))
    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    png += chunk(b'IEND', b'')
    with open(path, 'wb') as handle:
        handle.write(png)


def main():
    # Tray: 32px, transparent background, brand-blue mark (scale 0.62 -> 30px tall).
    tray = render(32, None, BRAND, mark_scale=0.62)
    write_png(os.path.join(HERE, 'tray.png'), tray)

    # Window / taskbar: 256px, white mark on a rounded brand-blue tile.
    icon = render(256, BRAND, WHITE, mark_scale=3.3)
    write_png(os.path.join(HERE, 'icon.png'), icon)
    print('wrote', os.path.join(HERE, 'tray.png'), 'and', os.path.join(HERE, 'icon.png'))


if __name__ == '__main__':
    main()
