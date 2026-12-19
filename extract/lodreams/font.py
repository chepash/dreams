"""UE3 bitmap fonts (UFont): glyph rectangles on texture pages + character remap."""
from __future__ import annotations

import struct

from .ue3 import Package, Reader


def font(package: Package, export: dict) -> dict:
    """{name, kerning, pages: [texture names], glyphs: {char: [u, v, w, h, page]}}."""
    props = package.props(export)
    r = Reader(package.data, props["_tail"], export["offset"] + export["size"])
    # Native data repeats the glyph array and textures, then kerning, the remap map and IsRemapped.
    chars = []
    for _ in range(r.u32()):
        u, v, w, h = struct.unpack(">4i", r.take(16))
        chars.append([u, v, w, h, r.take(1)[0]])
    pages = [package.ref(r.i32()).name for _ in range(r.u32())]
    kerning = r.i32()
    remap = {}
    for _ in range(r.u32()):
        code, index = struct.unpack(">HH", r.take(4))
        remap[code] = index
    remapped = r.u32()
    if remapped:
        glyphs = {chr(code): chars[index] for code, index in sorted(remap.items()) if index < len(chars)}
    else:
        glyphs = {chr(code): c for code, c in enumerate(chars)}
    return {"name": export["name"], "kerning": kerning, "pages": pages, "glyphs": glyphs}
