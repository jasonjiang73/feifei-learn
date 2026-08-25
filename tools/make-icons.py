#!/usr/bin/env python3
"""Generate the extension icons.

Kept as a script rather than checked-in binaries so the colours and shapes can
be adjusted and re-rendered. No image library is needed: PNG is just
zlib-compressed scanlines, and the shapes are sampled analytically with 4x
supersampling for antialiasing.

    ./tools/make-icons.py            # writes icons/icon{16,32,48,128}.png
"""

import os
import struct
import zlib

SIZES = (16, 32, 48, 128)
SUPERSAMPLE = 4
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")

# Swedish flag blue and yellow, with the English line in white: the two bars
# read as a bilingual subtitle pair even at 16px.
BACKGROUND = (0, 106, 167)
SWEDISH_BAR = (254, 204, 0)
ENGLISH_BAR = (255, 255, 255)

# All geometry in normalised 0..1 coordinates: (x0, y0, x1, y1, radius).
PANEL = (0.0, 0.0, 1.0, 1.0, 0.22)
BARS = (
    ((0.25, 0.45, 0.75, 0.575, 0.062), SWEDISH_BAR),
    ((0.16, 0.645, 0.84, 0.795, 0.075), ENGLISH_BAR),
)


def inside_rounded_rect(px, py, rect):
    """Standard rounded-rectangle test: clamp the point to the inner rect that
    the corner circles are centred on, then compare against the radius."""
    x0, y0, x1, y1, r = rect
    if not (x0 <= px <= x1 and y0 <= py <= y1):
        return False
    cx = min(max(px, x0 + r), x1 - r)
    cy = min(max(py, y0 + r), y1 - r)
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r


def sample(px, py):
    """Colour and coverage at a point, as (r, g, b, a) with a in {0, 255}."""
    if not inside_rounded_rect(px, py, PANEL):
        return (0, 0, 0, 0)
    for rect, colour in BARS:
        if inside_rounded_rect(px, py, rect):
            return (*colour, 255)
    return (*BACKGROUND, 255)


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
