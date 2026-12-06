#!/usr/bin/env python3
"""Add a character's FFRK battle sprite sheet to the site.

    python3 tools/sprites.py add <character-id> <sheet.png>
    python3 tools/sprites.py grid <sheet.png> <out.png>

Ids: heroes by their character id (refia), grunts by job id (job-white-mage), monsters and bosses as enemy-<name>
(enemy-mimic-queen; any "(Ultimate +)" style suffix dropped).

`grid` draws every full-size frame of a sheet, enlarged and numbered, so a layout can be hand-mapped: FFRK sheets pack
their frames in a different order for almost every character, so most layouts in site/sprites/layouts/<id>.json were
picked by hand from these numbers (the index is the frame's position in boxes()).

Copies the sheet to site/sprites/<id>.png and registers it in site/sprites/index.json. If the sheet has the same
layout as Refia's (site/sprites/layouts/ffrk-atlas-256.json: every frame rectangle there holds a sprite here), it uses
that layout. Otherwise it writes an automatic layout (site/sprites/layouts/auto-<id>.json): standing frames become the
idle animation and stand-ins for attack/cast/hurt/victory, and the widest frame becomes the KO pose. Check the result
on the site and hand-fix the layout file if a pose looks wrong. Needs Pillow (pip install pillow).
"""
import json, shutil, sys
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SPR = ROOT / "site" / "sprites"
REF = "ffrk-atlas-256"


def boxes(img):
    a = img.getchannel("A").load()
    w, h = img.size
    seen, out = set(), []
    for y in range(h):
        for x in range(w):
            if a[x, y] == 0 or (x, y) in seen:
                continue
            st, x0, y0, x1, y1 = [(x, y)], x, y, x, y
            seen.add((x, y))
            while st:
                cx, cy = st.pop()
                x0, y0, x1, y1 = min(x0, cx), min(y0, cy), max(x1, cx), max(y1, cy)
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        nx, ny = cx + dx, cy + dy
                        if 0 <= nx < w and 0 <= ny < h and a[nx, ny] and (nx, ny) not in seen:
                            seen.add((nx, ny))
                            st.append((nx, ny))
            if (x1 - x0 + 1) * (y1 - y0 + 1) >= 60:
                out.append([x0, y0, x1 - x0 + 1, y1 - y0 + 1])
    return out


def opaque_share(img, r):
    x, y, w, h = r
    a = img.crop((x, y, x + w, y + h)).getchannel("A")
    return sum(1 for v in list(a.getdata()) if v) / max(1, w * h)


def colourful(img, r):
    """Skips white flash silhouettes and grey petrify frames: needs saturated pixels."""
    x, y, w, h = r
    px = [p for p in img.crop((x, y, x + w, y + h)).getdata() if p[3] > 200]
    sat = sum(1 for p in px if max(p[:3]) - min(p[:3]) > 40)
    return sat > len(px) * 0.25


def grid(src, out):
    from PIL import ImageDraw, ImageFont
    img = Image.open(src).convert("RGBA")
    bx = boxes(img)
    maxh = max(b[3] for b in bx)
    keep = [i for i, b in enumerate(bx) if b[3] >= 0.6 * maxh or (b[2] >= 1.3 * b[3] and b[2] >= 0.6 * maxh)]
    k, cell, cols = 4, 160, 8
    sheet = Image.new("RGBA", (cols * cell, ((len(keep) + cols - 1) // cols) * cell), (60, 60, 80, 255))
    d, font = ImageDraw.Draw(sheet), ImageFont.load_default(size=22)
    for n, i in enumerate(keep):
        x, y, w, h = bx[i]
        cx, cy = (n % cols) * cell, (n // cols) * cell
        sheet.alpha_composite(img.crop((x, y, x + w, y + h)).resize((w * k, h * k), Image.NEAREST), (cx + (cell - w * k) // 2, cy + cell - h * k - 4))
        d.text((cx + 3, cy + 2), str(i), fill=(255, 255, 0, 255), font=font)
    sheet.save(out)
    print(json.dumps({i: bx[i] for i in keep}))


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "grid":
        return grid(sys.argv[2], sys.argv[3])
    if len(sys.argv) != 4 or sys.argv[1] != "add":
        print(__doc__)
        sys.exit(1)
    cid, src = sys.argv[2], Path(sys.argv[3])
    img = Image.open(src).convert("RGBA")
    ref = json.loads((SPR / "layouts" / f"{REF}.json").read_text())
    same = img.size == tuple(ref["size"]) and all(opaque_share(img, r) > 0.25 and colourful(img, r) for fs in ref["frames"].values() for r in fs)
    layout = REF
    if not same:
        bs = [b for b in boxes(img) if colourful(img, b)]
        tall = sorted([b for b in bs if b[3] >= b[2] * 1.2], key=lambda b: (b[1], b[0]))
        wide = sorted([b for b in bs if b[2] > b[3] * 1.2], key=lambda b: -b[2] * b[3])
        if not tall:
            sys.exit(f"No standing frames found in {src}")
        stand = tall[0]
        idle = tall[:4] if len(tall) >= 4 else [stand]
        auto = {
            "about": f"Automatic layout for {cid} (tools/sprites.py): poses are guesses, hand-fix as needed.",
            "size": list(img.size), "anchor": "bottom-center",
            "frames": {"stand": [stand], "idle": idle, "walk": tall[1:3] or [stand], "attack": tall[4:6] or [stand],
                       "cast": tall[6:8] or [stand], "hurt": [stand], "low": [stand], "ko": [wide[0]] if wide else [stand],
                       "victory": [stand]},
            "fps": ref["fps"],
        }
        layout = f"auto-{cid}"
        (SPR / "layouts" / f"{layout}.json").write_text(json.dumps(auto, indent=1) + "\n")
    shutil.copyfile(src, SPR / f"{cid}.png")
    idx = json.loads((SPR / "index.json").read_text())
    idx[cid] = {"sheet": f"{cid}.png", "layout": layout}
    (SPR / "index.json").write_text(json.dumps(idx, indent=2) + "\n")
    print(f"{cid}: {'same layout as Refia' if same else 'automatic layout ' + layout}")


if __name__ == "__main__":
    main()
