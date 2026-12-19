"""Game frame vs player frame: python tools/compare.py GAME.png PLAYER.png OUT.png [--crop x0,y0,x1,y1]

Writes the two frames one above the other (and a 50/50 blend) and prints the mean absolute difference."""
import argparse
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

ap = argparse.ArgumentParser()
ap.add_argument("game", type=Path); ap.add_argument("player", type=Path); ap.add_argument("out", type=Path)
ap.add_argument("--crop"); ap.add_argument("--zoom", type=float, default=1)
a = ap.parse_args()
g = Image.open(a.game).convert("RGB").resize((1280, 720))
p = Image.open(a.player).convert("RGB").resize((1280, 720))
if a.crop:
    box = tuple(int(v) for v in a.crop.split(","))
    g, p = g.crop(box), p.crop(box)
if a.zoom != 1:
    size = (int(g.width * a.zoom), int(g.height * a.zoom))
    g, p = g.resize(size, Image.LANCZOS), p.resize(size, Image.LANCZOS)
diff = ImageChops.difference(g, p)
print("mean abs diff", [round(v, 1) for v in ImageStat.Stat(diff).mean])
out = Image.new("RGB", (g.width, g.height * 3))
out.paste(g, (0, 0)); out.paste(p, (0, g.height)); out.paste(Image.blend(g, p, 0.5), (0, g.height * 2))
out.save(a.out)
