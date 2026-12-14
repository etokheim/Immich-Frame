#!/usr/bin/env python3
"""Contact sheets + curated review JPEGs from harness output (needs Pillow).

  python3 tools/harness/src/sheets.py galleriveggen 860x560            -> out/<theme>/sheets/<vp>-N.jpg
  python3 tools/harness/src/sheets.py galleriveggen --review a.png ... -> out/<theme>/review/*.jpg (≤1100 px wide)
"""
import sys, os, glob
from PIL import Image, ImageDraw

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
theme = sys.argv[1]
root = os.path.join(here, "out", theme)


def sheet(vp, per=6, cols=2, width=1600):
    files = sorted(glob.glob(os.path.join(root, vp, "*.png")))
    os.makedirs(os.path.join(root, "sheets"), exist_ok=True)
    out = []
    for k in range(0, len(files), per):
        chunk = files[k:k + per]
        ims = [Image.open(f).convert("RGB") for f in chunk]
        tw = width // cols
        th = int(tw * ims[0].height / ims[0].width)
        rows = (len(ims) + cols - 1) // cols
        S = Image.new("RGB", (tw * cols, (th + 22) * rows), (40, 40, 40))
        d = ImageDraw.Draw(S)
        for i, (f, im) in enumerate(zip(chunk, ims)):
            x, y = (i % cols) * tw, (i // cols) * (th + 22)
            S.paste(im.resize((tw, th), Image.LANCZOS), (x, y + 22))
            d.text((x + 6, y + 5), os.path.basename(f), fill=(255, 255, 255))
        p = os.path.join(root, "sheets", f"{vp.replace('@', '_')}-{k // per}.jpg")
        S.save(p, quality=85)
        out.append(p)
    print("\n".join(out))


def review(paths):
    d = os.path.join(root, "review")
    os.makedirs(d, exist_ok=True)
    for p in paths:
        im = Image.open(p).convert("RGB")
        if im.width > 1100:
            im = im.resize((1100, int(im.height * 1100 / im.width)), Image.LANCZOS)
        vp = os.path.basename(os.path.dirname(p)).replace("@", "_")
        name = f"{vp}--{os.path.splitext(os.path.basename(p))[0][3:]}.jpg"
        im.save(os.path.join(d, name), quality=78, optimize=True)
        print(os.path.join(d, name))


if sys.argv[2] == "--review":
    review(sys.argv[3:])
else:
    for vp in sys.argv[2:]:
        sheet(vp)
