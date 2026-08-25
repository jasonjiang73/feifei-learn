#!/usr/bin/env python3
"""Generate the extension icons.

A flat, hand-drawn reading of the cat the extension is named after: grey mask,
cream muzzle, pink nose, and the pale blue eyes that are the whole point. Only
the head is drawn -- body and tail turn to mush at 16px, the size that matters
most.

Kept as a script rather than checked-in binaries so the shapes and colours stay
editable. No image library is needed: PNG is just zlib-compressed scanlines,
and every shape is sampled analytically with 4x supersampling for antialiasing.

    ./tools/make-icons.py            # writes icons/icon{16,32,48,128}.png
"""

import os
import struct
import zlib

SIZES = (16, 32, 48, 128)
SUPERSAMPLE = 4
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")

BACKDROP = (0, 106, 167)      # Swedish blue, and good contrast for a pale cat
FUR_GREY = (138, 132, 128)
FUR_CREAM = (240, 233, 222)
EAR_PINK = (206, 160, 162)
NOSE_PINK = (226, 158, 160)
EYE_BLUE = (79, 163, 227)
PUPIL = (32, 44, 58)


# ------------------------------------------------------------------- shapes
# Every shape is a predicate over normalised 0..1 coordinates, so they compose
# by painting in order without any rasteriser.

def rounded_rect(x0, y0, x1, y1, r):
    def inside(px, py):
        if not (x0 <= px <= x1 and y0 <= py <= y1):
            return False
        cx = min(max(px, x0 + r), x1 - r)
        cy = min(max(py, y0 + r), y1 - r)
        return (px - cx) ** 2 + (py - cy) ** 2 <= r * r
    return inside


def ellipse(cx, cy, rx, ry):
    def inside(px, py):
        return ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1.0
    return inside


def triangle(a, b, c):
    def side(p, q, r):
        return (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])

    def inside(px, py):
        p = (px, py)
        d1, d2, d3 = side(p, a, b), side(p, b, c), side(p, c, a)
        has_neg = d1 < 0 or d2 < 0 or d3 < 0
        has_pos = d1 > 0 or d2 > 0 or d3 > 0
        return not (has_neg and has_pos)
    return inside


# ------------------------------------------------------------------- artwork

PANEL = rounded_rect(0.0, 0.0, 1.0, 1.0, 0.22)

# Painted back to front.
LAYERS = [
    (triangle((0.27, 0.10), (0.19, 0.47), (0.47, 0.33)), FUR_GREY),   # left ear
    (triangle((0.73, 0.10), (0.81, 0.47), (0.53, 0.33)), FUR_GREY),   # right ear
    (triangle((0.29, 0.19), (0.25, 0.42), (0.42, 0.34)), EAR_PINK),   # left inner
    (triangle((0.71, 0.19), (0.75, 0.42), (0.58, 0.34)), EAR_PINK),   # right inner

    (ellipse(0.50, 0.56, 0.325, 0.295), FUR_GREY),                    # head
    # Cream sits low: in the photo the grey mask owns the forehead and the eyes,
    # and the cream is muzzle, chin and the ruff at the sides.
    (ellipse(0.50, 0.735, 0.205, 0.115), FUR_CREAM),                  # muzzle
    (ellipse(0.31, 0.700, 0.095, 0.105), FUR_CREAM),                  # left ruff
    (ellipse(0.69, 0.700, 0.095, 0.105), FUR_CREAM),                  # right ruff

    (ellipse(0.375, 0.525, 0.083, 0.093), EYE_BLUE),
    (ellipse(0.625, 0.525, 0.083, 0.093), EYE_BLUE),
    (ellipse(0.375, 0.530, 0.032, 0.055), PUPIL),
    (ellipse(0.625, 0.530, 0.032, 0.055), PUPIL),

    (triangle((0.458, 0.672), (0.542, 0.672), (0.500, 0.722)), NOSE_PINK),
]


def sample(px, py):
    """Colour and coverage at a point, as (r, g, b, a) with a in {0, 255}."""
    if not PANEL(px, py):
        return (0, 0, 0, 0)
    for shape, colour in reversed(LAYERS):
        if shape(px, py):
            return (*colour, 255)
    return (*BACKDROP, 255)


# ---------------------------------------------------------------- rendering

def render(size):
    """Render at size*SUPERSAMPLE and box-filter down, so edges antialias."""
    hi = size * SUPERSAMPLE
    pixels = bytearray(size * size * 4)

    for y in range(size):
        for x in range(size):
            r = g = b = a = 0
            for sy in range(SUPERSAMPLE):
                for sx in range(SUPERSAMPLE):
                    px = (x * SUPERSAMPLE + sx + 0.5) / hi
                    py = (y * SUPERSAMPLE + sy + 0.5) / hi
                    sr, sg, sb, sa = sample(px, py)
                    # Weight colour by coverage so transparent samples do not
                    # drag the edge pixels toward black.
                    r += sr * sa
                    g += sg * sa
                    b += sb * sa
                    a += sa

            offset = (y * size + x) * 4
            if a:
                pixels[offset] = round(r / a)
                pixels[offset + 1] = round(g / a)
                pixels[offset + 2] = round(b / a)
                pixels[offset + 3] = round(a / (SUPERSAMPLE * SUPERSAMPLE))
    return pixels


def write_png(path, size, pixels):
    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    stride = size * 4
    # Filter byte 0 (None) in front of every scanline.
    raw = b"".join(b"\x00" + bytes(pixels[y * stride:(y + 1) * stride]) for y in range(size))

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")

    with open(path, "wb") as handle:
        handle.write(png)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        write_png(path, size, render(size))
        print(f"  {path}  ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main()
