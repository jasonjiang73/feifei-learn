#!/usr/bin/env python3
"""Resize a master icon into the sizes the manifest declares.

    ./tools/import-icon.py                              # uses the default master
    ./tools/import-icon.py path/to/master.png
    ./tools/import-icon.py --preview /tmp/zoom          # also write magnified checks

Resizing goes through sips, which is the only rasteriser on a stock macOS. The
preview mode decodes the results back and magnifies them with nearest
neighbour, because a 16px icon cannot be judged at 16px and any smooth upscale
would hide exactly the mush it is meant to reveal.
"""

import os
import struct
import subprocess
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "icons")
DEFAULT_MASTER = os.path.join(ICONS, "cat-icon-sweden-512.png")
SIZES = (16, 32, 48, 128)
PREVIEW_TARGET = 192  # magnify each size to roughly this, for eyeballing


def resize(master, size, out_path):
    subprocess.run(
        ["sips", "-z", str(size), str(size), master, "--out", out_path],
        check=True, capture_output=True,
    )


# ------------------------------------------------------------------ png io

def read_png(path):
    """Minimal PNG reader: 8-bit RGB or RGBA, no interlacing. Returns
    (width, height, rgba bytearray)."""
    data = open(path, "rb").read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path} is not a PNG")

    pos, idat, width, height, colour_type = 8, b"", None, None, None
    while pos < len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        tag = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        if tag == b"IHDR":
            width, height, depth, colour_type = struct.unpack(">IIBB", body[:10])
            if depth != 8 or colour_type not in (2, 6):
                raise ValueError(f"unsupported PNG: depth={depth} colour_type={colour_type}")
        elif tag == b"IDAT":
            idat += body
        elif tag == b"IEND":
            break
        pos += 12 + length

    channels = 4 if colour_type == 6 else 3
    raw = zlib.decompress(idat)
    stride = width * channels

    rgba = bytearray(width * height * 4)
    previous = bytearray(stride)
    offset = 0

    for y in range(height):
        filter_type = raw[offset]
        offset += 1
        line = bytearray(raw[offset:offset + stride])
        offset += stride

        for x in range(stride):
            left = line[x - channels] if x >= channels else 0
            up = previous[x]
            up_left = previous[x - channels] if x >= channels else 0

            if filter_type == 1:
                line[x] = (line[x] + left) & 0xFF
            elif filter_type == 2:
                line[x] = (line[x] + up) & 0xFF
            elif filter_type == 3:
                line[x] = (line[x] + (left + up) // 2) & 0xFF
            elif filter_type == 4:
                estimate = left + up - up_left
                da, db, dc = abs(estimate - left), abs(estimate - up), abs(estimate - up_left)
                nearest = left if (da <= db and da <= dc) else (up if db <= dc else up_left)
                line[x] = (line[x] + nearest) & 0xFF

        for x in range(width):
            src, dst = x * channels, (y * width + x) * 4
            rgba[dst:dst + 3] = line[src:src + 3]
            rgba[dst + 3] = line[src + 3] if channels == 4 else 255

        previous = line

    return width, height, rgba


def write_png(path, width, height, rgba):
    def chunk(tag, body):
        payload = tag + body
        return struct.pack(">I", len(body)) + payload + struct.pack(">I", zlib.crc32(payload) & 0xFFFFFFFF)

    stride = width * 4
    raw = b"".join(b"\x00" + bytes(rgba[y * stride:(y + 1) * stride]) for y in range(height))

    blob = b"\x89PNG\r\n\x1a\n"
    blob += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    blob += chunk(b"IDAT", zlib.compress(raw, 9))
    blob += chunk(b"IEND", b"")
    open(path, "wb").write(blob)


def magnify(path, out_path):
    width, height, rgba = read_png(path)
    factor = max(1, PREVIEW_TARGET // width)
    big = width * factor

    out = bytearray(big * big * 4)
    for y in range(big):
        row = (y // factor) * width
        for x in range(big):
            src = (row + x // factor) * 4
            dst = (y * big + x) * 4
            out[dst:dst + 4] = rgba[src:src + 4]

    write_png(out_path, big, big, out)
    return big


def main():
    args = [a for a in sys.argv[1:]]
    preview_dir = None
    if "--preview" in args:
        i = args.index("--preview")
        preview_dir = args[i + 1]
        del args[i:i + 2]

    master = args[0] if args else DEFAULT_MASTER
    if not os.path.exists(master):
        print(f"master not found: {master}", file=sys.stderr)
        return 1

    width, height, _ = read_png(master)
    if width != height:
        print(f"warning: master is {width}x{height}, not square; sips will distort it", file=sys.stderr)

    os.makedirs(ICONS, exist_ok=True)
    for size in SIZES:
        out_path = os.path.join(ICONS, f"icon{size}.png")
        resize(master, size, out_path)
        print(f"  icon{size}.png  ({os.path.getsize(out_path)} bytes)")

        if preview_dir:
            os.makedirs(preview_dir, exist_ok=True)
            zoom_path = os.path.join(preview_dir, f"zoom{size}.png")
            shown = magnify(out_path, zoom_path)
            print(f"    preview {zoom_path} ({size}px at {shown}px)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
