"""Contact sheet of PNG frames: python tools/contact_sheet.py DIR OUT.png [--cols 6] [--width 320] [--every 1]"""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw

ap = argparse.ArgumentParser()
ap.add_argument("dir", type=Path); ap.add_argument("out", type=Path)
ap.add_argument("--cols", type=int, default=6); ap.add_argument("--width", type=int, default=320)
ap.add_argument("--every", type=int, default=1); ap.add_argument("--start", type=int, default=0)
ap.add_argument("--count", type=int, default=0)
a = ap.parse_args()
files = sorted(a.dir.glob("*.png"))[a.start::a.every]
if a.count: files = files[:a.count]
w = a.width; h = w * 9 // 16
rows = (len(files) + a.cols - 1) // a.cols
sheet = Image.new("RGB", (a.cols * w, rows * (h + 14)), "black")
d = ImageDraw.Draw(sheet)
for i, f in enumerate(files):
    x, y = i % a.cols * w, i // a.cols * (h + 14)
    sheet.paste(Image.open(f).convert("RGB").resize((w, h)), (x, y + 14))
    d.text((x + 2, y + 1), f.stem, fill="yellow")
sheet.save(a.out)
print(a.out, len(files))
