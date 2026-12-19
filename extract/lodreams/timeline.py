"""Dream timelines (Matinee InterpData) and text animation presets as plain JSON data."""
from __future__ import annotations

from .ue3 import Package, Ref

# LOIR track class -> property it animates.
IR_TRACKS = {
    "InterpTrackLOIR_Alpha": "alpha", "InterpTrackLOIR_Postion": "position", "InterpTrackLOIR_Rotation": "rotation",
    "InterpTrackLOIR_Size": "size", "InterpTrackLOIR_Gauss": "gauss", "InterpTrackLOIR_HSV": "hsv",
    "InterpTrackLOIR_Revers": "revers", "InterpTrackLOIR_Pivot": "pivot", "InterpTrackLOIR_Animation": "animation",
}


def curve(track: dict | None) -> list | None:
    """InterpCurveFloat/Vector -> [[in, out, arrive, leave, mode], ...]. Mode is UE3 EInterpCurveMode:
    0 linear, 1 curve auto, 2 constant, 3 curve user, 4 curve break, 5 curve auto clamped."""
    if not track:
        return None
    return [[p["InVal"], p["OutVal"], p["ArriveTangent"], p["LeaveTangent"], p.get("InterpMode", 0)]
            for p in track.get("Points", [])]


def track_curve(t: dict):
    return curve(t.get("FloatTrack") or t.get("VectorTrack"))


def name(ref) -> str | None:
    return ref.name if isinstance(ref, Ref) and ref != 0 else None


def text_key(k: dict) -> dict:
    x, y = k["Postion"][:2]
    return {
        "text": k["Title"], "start": k["StartTime"], "end": k["EndTime"],
        "x": x, "y": y, "w": k["Width"], "h": k["Hight"],
        "scale": [k.get("FontScaleW", 1.0), k.get("FontScaleH", 1.0)],
        "anims": [{
            "name": name(a.get("animation")), "start": a.get("STime", 0.0), "end": a.get("ETime", 0.0),
            "playScale": a.get("PlayScale", 1.0), "length": a.get("AnimLength", 0.0),
            "timePitch": a.get("TimePitch", 0.0), "snap": a.get("SnapFlags", 0), "mode": a.get("AnimMode", False),
        } for a in k.get("AnimInfos", [])],
    }


def dream(package: Package, dream_id: str) -> dict:
    data = package.by_class("InterpData")
    if len(data) != 1:
        raise ValueError(f"{dream_id}: expected one InterpData, found {len(data)}")
    interp = package.props(data[0])
    out = {"id": dream_id, "length": interp["InterpLength"], "canvas": [1280, 720],
           "layers": [], "texts": [], "pages": [], "bgm": [], "se": [], "fades": [], "movies": [], "unknown": []}
    for order, group_ref in enumerate(interp["InterpGroups"]):
        group = package.obj(group_ref)
        tracks = [package.obj(t) for t in group.get("InterpTracks", [])]
        if group["_class"] == "InterpGroupImageRect":
            layer = {
                "name": group.get("GroupName"), "order": order, "texture": name(group.get("ImgTexture")),
                "rect": [group.get("RectW", 0.0), group.get("RectH", 0.0)],
                "uv": [group.get("U", 0.0), group.get("V", 0.0), group.get("SizeU", 0.0), group.get("SizeV", 0.0)],
                "blend": group.get("BlendMode", 0), "endAnim": group.get("isEndAnim", False), "tracks": {},
            }
            for t in tracks:
                kind = IR_TRACKS.get(t["_class"])
                if kind is None:
                    out["unknown"].append({"group": layer["name"], "class": t["_class"]}); continue
                layer["tracks"][kind] = {"curve": track_curve(t), "disabled": t.get("bDisableTrack", False)}
            out["layers"].append(layer)
            continue
        for t in tracks:
            cls, disabled = t["_class"], t.get("bDisableTrack", False)
            if cls == "InterpTrackLO_FontRect":
                out["texts"].append({"track": t["_name"], "title": t.get("TrackTitle"),
                                     "font": name(t.get("UseFont")), "reversWeight": t.get("ReversWeight"),
                                     "keys": [text_key(k) for k in t.get("Keys", [])]})
            elif cls == "InterpTrackLO_Page":
                out["pages"] += [{"key": p["KeyTime"], "page": p["PageTime"], "release": p["ReleaseTime"]}
                                 for p in t.get("PageKey", [])]
            elif cls == "InterpTrackStreamBGM":
                out["bgm"].append({"keys": [{"name": b["BGMName"], "start": b["StartTime"], "play": b["PlayTime"],
                                             "preload": b["PreLoadTime"]} for b in t.get("BGMKeys", [])],
                                   "volume": track_curve(t), "disabled": disabled,
                                   "handleType": t.get("HandleType"), "endType": t.get("EndType")})
            elif cls == "InterpTrackLO_SoundSE":
                out["se"].append({"bank": t.get("SeFilePath"), "disabled": disabled,
                                  "events": [{"time": e["Time"], "event": e["EventName"], "value": e["EventValue"]}
                                             for e in t.get("EventTrack", [])]})
            elif cls == "InterpTrackLO_Fade":
                out["fades"].append({"color": t.get("FadeColor"), "blend": t.get("BlendType"),
                                     "curve": track_curve(t)})
            elif cls == "InterpTrackMovie":
                out["movies"] += [{"name": m["MovieName"], "start": m["StartTime"], "play": m["PlayTime"],
                                   "preload": m["PreLoadTime"]} for m in t.get("MovieKeys", [])]
            elif cls == "InterpTrackDirector":
                pass  # camera cuts; dreams have no cameras
            else:
                out["unknown"].append({"group": group.get("GroupName", group["_name"]), "class": cls})
    out["pages"].sort(key=lambda p: p["key"])
    return out


def presets(package: Package) -> dict:
    """Text/image animation presets of LOImageRectAnimSet by name."""
    result = {}
    for e in package.by_class("ImageRectAnimation"):
        p = package.props(e)
        tracks = []
        for ref in p.get("AnimTracks", []):
            t = package.obj(ref)
            target = name(t.get("makeObject"))
            tracks.append({"target": IR_TRACKS.get(target, target), "curve": track_curve(t)})
        result[p.get("AnimName", e["name"])] = {"length": p.get("AnimLength", 0.0),
                                                "endAnim": p.get("isEndAnim", False), "tracks": tracks}
    return result
