"""Reading Lost Odyssey's UE3 packages (Xbox 360, big endian, file version 0x1a3).

Layout follows LostOdysseyRecomp/modding/ue3_package.h.
"""
from __future__ import annotations

import struct

MAGIC = 0x9E2A83C1


class Reader:
    def __init__(self, data: bytes, pos: int = 0, end: int | None = None):
        self.data, self.pos = data, pos
        self.end = len(data) if end is None else end

    def take(self, n: int) -> bytes:
        if n < 0 or self.pos + n > self.end:
            raise ValueError(f"truncated data at {self.pos:#x} (+{n})")
        value = self.data[self.pos:self.pos + n]
        self.pos += n
        return value

    def left(self) -> int:
        return self.end - self.pos

    def u32(self) -> int: return struct.unpack(">I", self.take(4))[0]
    def i32(self) -> int: return struct.unpack(">i", self.take(4))[0]
    def f32(self) -> float: return struct.unpack(">f", self.take(4))[0]

    def string(self) -> str:
        n = self.i32()
        if n == 0:
            return ""
        if n > 0:
            return self.take(n)[:-1].decode("latin-1")
        # UTF-16 payloads are little endian even in Xbox 360 packages.
        return self.take(-n * 2)[:-2].decode("utf-16-le", errors="replace")


class Ref(int):
    """Object reference: export index + 1, -(import index + 1), or 0. Carries the object's name."""

    def __new__(cls, value: int, name: str):
        obj = super().__new__(cls, value)
        obj.name = name
        return obj

    def __repr__(self):
        return f"<{self.name}>"


# Natively serialized structs (no property tags).
NATIVE_STRUCTS = {
    "Vector": ">3f", "Vector2D": ">2f", "Rotator": ">3i", "Color": "4B", "LinearColor": ">4f",
    "Guid": ">4I", "Plane": ">4f", "Quat": ">4f",
}

# Array element kinds that can't be told apart from the bytes alone.
ARRAY_KINDS = {
    "InterpGroups": "object", "InterpTracks": "object", "AnimTracks": "object", "GroupAnimSets": "object",
    "SequenceObjects": "object", "LinkedVariables": "object",
}


