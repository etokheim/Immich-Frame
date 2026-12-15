"""Contact sheets for admin screenshots: python3 sheets.py <out/admin dir> <dest dir>"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

src, dest = Path(sys.argv[1]), Path(sys.argv[2])
dest.mkdir(parents=True, exist_ok=True)

def label(im, text):
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, 8 + 7 * len(text), 18], fill=(200, 30, 30))
    d.text((4, 3), text, fill=(255, 255, 255))
    return im

def grid(files, tile_w, crop_h, cols, name):
    tiles = []
    for f in files:
        p = src / f
        if not p.exists():
            continue
        im = Image.open(p).convert("RGB")
        if crop_h:
            im = im.crop((0, 0, im.width, min(im.height, crop_h)))
        s = tile_w / im.width
        tiles.append(label(im.resize((tile_w, int(im.height * s))), p.stem))
    rows = [tiles[i:i + cols] for i in range(0, len(tiles), cols)]
    H = sum(max(t.height for t in r) + 8 for r in rows)
    sheet = Image.new("RGB", (cols * (tile_w + 8), H), (60, 60, 60))
    y = 0
    for r in rows:
        x = 0
        for t in r:
            sheet.paste(t, (x, y)); x += tile_w + 8
        y += max(t.height for t in r) + 8
    sheet.save(dest / name, quality=85)
    print(dest / name, sheet.size)

def strips(file, n, tile_w, name):
    im = Image.open(src / file).convert("RGB")
    h = -(-im.height // n)
    parts = [label(im.crop((0, i * h, im.width, min(im.height, (i + 1) * h))), f"{Path(file).stem} {i+1}/{n}") for i in range(n)]
    s = tile_w / im.width
    parts = [p.resize((tile_w, int(p.height * s))) for p in parts]
    sheet = Image.new("RGB", (n * (tile_w + 8), max(p.height for p in parts)), (60, 60, 60))
    for i, p in enumerate(parts):
        sheet.paste(p, (i * (tile_w + 8), 0))
    sheet.save(dest / name, quality=85)
    print(dest / name, sheet.size, im.size)

d = "1280x800/"
grid([d + f for f in ["01-onboarding.png", "03-login-error.png", "02-frames-empty.png", "04-new-frame-dialog.png", "10-frames.png", "11-users.png", "12-users-delete-confirm.png", "13-instance.png", "14-account.png"]], 640, 800, 3, "sheet-desktop-screens.jpg")
strips(d + "09-frame-detail.png", 4, 560, "sheet-desktop-detail.jpg")
grid([d + f for f in ["06-immich-missing.png", "07-albums.png", "08-theme-dirty.png"]], 700, None, 3, "sheet-desktop-sections.jpg")
p = "390x844/"
grid([p + f for f in ["01-onboarding.png", "03-login-error.png", "10-frames.png", "11-users.png", "13-instance.png", "14-account.png", "08-theme-dirty.png"]], 300, 1400, 7, "sheet-phone-screens.jpg")
strips(p + "09-frame-detail.png", 6, 300, "sheet-phone-detail.jpg")
