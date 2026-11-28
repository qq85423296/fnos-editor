#!/usr/bin/env python3
"""Generate the fnOS editor icon without external imaging dependencies."""
from pathlib import Path
import math
import struct
import zlib

ROOT = Path(__file__).resolve().parents[1] / "packaging" / "fnos"


def distance_to_segment(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    length = dx * dx + dy * dy
    if not length:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def icon(size):
    pixels = bytearray()
    for y in range(size):
        for x in range(size):
            nx, ny = (x + 0.5) / size, (y + 0.5) / size
            corner = 0.21
            cx, cy = min(nx, 1 - nx), min(ny, 1 - ny)
            if cx < corner and cy < corner and math.hypot(cx - corner, cy - corner) > corner:
                pixels.extend((0, 0, 0, 0))
                continue
            ratio = ny
            rgb = tuple(round(a + (b - a) * ratio) for a, b in zip((22, 118, 201), (14, 100, 177)))
            bracket = min(
                distance_to_segment(nx, ny, 0.39, 0.29, 0.22, 0.50),
                distance_to_segment(nx, ny, 0.22, 0.50, 0.39, 0.71),
                distance_to_segment(nx, ny, 0.61, 0.29, 0.78, 0.50),
                distance_to_segment(nx, ny, 0.78, 0.50, 0.61, 0.71),
            )
            slash = distance_to_segment(nx, ny, 0.56, 0.25, 0.44, 0.75)
            if bracket < 0.044:
                rgb = (255, 255, 255)
            elif slash < 0.032:
                rgb = (190, 228, 255)
            pixels.extend((*rgb, 255))
    return pixels


def png(size, pixels):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + pixels[y * size * 4:(y + 1) * size * 4] for y in range(size))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def write(path, size):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png(size, icon(size)))


for size in (64, 256):
    write(ROOT / f"ICON_{size if size != 64 else ''}.PNG" if size == 256 else ROOT / "ICON.PNG", size)
for size in (16, 24, 32, 48, 64, 72, 96, 256):
    write(ROOT / "app" / "ui" / "images" / f"icon_{size}.png", size)
write(ROOT / "app" / "ui" / "images" / "icon_{0}.png", 64)