class Package:
    def __init__(self, data: bytes):
        self.data = data
        r = Reader(data)
        if r.u32() != MAGIC:
            raise ValueError("not a UE3 package")
        version = r.u32()
        if version not in (0x002A01A3, 0x002901A3):
            raise ValueError(f"unsupported UE3 version {version:#x}")
        r.u32(); r.string(); r.u32()  # header size, folder name, package flags
        nc, no, ec, eo, ic, io, _depends = (r.u32() for _ in range(7))
        r = Reader(data, no)
        self.names = []
        for _ in range(nc):
            self.names.append(r.string()); r.take(8)
        r = Reader(data, io)
        self.imports = []
        for _ in range(ic):
            package, cls = self.name(r), self.name(r)
            outer = r.i32()
            self.imports.append(dict(package=package, cls=cls, outer=outer, name=self.name(r)))
        r = Reader(data, eo)
        self.exports = []
        for i in range(ec):
            cls, _super, outer = r.i32(), r.i32(), r.i32()
            name = self.name(r)
            r.i32(); r.take(8)
            size, offset = r.u32(), r.u32()
            for _ in range(r.u32()):  # component map
                self.name(r); r.i32()
            r.u32()  # export flags
            r.take(r.u32() * 4 + 16)  # net objects + package GUID
            self.exports.append(dict(index=i + 1, cls=cls, outer=outer, name=name, size=size, offset=offset))
        self._props = {}

    def name(self, r: Reader) -> str:
        index, number = r.u32(), r.u32()
        if index >= len(self.names):
            raise ValueError(f"bad name index {index}")
        return self.names[index] + (f"_{number - 1}" if number else "")

    def ref(self, value: int) -> Ref:
        if value > 0:
            return Ref(value, self.exports[value - 1]["name"])
        if value < 0:
            return Ref(value, self.imports[-value - 1]["name"])
        return Ref(0, "None")

    def class_name(self, e: dict) -> str:
        c = e["cls"]
        if c < 0:
            return self.imports[-c - 1]["name"]
        return self.exports[c - 1]["name"] if c > 0 else "Class"

    def export(self, ref: int) -> dict | None:
        return self.exports[ref - 1] if 0 < ref <= len(self.exports) else None

    def by_class(self, cls: str) -> list[dict]:
        return [e for e in self.exports if self.class_name(e) == cls]

    def by_name(self, name: str) -> dict | None:
        return next((e for e in self.exports if e["name"] == name), None)

    # --- tagged properties -------------------------------------------------
    def props(self, e: dict) -> dict:
        """The export's tagged properties as a dict (cached). Raises if they don't parse."""
        if e["index"] not in self._props:
            r = Reader(self.data, e["offset"], e["offset"] + e["size"])
            r.i32()  # net index
            values = self.tagged(r)
            values["_tail"] = r.pos  # where native data (e.g. texture mips) starts
            self._props[e["index"]] = values
        return self._props[e["index"]]

    def obj(self, ref: int) -> dict:
        """Properties of the export a reference points to, plus its class and name."""
        e = self.export(ref)
        if e is None:
            raise ValueError(f"not an export: {ref}")
        values = dict(self.props(e))
        values["_class"], values["_name"] = self.class_name(e), e["name"]
        return values

    def tagged(self, r: Reader) -> dict:
        out = {}
        for _ in range(65536):
            name = self.name(r)
            if name == "None":
                return out
            kind = self.name(r)
            size, index = r.u32(), r.u32()
            struct_name = self.name(r) if kind == "StructProperty" else None
            boolean = r.u32() if kind == "BoolProperty" else None
            value = self.value(name, kind, struct_name, Reader(r.data, r.pos, r.pos + size), boolean)
            r.take(size)
            if index:
                existing = out.setdefault(name, [])
                if not isinstance(existing, list):
                    out[name] = existing = [existing]
                while len(existing) < index:
                    existing.append(None)
                existing.append(value)
            else:
                out[name] = value
        raise ValueError("too many properties")

    def value(self, name, kind, struct_name, v: Reader, boolean):
        raw = v.data[v.pos:v.end]
        if kind == "IntProperty":
            return struct.unpack(">i", raw)[0]
        if kind == "FloatProperty":
            return struct.unpack(">f", raw)[0]
        if kind == "BoolProperty":
            return bool(boolean)
        if kind in ("ObjectProperty", "ClassProperty", "ComponentProperty"):
            return self.ref(struct.unpack(">i", raw)[0])
        if kind == "NameProperty":
            return self.name(v)
        if kind == "StrProperty":
            return v.string()
        if kind == "ByteProperty":
            return self.name(v) if len(raw) == 8 else raw[0]
        if kind == "StructProperty":
            if struct_name in NATIVE_STRUCTS:
                return list(struct.unpack(NATIVE_STRUCTS[struct_name], raw))
            return self.tagged(v)
        if kind == "ArrayProperty":
            return self.array(name, v)
        return {"_raw": raw.hex(), "_type": kind}

    def array(self, name: str, v: Reader):
        count = v.u32()
        body = v.left()
        kind = ARRAY_KINDS.get(name)
        if kind is None and count and body == count * 4:
            kind = "object"
        if kind == "object":
            return [self.ref(v.i32()) for _ in range(count)]
        if count == 0:
            return []
        start = v.pos
        try:
            items = [self.tagged(v) for _ in range(count)]
            if v.left() == 0:
                return items
        except (ValueError, IndexError, UnicodeDecodeError):
            pass
        v.pos = start
        return {"_raw": v.take(body).hex(), "_count": count}
