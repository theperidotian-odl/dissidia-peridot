#!/usr/bin/env python3
"""Cut map terrain swatches from the FF5 (mobile) map tilesets into site/tiles/terrain.png.

    python3 tools/tiles.py <folder with mcNN_N.dat.png tilesets>

Each terrain kind (plains, forest, ...) gets one seamless 32x32 tile, picked by hand below as (tileset, column, row) in
32-pixel tile units, plus a 2x2 block for battle backdrops. The tiles are softened toward sepia so they sit under the
parchment wash of the war map. Tilesets: Final Fantasy V (mobile, 2013), ripped by Deathbringer (The Spriters Resource).
Needs Pillow.
"""
import json, sys
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "tiles"
T = 32
# terrain -> (tileset, col, row). Hand-picked interior tiles that repeat without seams.
PICKS = {
    "plains":   ("mc00_0", 2, 3),
    "forest":   ("mc00_0", 1, 1),
    "mountain": ("mc00_0", 7, 1),
    "snow":     ("mc00_0", 13, 1),
    "water":    ("mc00_0", 0, 4),
    "desert":   ("mc22_0", 7, 9),
    "swamp":    ("mc44_0", 1, 8),
    "urban":    ("mc22_0", 12, 0),
    "cave":     ("mc48_0", 4, 5),
    "volcanic": ("mc39_0", 0, 1),
    "void":     ("mc30_0", 4, 3),
    "base":     ("mc22_0", 12, 0),
}
SEPIA = 0.35  # share of sepia mixed in


def soften(tile):
    rgb, a = tile.convert("RGB"), tile.getchannel("A")
    sep = ImageOps.colorize(ImageOps.grayscale(rgb), "#2b1d10", "#f3e6c8")
    out = Image.blend(rgb, sep, SEPIA).convert("RGBA")
    out.putalpha(a)
    return out


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    keys = list(PICKS)
    sheet = Image.new("RGBA", (T * len(keys), T), (0, 0, 0, 0))
    raw = Image.new("RGBA", (T * len(keys), T), (0, 0, 0, 0))
    for i, k in enumerate(keys):
        name, cx, cy = PICKS[k]
        tile = Image.open(src / f"{name}.dat.png").convert("RGBA").crop((cx * T, cy * T, cx * T + T, cy * T + T))
        sheet.paste(soften(tile), (i * T, 0))
        raw.paste(tile, (i * T, 0))
    OUT.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT / "terrain.png")
    raw.save(OUT / "terrain-raw.png")
    (OUT / "terrain.json").write_text(json.dumps({"about": "Terrain swatches (32x32) in terrain.png (sepia-softened, for the map) and terrain-raw.png (full colour, for battle backdrops). From Final Fantasy V (mobile, 2013) map tilesets, ripped by Deathbringer.", "size": T, "keys": keys}, indent=1) + "\n")
    print("wrote", len(keys), "swatches")


if __name__ == "__main__":
    main()
