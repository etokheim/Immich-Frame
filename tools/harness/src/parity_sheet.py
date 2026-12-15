#!/usr/bin/env python3
"""Side-by-side parity images: <out>/<vp>/raw/{mock,prod}-<state>.png -> <out>/<vp>/NN-<state>.png.

  python3 tools/harness/src/parity_sheet.py tools/harness/out/galleriveggen/parity 860x560 ...
"""
import sys, os, glob
from PIL import Image, ImageDraw

ORDER = ["intro", "salon", "diptych", "hero", "otd", "focus", "focus-thread", "toast", "mid-rehang", "mid-sweep", "mid-ink"]
root = sys.argv[1]
for vp in sys.argv[2:]:
    d = os.path.join(root, vp)
    for f in glob.glob(os.path.join(d, "[0-9][0-9]-*.png")):
        os.remove(f)
    for i, st in enumerate(ORDER):
        a, b = (os.path.join(d, "raw", f"{s}-{st}.png") for s in ("mock", "prod"))
        if not (os.path.exists(a) or os.path.exists(b)):
            continue
        ims = [Image.open(p).convert("RGB") if os.path.exists(p) else None for p in (a, b)]
        ref = next(im for im in ims if im)
        w, h = ref.size
        gap, head = 16, 30
        S = Image.new("RGB", (w * 2 + gap, h + head), (36, 36, 36))
        dr = ImageDraw.Draw(S)
        for k, (im, label) in enumerate(zip(ims, ("MOCKUP (design/sketches/A-galleriveggen)", "IMPLEMENTATION (themes/galleriveggen)"))):
            x = k * (w + gap)
            dr.text((x + 8, 9), f"{label} · {vp} · {st}", fill=(255, 255, 255))
            if im:
                S.paste(im.resize((w, h)) if im.size != (w, h) else im, (x, head))
        S.save(os.path.join(d, f"{i:02d}-{st}.png"))
    print(f"parity {vp}: {len(glob.glob(os.path.join(d, '[0-9][0-9]-*.png')))} pairs in {d}")
