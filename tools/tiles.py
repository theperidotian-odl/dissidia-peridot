#!/usr/bin/env python3
"""Cut map terrain swatches into site/tiles/terrain.png (sepia-softened, for the war map) and terrain-raw.png.

    python3 tools/tiles.py <folder with mcNN_N.dat.png tilesets> <overworld atlas png>

Open-world terrains come from the overworld atlas Peridot supplied (16-pixel tiles on a grid; picks are (col, row, w, h)
in tiles of the panel that starts at OW_ORIGIN). A pick of one tile repeats to fill a 32x32 swatch; forests and
mountains keep their whole 48x48 clump so they repeat as clumps. Cave, swamp, volcanic and void have no match in the
atlas, so they keep the Final Fantasy V (mobile, 2013) map tilesets ripped by Deathbringer: (tileset, col, row) in
32-pixel tiles. terrain.json lists each swatch's rectangle in the strip. Needs Pillow.
"""
import json, sys
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "tiles"
T = 32
OW, OW_ORIGIN = 16, (514, 514)
# terrain -> ("ow", col, row, w, h) from the overworld atlas, or (tileset, col, row) from the FF5 tilesets.
PICKS = {
    "plains":   ("ow", 0, 0, 1, 1),
    "forest":   ("ow", 0, 1, 3, 3),
    "mountain": ("ow", 6, 1, 3, 3),
    "snow":     ("ow", 12, 1, 3, 3),
    "water":    ("ow", 11, 5, 1, 1),
    "desert":   ("ow", 0, 12, 1, 1),
    "swamp":    ("mc44_0", 1, 8),
    "urban":    ("ow", 1, 7, 2, 1),
    "cave":     ("mc48_0", 4, 5),
    "volcanic": ("mc39_0", 0, 1),
    "void":     ("mc30_0", 4, 3),
    "base":     ("ow", 3, 10, 2, 2),
}
SEPIA = 0.2  # share of sepia mixed in


def soften(tile):
    rgb, a = tile.convert("RGB"), tile.getchannel("A")
    sep = ImageOps.colorize(ImageOps.grayscale(rgb), "#2b1d10", "#f3e6c8")
    out = Image.blend(rgb, sep, SEPIA).convert("RGBA")
    out.putalpha(a)
    return out


def cut(pick, mc, ow):
    if pick[0] != "ow":
        name, cx, cy = pick
        return Image.open(mc / f"{name}.dat.png").convert("RGBA").crop((cx * T, cy * T, cx * T + T, cy * T + T))
    _, c, r, w, h = pick
    x, y = OW_ORIGIN[0] + c * OW, OW_ORIGIN[1] + r * OW
    tile = ow.crop((x, y, x + w * OW, y + h * OW))
    if w * OW >= T and h * OW >= T:
        return tile
    out = Image.new("RGBA", (T, T))  # repeat a small pick to fill one swatch
    for yy in range(0, T, h * OW):
        for xx in range(0, T, w * OW):
            out.paste(tile, (xx, yy))
    return out


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    mc, ow = Path(sys.argv[1]), Image.open(sys.argv[2]).convert("RGBA")
    tiles = {k: cut(p, mc, ow) for k, p in PICKS.items()}
    width, height = sum(t.width for t in tiles.values()), max(t.height for t in tiles.values())
    sheet = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    raw = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    rects, x = {}, 0
    for k, tile in tiles.items():
        sheet.paste(soften(tile), (x, 0))
        raw.paste(tile, (x, 0))
        rects[k] = [x, 0, tile.width, tile.height]
        x += tile.width
    OUT.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT / "terrain.png")
    raw.save(OUT / "terrain-raw.png")
    about = ("Terrain swatches in terrain.png (sepia-softened, for the map) and terrain-raw.png (full colour, for battle "
             "backdrops). Open-world terrain from the overworld atlas supplied by the project owner; cave, swamp, volcanic "
             "and void from Final Fantasy V (mobile, 2013) map tilesets, ripped by Deathbringer.")
    meta = {"about": about, "size": T, "keys": list(tiles), "rects": rects}
    (OUT / "terrain.json").write_text(json.dumps(meta, indent=1) + "\n")
    print("wrote", len(tiles), "swatches")


if __name__ == "__main__":
    main()
