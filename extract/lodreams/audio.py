"""Game audio (feelplus XWAV streams, SDRH effect banks; XMA2 inside) to Ogg Opus.

Decoding needs vgmstream-cli (tools/vgmstream/) and ffmpeg with libopus on PATH.
"""
from __future__ import annotations

import json
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VGMSTREAM = ROOT / "tools" / "vgmstream" / "vgmstream-cli.exe"


def tools() -> tuple[Path, str]:
    if not VGMSTREAM.exists():
        raise SystemExit(f"vgmstream-cli not found at {VGMSTREAM}; see README")
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg not found on PATH")
    return VGMSTREAM, ffmpeg


def sdrh_events(data: bytes) -> dict[str, int | None]:
    """Event id ("0x50000005") -> wave index (0-based, = vgmstream subsong - 1) of an SDRH sound bank.

    At 0x40 comes a chunk directory (2-char tag, offset from 0x40): FE, WV, FT, SW, XW. FE holds the
    events: 28-byte records {u32 id, u16 index, u16, u8 type, ...}. Type 3 plays FT[index]; FT holds
    0x38-byte records {u8, u8, u16 wave (0xFFFF = none), ...}. Type 4 runs an SW script (encoded); no
    dream timeline triggers one, so they map to None.
    """
    if data[:4] != b"SDRH":
        raise ValueError("not an SDRH bank")
    chunks = {}
    for i in range(8):
        tag, offset = struct.unpack_from("<2s2xI", data, 0x40 + i * 8)
        if not tag.isalpha():
            break
        chunks[tag.decode()] = 0x40 + offset
    fe, ft = chunks["FE"], chunks["FT"]
    _, fe_header, fe_count = struct.unpack_from("<IHH", data, fe)
    ft_count = struct.unpack_from("<I", data, ft + 0x14)[0]
    waves = [struct.unpack_from("<H", data, ft + 0x18 + k * 0x38 + 2)[0] for k in range(ft_count)]
    events = {}
    for k in range(fe_count):
        event_id, table, _, kind = struct.unpack_from("<IHHB", data, fe + fe_header + k * 28)
        wave = waves[table] if kind == 3 and table < len(waves) else 0xFFFF
        events[f"0x{event_id:08x}"] = None if wave == 0xFFFF else wave
    return events


def info(source: Path, subsong: int = 0) -> dict:
    vgm, _ = tools()
    args = [str(vgm), "-I", "-m"] + (["-s", str(subsong)] if subsong else []) + [str(source)]
    out = subprocess.run(args, capture_output=True, text=True, check=True).stdout
    return json.loads(out.strip().splitlines()[0])


def convert(data: bytes, suffix: str, target: Path, subsong: int = 0, bitrate: str = "128k") -> dict:
    """Decode one stream (whole file once, loops ignored) to target .ogg; returns timing info."""
    vgm, ffmpeg = tools()
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / f"in{suffix}"
        source.write_bytes(data)
        meta = info(source, subsong)
        wav = Path(tmp) / "out.wav"
        subprocess.run([str(vgm), "-i", "-o", str(wav)] + (["-s", str(subsong)] if subsong else []) + [str(source)],
                       capture_output=True, check=True)
        target.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(wav), "-c:a", "libopus", "-b:a", bitrate, str(target)],
                       check=True)
    rate = meta["sampleRate"]
    loop = meta.get("loopingInfo")
    return {
        "file": target.name, "rate": rate, "channels": meta["channels"],
        "duration": meta["numberOfSamples"] / rate,
        "loop": [loop["start"] / rate, loop["end"] / rate] if loop else None,
        "subsongs": (meta.get("streamInfo") or {}).get("total", 1),
    }
