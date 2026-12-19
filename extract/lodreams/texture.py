"""Texture2D from the game's UE3 packages to RGBA images.

Mip data is UE3 bulk data, compressed with LZO1X in 128 KiB chunks, stored in
Xbox 360 tiled layout with 16-bit byte order.
"""
from __future__ import annotations

import io
import struct

from .ue3 import MAGIC, Package, Reader

# UE3 EPixelFormat values seen in the game, with bytes per 4x4 block (or per pixel).
FORMATS = {5: ("DXT1", 8, True), 6: ("DXT3", 16, True), 7: ("DXT5", 16, True), 2: ("A8R8G8B8", 4, False),
           3: ("G8", 1, False)}

BULK_COMPRESSED_ZLIB, BULK_COMPRESSED_LZO, BULK_COMPRESSED_LZX = 0x02, 0x10, 0x80


def lzo1x_decompress(src: bytes, out_size: int) -> bytes:
    """LZO1X decompression (port of the Linux kernel's lzo1x_decompress_safe)."""
    out = bytearray()
    ip, state = 0, 0

    def literals(n):
        nonlocal ip
        out.extend(src[ip:ip + n]); ip += n

    def match(distance, length):
        start = len(out) - distance
        if start < 0:
            raise ValueError("LZO back-reference before start")
        if distance >= length:
            out.extend(out[start:start + length])
        else:
            for k in range(length):
                out.append(out[start + k])

    if src[0] > 17:
        t = src[0] - 17; ip = 1
        literals(t)
        state = t if t < 4 else 4
    while True:
        t = src[ip]; ip += 1
        if t < 16:
            if state == 0:
                if t == 0:
                    while src[ip] == 0:
                        t += 255; ip += 1
                    t += 15 + src[ip]; ip += 1
                literals(t + 3)
                state = 4
                continue
            nxt = t & 3
            if state != 4:
                match(1 + (t >> 2) + (src[ip] << 2), 2)
            else:
                match(1 + 0x800 + (t >> 2) + (src[ip] << 2), 3)
            ip += 1
        elif t >= 64:
            nxt = t & 3
            match(1 + ((t >> 2) & 7) + (src[ip] << 3), (t >> 5) + 1)
            ip += 1
        elif t >= 32:
            length = (t & 31) + 2
            if length == 2:
                while src[ip] == 0:
                    length += 255; ip += 1
                length += 31 + src[ip]; ip += 1
            word = src[ip] | src[ip + 1] << 8; ip += 2
            nxt = word & 3
            match(1 + (word >> 2), length)
        else:
            high = (t & 8) << 11
            length = (t & 7) + 2
            if length == 2:
                while src[ip] == 0:
                    length += 255; ip += 1
                length += 7 + src[ip]; ip += 1
            word = src[ip] | src[ip + 1] << 8; ip += 2
            nxt = word & 3
            distance = high + (word >> 2)
            if distance == 0:
                break  # end of stream
            match(distance + 0x4000, length)
        state = nxt
        literals(nxt)
    if len(out) != out_size:
        raise ValueError(f"LZO size {len(out)} != {out_size}")
    return bytes(out)


def bulk_data(r: Reader) -> bytes:
    """One UE3 bulk data record (header + inline payload), decompressed."""
    flags, count, size, _offset = r.u32(), r.u32(), r.u32(), r.u32()
    payload = r.take(size)
    if not flags & (BULK_COMPRESSED_ZLIB | BULK_COMPRESSED_LZO | BULK_COMPRESSED_LZX):
        return payload
    if not flags & BULK_COMPRESSED_LZO:
        raise ValueError(f"unsupported bulk compression {flags:#x}")
    c = Reader(payload)
    if c.u32() != MAGIC:
        raise ValueError("bad compressed chunk tag")
    chunk, _packed, total = c.u32(), c.u32(), c.u32()
    blocks = []
    remaining = total
    while remaining > 0:
        packed, unpacked = c.u32(), c.u32()
        blocks.append((packed, unpacked)); remaining -= unpacked
    out = bytearray()
    for packed, unpacked in blocks:
        out += lzo1x_decompress(c.take(packed), unpacked)
    if len(out) != count:
        raise ValueError("bulk size mismatch")
    return bytes(out)


def tiled_offset(x: int, y: int, width: int, log_bpp: int) -> int:
    """Xbox 360 XGAddress2DTiledOffset: element index of (x, y) in a tiled surface."""
    aligned = (width + 31) & ~31
    macro = ((x >> 5) + (y >> 5) * (aligned >> 5)) << (log_bpp + 7)
    micro = ((x & 7) + ((y & 6) << 2)) << log_bpp
    offset = macro + ((micro & ~0xF) << 1) + (micro & 0xF) + ((y & 8) << (3 + log_bpp)) + ((y & 1) << 4)
    return (((offset & ~0x1FF) << 3) + ((offset & 0x1C0) << 2) + (offset & 0x3F) + ((y & 16) << 7)
            + (((((y & 8) >> 2) + (x >> 3)) & 3) << 6)) >> log_bpp


def untile(data: bytes, width: int, height: int, element: int) -> bytes:
    """Linear copy of a tiled surface; width/height in elements (blocks or pixels)."""
    log_bpp = element.bit_length() - 1
    aligned_w, aligned_h = (width + 31) & ~31, (height + 31) & ~31
    if len(data) < aligned_w * aligned_h * element:
        data = data.ljust(aligned_w * aligned_h * element, b"\0")
    out = bytearray(width * height * element)
    for y in range(height):
        row = y * width * element
        for x in range(width):
            src = tiled_offset(x, y, aligned_w, log_bpp) * element
            if src + element > len(data):
                raise ValueError("tiled offset outside texture data")
            out[row + x * element: row + (x + 1) * element] = data[src:src + element]
    return bytes(out)


def swap16(data: bytes) -> bytes:
    b = bytearray(data)
    b[0::2], b[1::2] = data[1::2], data[0::2]
    return bytes(b)


def dds(fourcc: bytes, width: int, height: int, payload: bytes) -> bytes:
    header = struct.pack("<4s7I44x8I5I", b"DDS ", 124, 0x1007 | 0x80000, height, width, len(payload), 0, 1,
                         32, 0x4, struct.unpack("<I", fourcc)[0], 0, 0, 0, 0, 0,  # pixel format
                         0x1000, 0, 0, 0, 0)
    return header + payload


def decode(package: Package, export: dict):
    """(PIL.Image RGBA, info) for a Texture2D export: mip 0 only."""
    from PIL import Image
    props = package.props(export)
    width, height, fmt = props["SizeX"], props["SizeY"], props.get("Format", 2)
    name, element, compressed = FORMATS[fmt]
    r = Reader(package.data, props["_tail"], export["offset"] + export["size"])
    bulk_data(r)  # source art, empty in cooked packages
    if r.u32() < 1:
        raise ValueError("texture has no mips")
    data = bulk_data(r)
    if compressed:
        bw, bh = max(1, width // 4), max(1, height // 4)
        linear = swap16(untile(data, bw, bh, element))
        image = Image.open(io.BytesIO(dds(name.encode(), width, height, linear))).convert("RGBA")
    elif fmt == 2:
        linear = untile(data, width, height, 4)  # big-endian ARGB words
        image = Image.frombytes("RGBA", (width, height), linear, "raw", "ARGB")
    else:
        image = Image.frombytes("L", (width, height), untile(data, width, height, 1)).convert("RGBA")
    info = dict(name=export["name"], width=width, height=height, format=name,
                source=props.get("SourceFilePath", ""))
    return image, info
