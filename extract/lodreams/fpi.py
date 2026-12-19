"""LO.fpi file index of the .fpd archives.

read_fpi() is copied from LostOdysseyRecomp tools/asset_inventory/inventory.py (GPL-3.0).
"""
import hashlib
import struct
from pathlib import Path

ARCHIVES = ("LO.fpd", "xenon_chr.fpd", "xenon_event.fpd", "xenon_field.fpd",
            "xenon_obj.fpd", "xenon_scr.fpd", "xenon_sys.fpd", "xenon_vfx.fpd",
            "xenon_world.fpd", "xenon_battle.fpd", "xenon_loc.fpd", "xenon_mov.fpd", "xenon_snd.fpd")
ALPHABET = "\0" + "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_.\\"
SUFFIXES = ("", "_sndw", "_scrw", "_mapw", "_lvdw", "_navw", "_colw", "_camw",
            "_map", "_cam", "_bx", "_mw", "_a", "_d", "_f", "_m", "_p", "_u", "_w", "_0", "_1", "_2", "_00", "_01",
            "_0mw", "_nav", "_elgt", "_000a0", "_010a0", "_020a0", "_030a0", "_040a0")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_fpi(disc: Path):
    """Decode the loader's packed filename dictionary and reconcile every record."""
    data = (disc / "LO.fpi").read_bytes()
    require(64 <= len(data) <= 2 * 1024 * 1024, "invalid FPI length")
    def read(fmt, at):
        require(0 <= at <= len(data) - struct.calcsize(fmt), "FPI read out of bounds")
        return struct.unpack_from(fmt, data, at)[0]
    def u16(at): return read("<H", at)
    def u32(at): return read("<I", at)
    used, count = u16(12) * 2048, u16(26)
    begin, entries, dictionary, extensions = (u32(p) for p in (32, 36, 40, 44))
    require(u32(8) == 0x10000 and u16(24) == 1 and count == 13, "unsupported FPI version/archive count")
    require(1 <= data[20] <= 4 and data[21] == 4, "unsupported disc set")
    require(64 <= begin and begin + count * 48 <= entries <= dictionary <= used <= len(data), "invalid FPI tables")
    require(entries + u32(28) * 24 == dictionary, "FPI entry count mismatch")
    def unpack(at):
        require(dictionary <= at < used, "FPI dictionary pointer out of bounds")
        word = u16(at)
        require(word // 1600 < 40, "invalid packed filename")
        value = ALPHABET[word // 40 % 40] + ALPHABET[word // 1600]
        require(at + 2 + word % 40 * 2 <= used, "truncated packed filename")
        for i in range(word % 40):
            word = u16(at + 2 + i * 2)
            require(word // 1600 < 40, "invalid packed filename")
            value += ALPHABET[word % 40] + ALPHABET[word // 40 % 40] + ALPHABET[word // 1600]
        return value.split("\0", 1)[0].lower()
    def name(bits):
        if not bits & 0x3ffff:
            return ""
        result = unpack(dictionary + (bits & 0x3ffff) * 2) + SUFFIXES[bits >> 18 & 31]
        ext = bits >> 23 & 31
        return result + ("." + unpack(dictionary + u16(extensions + (ext - 1) * 2) * 2) if ext else "")
    files, total_records, directory_count = [], 0, 0
    for i, expected in enumerate(ARCHIVES):
        ar = begin + i * 48
        archive = name(u32(ar + 24))
        require(archive == expected.lower(), f"unexpected archive slot {i}: {archive}")
        source = disc / expected
        size = source.stat().st_size
        base = ar + u32(ar + 4)
        end = dictionary if i == count - 1 else ar + 48 + u32(ar + 52)
        require(entries <= base <= end <= dictionary and (end - base) % 24 == 0, "invalid archive record range")
        record_count = (end - base) // 24
        prefix = name(u32(ar + 20))
        pending, visited = [(0, u16(ar + 2), 0, prefix + "\\" if prefix else "")], set()
        while pending:
            first, length, depth, parent = pending.pop()
            require(depth < 64 and first + length <= record_count, "FPI tree out of bounds")
            for j in range(first, first + length):
                require(j not in visited, "FPI tree cycle/overlap")
                visited.add(j)
                p = base + j * 24
                bits = u32(p)
                path = (parent + name(bits)).replace("\\", "/")
                require(path and not path.startswith("/") and ".." not in path.split("/"), "invalid virtual path")
                if bits & 0x10000000:
                    directory_count += 1
                    pending.append((u32(p + 20), u16(p + 14), depth + 1, path + "/"))
                else:
                    offset, length = (u32(p + 8) & 0xffffff) * 2048, u32(p + 16)
                    require(offset <= size and length <= size - offset, f"extent outside {source}: {path}")
                    files.append(dict(disc=disc.name, archive=expected, path=path, offset=offset, length=length))
        require(len(visited) == record_count, f"unreachable FPI records in {archive}: {record_count-len(visited)}")
        total_records += record_count
    require(total_records == u32(28), "unreconciled FPI records")
    return files, dict(disc=disc.name, disc_number=data[20], fpi_sha256=hashlib.sha256(data).hexdigest(),
                       records=total_records, directories=directory_count, files=len(files))



class Disc:
    """Files of one disc folder (LO.fpi + *.fpd), read by virtual path."""

    def __init__(self, disc: Path):
        self.root = Path(disc)
        files, self.info = read_fpi(self.root)
        self.files = {f["path"]: f for f in files}

    def find(self, predicate):
        return sorted(p for p in self.files if predicate(p))

    def read(self, path: str, decode: bool = True) -> bytes:
        from . import cpx
        f = self.files[path]
        with open(self.root / f["archive"], "rb") as stream:
            stream.seek(f["offset"])
            data = stream.read(f["length"])
        if decode and data[:3] == b"cpx":
            data = cpx.decode(data)
        return data
