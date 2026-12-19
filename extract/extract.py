"""Extract the Thousand Years of Dreams from a Lost Odyssey disc folder into player data.

    python extract/extract.py --game "D:\\games\\Lost Odyssey\\disc1" --out player/public/data --dreams dr_01

Writes:
    presets.json                     text/image animation presets
    fonts/<font>.json, <page>.webp   bitmap fonts (lossless)
    filter.json, filter/<tex>.webp   the dream screen filter's settings and textures (lossless)
    dreams/index.json                extracted dreams with their menu titles
    dreams/<id>/cover.jpg            menu picture (the dream's first image)
    dreams/<id>/timeline.json        timeline (layers, texts, pages, music, sounds, fades)
    dreams/<id>/tex/<name>.webp      images (WebP q95, lossless where q95 would lose detail)
    audio/bgm/<name>.ogg, bgm.json   music with loop points
    audio/se/<bank>/<n>.ogg, se.json sound effect banks (the waves dreams play)
"""
from __future__ import annotations

import argparse
import html
import io
import json
import math
import re
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parent))

from lodreams import audio, texture, timeline  # noqa: E402
from lodreams.font import font  # noqa: E402
from lodreams.fpi import Disc  # noqa: E402
from lodreams.ue3 import Package  # noqa: E402

DREAMS = "bin/xenon/event/1000/"
LANG = "int"
STREAM = "bin/xenon/snd/stream/"
SE = "bin/xenon/snd/effect/fld/evt/"


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=float), encoding="utf-8")


def load_json(path: Path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


# Dream pictures are saved as lossy WebP at this quality unless that costs visible detail:
# below MIN_PSNR (dB, on alpha-weighted colour) the picture is saved lossless instead.
WEBP_QUALITY = 95
MIN_PSNR = 40.0


def visible_psnr(a: Image.Image, b: Image.Image) -> float:
    """PSNR of what can be seen: colour weighted by alpha (fully transparent pixels do not count)."""
    def visible(im):
        v = np.asarray(im.convert("RGBA"), dtype=np.float32)
        return v[..., :3] * v[..., 3:] / 255
    mse = float(((visible(a) - visible(b)) ** 2).mean())
    return 99.0 if mse == 0 else 10 * math.log10(255 ** 2 / mse)


def save_webp(image: Image.Image, target: Path, lossless: bool) -> None:
    """Lossless WebP, or lossy at WEBP_QUALITY when that stays above MIN_PSNR."""
    image = image.convert("RGBA")
    target.parent.mkdir(parents=True, exist_ok=True)
    if not lossless:
        buffer = io.BytesIO()
        image.save(buffer, "WEBP", quality=WEBP_QUALITY, method=6)
        if visible_psnr(image, Image.open(io.BytesIO(buffer.getvalue()))) >= MIN_PSNR:
            target.write_bytes(buffer.getvalue())
            return
    image.save(target, "WEBP", lossless=True, quality=100, method=6)


def save_texture(package: Package, export: dict, target: Path, force: bool, lossless: bool = True) -> dict:
    """Decode a texture to `target` (.webp). Font pages and filter masks stay lossless."""
    props = package.props(export)
    meta = {"w": props["SizeX"], "h": props["SizeY"]}
    if force or not target.exists():
        image, _ = texture.decode(package, export)
        save_webp(image, target, lossless)
    return meta


def extract_common(disc: Disc, out: Path, force: bool) -> None:
    animset = Package(disc.read(f"bin/xenon/event/common/upk/{LANG}/loimagerectanimset_{LANG}.xxx"))
    write_json(out / "presets.json", timeline.presets(animset))
    for path in (f"bin/xenon/loc/{LANG}/menu/rpfontsdream_{LANG}.xxx", f"bin/xenon/loc/{LANG}/menu/rpfontstitle_{LANG}.xxx"):
        package = Package(disc.read(path))
        for e in package.by_class("Font"):
            f = font(package, e)
            f["pageSizes"] = []
            for page in f["pages"]:
                tex = package.by_name(page)
                meta = save_texture(package, tex, out / "fonts" / f"{page}.webp", force)
                f["pageSizes"].append([meta["w"], meta["h"]])
            write_json(out / "fonts" / f"{f['name']}.json", f)
            print("font", f["name"], len(f["glyphs"]), "glyphs")
    extract_filter(disc, out, force)


FILTER = "bin/xenon/vfx/share/flt/xs_flt_1000yrdrm_00.xxx"
FILTER_SHADERS = "bin/xenon/vfx/share/shd/xs_shd_title.xxx"


def extract_filter(disc: Disc, out: Path, force: bool) -> None:
    """The screen filter over dream images: zoom blur, an additive mask material, blur, a modulating one.

    The material graphs (shd_dream_mask_Add/Mod) are reproduced in the player's shader; here go
    their instance parameters and textures. Blur and zoom blur keep their settings in component
    distributions the parser does not read, so their constants are written as read by hand."""
    package = Package(disc.read(FILTER))
    shaders = Package(disc.read(FILTER_SHADERS))
    result = {
        "zoom": {"scale": 5.0, "alpha": 0.3},
        "blur": {"scale": 1.5, "alpha": 0.5},
    }
    textures: set[str] = set()
    for key, name in (("add", "MIC00_Add"), ("mod", "MIC01_Mod")):
        props = package.props(package.by_name(name))
        params = {p["ParameterName"]: p["ParameterValue"] for p in props.get("ScalarParameterValues", [])}
        params.update({p["ParameterName"]: p["ParameterValue"] for p in props.get("VectorParameterValues", [])})
        for p in props.get("TextureParameterValues", []):
            tex = p["ParameterValue"].name if p["ParameterValue"] else None
            params[p["ParameterName"]] = tex
            if tex:
                textures.add(tex)
        result[key] = {k[0].upper() + k[1:]: v for k, v in params.items()}
    for name in sorted(textures):
        for pkg in (package, shaders):
            export = pkg.by_name(name)
            if export and pkg.class_name(export).startswith("Texture"):
                save_texture(pkg, export, out / "filter" / f"{name}.webp", force)
                break
        else:
            raise RuntimeError(f"filter texture {name} not found")
    write_json(out / "filter.json", result)
    print("filter", sorted(textures))


def bgm_path(disc: Disc, name: str) -> str | None:
    for candidate in (name, name.replace("-", "_")):
        path = f"{STREAM}{candidate.lower()}.xwv"
        if path in disc.files:
            return path
    return None


def dream_files(data: dict, out: Path) -> dict[str, int]:
    """Every picture and sound a dream uses, with its size: the player downloads them before starting."""
    files = {f"dreams/{data['id']}/tex/{name}.webp" for name in data["textures"]}
    bgm, se = load_json(out / "audio" / "bgm.json", {}), load_json(out / "audio" / "se.json", {})
    for track in data["bgm"]:
        if not track["disabled"]:
            files |= {f"audio/bgm/{bgm[k['name']]['file']}" for k in track["keys"] if bgm.get(k["name"])}
    for track in data["se"]:
        bank = se.get(track["bank"])
        if not bank or track["disabled"]:
            continue
        for e in track["events"]:
            wave = bank["events"].get(e["event"].lower())
            if wave is not None:
                files.add(f"audio/se/{bank['folder']}/{bank['streams'][wave]['file']}")
    return {path: (out / path).stat().st_size for path in sorted(files)}


def extract_dream(disc: Disc, dream_id: str, out: Path, with_audio: bool, force: bool) -> dict:
    started = time.time()
    data = timeline.dream(Package(disc.read(f"{DREAMS}{LANG}/{dream_id}_{LANG}.xxx")), dream_id)
    folder = out / "dreams" / dream_id
    textures, missing = {}, []
    images = f"{DREAMS}{dream_id}d.xxx"
    package = Package(disc.read(images)) if images in disc.files else None
    for name in sorted({layer["texture"] for layer in data["layers"] if layer["texture"]}):
        export = package.by_name(name) if package else None
        if export is None or package.class_name(export) != "Texture2D":
            missing.append(name); continue
        textures[name] = save_texture(package, export, folder / "tex" / f"{name}.webp", force,
                                       lossless=False)
    data["textures"], data["missingTextures"] = textures, missing

    if with_audio:
        bgm_index = load_json(out / "audio" / "bgm.json", {})
        for track in data["bgm"]:
            for key in track["keys"]:
                name = key["name"]
                if name in bgm_index or name == "None":
                    continue
                path = bgm_path(disc, name)
                if path is None:
                    bgm_index[name] = None; continue
                bgm_index[name] = audio.convert(disc.read(path, decode=False), ".xwv",
                                                out / "audio" / "bgm" / f"{name}.ogg")
        write_json(out / "audio" / "bgm.json", bgm_index)
        se_index = load_json(out / "audio" / "se.json", {})
        for track in data["se"]:
            bank = track["bank"]
            path = f"{SE}{(bank or '').lower()}"
            if not bank or track["disabled"]:
                continue
            if path not in disc.files:
                se_index[bank] = None; continue
            raw = disc.read(path, decode=False)
            known = se_index.get(bank) or {"folder": Path(bank).stem, "streams": [], "events": audio.sdrh_events(raw)}
            se_index[bank] = known
            # Only the waves some dream plays are converted; the others stay null in the list.
            waves = {known["events"].get(e["event"].lower()) for e in track["events"]} - {None}
            streams = known["streams"]
            for wave in sorted(waves):
                streams.extend([None] * (wave + 1 - len(streams)))
                if streams[wave] is None:
                    streams[wave] = audio.convert(raw, ".xse", out / "audio" / "se" / known["folder"] / f"{wave + 1}.ogg",
                                                  subsong=wave + 1)
        write_json(out / "audio" / "se.json", se_index)

    data["files"] = dream_files(data, out)
    write_json(folder / "timeline.json", data)
    summary = {"id": dream_id, "length": data["length"], "texts": sum(len(t["keys"]) for t in data["texts"]),
               "layers": len(data["layers"]), "pages": len(data["pages"]), "missingTextures": missing,
               "unknown": data["unknown"]}
    print(f"{dream_id}: {summary['length']:.0f}s, {summary['layers']} layers, {summary['texts']} texts, "
          f"{summary['pages']} pages, missing {missing}, unknown {data['unknown']} ({time.time() - started:.1f}s)")
    return summary


NAMES = f"bin/xenon/loc/{LANG}/field/name_data.xml"
# Timelines in the dream folder that are not dreams: the_end only starts the closing movie
# (the_end_v), tp_01 is the game's opening prologue. Neither is extracted.
NOT_DREAMS = {"the_end", "tp_01"}


def dream_titles(disc: Disc) -> dict[int, str]:
    """Dream names as the game's dream menu shows them (DreamTitleID -> DreamTitleName)."""
    text = disc.read(NAMES).decode("utf-16-le", errors="replace")
    titles = {}
    for m in re.finditer(r'DreamTitleID="(\d+)" DreamTitleName="([^"]*)"', text):
        number, name = int(m.group(1)), html.unescape(m.group(2))
        if number and not name.startswith("A Thousand Years of Dreams Title"):
            titles[number] = name
    return titles


# Covers picked by hand where the automatic pick is not the dream's best picture.
COVER_LAYERS = {"dr_06": "BG_SnowSlope", "dr_18": "BG_Door1", "dr_21": "Obj_Girl", "dr_22": "BG_Wheat2a"}


# Covers put together from several layers, bottom first, each where the dream places it.
# dr_28: the brick wall with the three windows left at 2:03-3:02; dr_32: the two dim hands at 1:43-2:34.
COVER_SCENES = {
    "dr_28": ("BG_RoomWall", "Obj_Window_b", "Obj_Window_c", "Obj_Window_d"),
    "dr_32": ("BG_Encount_mono", "Obj_HandNega", "Obj_HandNega_r"),
}


def scene_image(folder: Path, layers: list[dict], names: tuple[str, ...]) -> Image.Image:
    scene = Image.new("RGBA", (1280, 720), (0, 0, 0, 255))
    by_name = {layer["name"]: layer for layer in layers}
    for name in names:
        layer = by_name[name]
        u, v, su, sv = layer["uv"]
        w, h = (round(x) for x in layer["rect"])
        picture = Image.open(folder / "tex" / f"{layer['texture']}.webp").convert("RGBA")
        picture = picture.crop((int(u), int(v), int(u + su), int(v + sv))).resize((w, h), Image.LANCZOS)
        turn = (layer["tracks"].get("rotation") or {}).get("curve")
        if turn and abs(turn[-1][1][1]) == 180:  # turned around the vertical axis: a mirrored copy
            picture = picture.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        curve = (layer["tracks"].get("position") or {}).get("curve")
        x, y = curve[-1][1][:2] if curve else (640, 360)
        placed = Image.new("RGBA", scene.size)
        placed.paste(picture, (round(x - w / 2), round(y - h / 2)))
        scene.alpha_composite(placed)
    return scene.convert("RGB")


def layer_image(folder: Path, layer: dict) -> Image.Image:
    source = Image.open(folder / "tex" / f"{layer['texture']}.webp").convert("RGB")
    u, v, su, sv = layer["uv"]
    if su and sv:
        source = source.crop((int(u), int(v), int(u + su), int(v + sv)))
    return source


def save_cover(out: Path, dream_id: str, force: bool) -> bool:
    """A small 16:9 picture for the menu: the most detailed full-screen image of the dream.

    The first layer to appear is often a plain overlay or a moving strip, so the pick goes by
    detail (contrast of a small copy) among the screen-sized layers."""
    folder = out / "dreams" / dream_id
    target = folder / "cover.jpg"
    if target.exists() and not force:
        return True
    data = load_json(folder / "timeline.json", None)
    layers = [l for l in (data or {}).get("layers", []) if l["texture"]]
    if not layers:
        return False
    # A zero-size UV crop is a flat colour from one texel (BG_White), not a picture.
    layers = [l for l in layers if l["uv"][2] >= 64 and l["uv"][3] >= 64] or layers
    big = [l for l in layers if l["rect"][0] * l["rect"][1] >= 1280 * 720 * 0.5] or layers
    chosen = next((l for l in layers if l["name"] == COVER_LAYERS.get(dream_id)), None)
    def detail(layer):
        return ImageStat.Stat(layer_image(folder, layer).convert("L").resize((64, 36))).var[0]
    if dream_id in COVER_SCENES:
        image = scene_image(folder, layers, COVER_SCENES[dream_id])
    else:
        image = layer_image(folder, chosen or max(big, key=detail))
    w, h = image.size
    crop_h = min(h, round(w * 9 / 16))
    top = (h - crop_h) // 2
    image.crop((0, top, w, top + crop_h)).resize((384, 216), Image.LANCZOS).save(target, quality=82)
    return True


def annotate(index: dict[str, dict], titles: dict[int, str], out: Path, force: bool) -> list[dict]:
    """Menu fields for every extracted dream: number, title, cover."""
    result = []
    for dream_id, entry in sorted(index.items()):
        if dream_id in NOT_DREAMS:
            continue
        number = int(dream_id.split("_")[1])
        entry.update(number=number, title=titles.get(number, dream_id))
        entry["cover"] = save_cover(out, dream_id, force)
        result.append(entry)
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--game", required=True, type=Path, help="disc folder with LO.fpi (any disc)")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--dreams", default="dr_01",
                        help="comma-separated ids (dr_01,...), 'all', or 'none' to only rebuild the index")
    parser.add_argument("--no-audio", action="store_true")
    parser.add_argument("--force", action="store_true", help="rewrite existing images")
    args = parser.parse_args(argv)

    disc = Disc(args.game)
    available = sorted(p[len(DREAMS) + len(LANG) + 1:-len(f"_{LANG}.xxx")]
                       for p in disc.find(lambda p: p.startswith(f"{DREAMS}{LANG}/") and p.endswith(f"_{LANG}.xxx")))
    if args.dreams == "all":
        wanted = [d for d in available if d not in NOT_DREAMS]
    elif args.dreams == "none":
        wanted = []
    else:
        wanted = args.dreams.split(",")
    unknown = [d for d in wanted if d not in available]
    if unknown:
        parser.error(f"unknown dreams {unknown}; available: {available}")

    if wanted:
        extract_common(disc, args.out, args.force)
    index = {d["id"]: d for d in load_json(args.out / "dreams" / "index.json", [])}
    for dream_id in wanted:
        index[dream_id] = extract_dream(disc, dream_id, args.out, not args.no_audio, args.force)
    write_json(args.out / "dreams" / "index.json", annotate(index, dream_titles(disc), args.out, args.force))
    return 0


if __name__ == "__main__":
    sys.exit(main())
