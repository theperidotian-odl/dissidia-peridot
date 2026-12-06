#!/usr/bin/env python3
"""Slice battle-background sheets into site/backdrops/*.jpg and write site/backdrops/index.json.

    python3 tools/backdrops.py <folder with ff1.png ff2.png ff4.png ff5.png ff6-a.png ff6-b.png>

Sheets were supplied by Peridot (FF1, FF2, FF4, FF5 and two FF6 sets; the larger FF6 set was ripped by Crasher TN).
Each sheet is a regular grid: GRIDS gives the first cell's corner, the pitch and the picture size. PICKS names each
cell and lists the pools it joins. A pool is a terrain (plains, forest, ...) or a battle kind or place (dungeon, boss,
crystal, castle, base for thrones, urban for towns); site/app.js picks one picture per battle from its pool.
Needs Pillow.
"""
import json, sys

from backdrop_map import DUNGEONS, REGIONS
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "backdrops"
# sheet -> (x0, y0, pitch x, pitch y, width, height, saved size or None to keep)
GRIDS = {
    "ff1": (24, 16, 516, 260, 472, 232, None),
    "ff2": (22, 14, 514, 258, 472, 232, None),
    "ff4": (22, 14, 514, 258, 472, 232, None),
    "ff5": (22, 14, 514, 258, 472, 232, None),
    "ff6-a": (0, 0, 1136, 640, 1136, 640, (672, 378)),
    "ff6-b": (20, 12, 512, 256, 472, 232, None),
}
# sheet -> {(row, col): (name, pools)}; a 4-tuple key (x, y, w, h) is a free crop.
PICKS = {
    "ff1": {
        (0, 0): ("grass", "plains"), (0, 1): ("forest-path", "forest"), (0, 2): ("forest-bright", "forest"), (0, 3): ("stumps", "plains"),
        (1, 0): ("marsh", "swamp"), (1, 1): ("swamp-pool", "swamp"), (1, 2): ("waterfall", "water"), (1, 3): ("river", "water"),
        (2, 0): ("coast", "water"), (2, 1): ("ruined-temple", "dungeon castle"), (2, 2): ("sunken-shrine", "dungeon water"), (2, 3): ("pillared-hall", "castle"),
        (3, 0): ("sea-pier", "water"), (3, 1): ("sea-shrine", "dungeon"), (3, 2): ("sky-gate", "dungeon"), (3, 3): ("warp-hall", "crystal"),
        (4, 0): ("gold-temple", "dungeon"), (4, 1): ("gold-carpet", "castle base"), (4, 2): ("earth-cave", "cave"), (4, 3): ("earth-altar", "boss"),
        (5, 0): ("green-cave", "swamp cave"), (5, 1): ("rose-cave", "cave"), (5, 2): ("volcano", "volcanic"), (5, 3): ("volcano-altar", "boss volcanic"),
        (6, 0): ("ice-cave", "snow"), (6, 1): ("sand-cave", "cave"), (6, 2): ("wasteland", "desert"), (6, 3): ("dunes", "desert"),
        (7, 0): ("town", "urban"), (7, 1): ("ship", "water"), (7, 2): ("void", "void boss"),
    },
    "ff2": {
        (0, 0): ("grass", "plains"), (0, 1): ("forest", "forest"), (0, 2): ("marsh", "swamp"), (0, 3): ("desert", "desert"),
        (1, 0): ("snowfield", "snow"), (1, 1): ("ship", "water"), (1, 2): ("ramparts", "castle"), (1, 3): ("throne-carpet", "base"),
        (2, 0): ("green-hall", "castle"), (2, 1): ("teal-hall", "castle"), (2, 2): ("sand-hall", "dungeon"), (2, 3): ("blue-hall", "castle"),
        (3, 0): ("temple", "dungeon"), (3, 1): ("temple-fire", "dungeon volcanic"), (3, 2): ("temple-ice", "dungeon"), (3, 3): ("temple-rose", "dungeon"),
        (4, 0): ("machine", "base dungeon"), (4, 1): ("frost-hall", "castle"), (4, 2): ("flesh", "boss"), (4, 3): ("crystal-cave", "cave crystal"),
        (5, 0): ("crystal-palace", "crystal"), (5, 1): ("star-floor", "void crystal"), (5, 2): ("root-ruins", "dungeon"), (5, 3): ("blue-cave", "cave"),
        (6, 0): ("rock-cave", "cave"), (6, 1): ("root-moss", "swamp"), (6, 2): ("snow-cave", "snow"), (6, 3): ("gold-ruins", "dungeon"),
        (7, 0): ("plaza", "urban"), (7, 1): ("sandstone-town", "urban"), (7, 2): ("glow-cave", "cave"), (7, 3): ("inn", "urban"),
        (8, 0): ("brown-hall", "dungeon"), (8, 1): ("crystal-field", "crystal void"),
    },
    "ff4": {
        (0, 0): ("grass", "plains"), (0, 1): ("cave-brown", "cave"), (0, 2): ("desert", "desert"), (0, 3): ("underground-lake", "water"),
        (1, 0): ("forest", "forest"), (1, 1): ("mountain", "mountain"), (1, 2): ("cave-moonlit", "dungeon"), (1, 3): ("lava", "volcanic"),
        (2, 0): ("cave-rose", "cave boss"), (2, 1): ("flesh-red", "void boss"), (2, 2): ("flesh-green", "swamp"), (2, 3): ("ice-cave", "snow"),
        (3, 0): ("moon", "void"), (3, 1): ("crystal-floor", "crystal"), (3, 2): ("airship", "base"), (3, 3): ("tower", "castle dungeon"),
        (4, 0): ("night-sea", "water"), (4, 1): ("tech-blue", "base"), (4, 2): ("tech-pink", "dungeon boss"), (4, 3): ("beach", "water"),
        (5, 0): ("red-sky", "volcanic"), (517, 1293, 471, 231): ("cave-teal", "cave dungeon"),
    },
    "ff5": {
        (0, 0): ("grass-lake", "plains"), (0, 1): ("forest-clearing", "forest"), (0, 2): ("desert", "desert"), (0, 3): ("lake", "water"),
        (1, 0): ("ship-hold", "dungeon"), (1, 1): ("cave-blue", "cave dungeon"), (1, 2): ("castle-hall", "castle"), (1, 3): ("castle-terrace", "urban"),
        (2, 0): ("castle-hall-dim", "castle"), (2, 1): ("castle-rampart", "castle"), (2, 2): ("library", "urban"), (2, 3): ("forest-glade", "forest"),
        (3, 0): ("grass-hills", "plains"), (3, 1): ("temple", "dungeon"), (3, 2): ("roots", "swamp"), (3, 3): ("ship-deck", "water"),
        (4, 0): ("ruins", "dungeon"), (4, 1): ("ghost-ship", "dungeon"), (4, 2): ("castle-wall", "castle"), (4, 3): ("rift", "void boss"),
        (5, 0): ("shrine-blue", "crystal"), (5, 1): ("desert-pits", "desert"), (5, 2): ("grass-night", "plains"), (5, 3): ("temple-gold", "base"),
        (6, 0): ("forest-dark", "forest"), (6, 1): ("temple-torch", "boss"), (6, 2): ("library-dim", "dungeon"), (6, 3): ("forest-dead", "swamp"),
    },
    "ff6-a": {
        (7, 0): ("plains", "plains"), (3, 2): ("forest", "forest"), (3, 3): ("swamp", "swamp"), (10, 0): ("desert", "desert"),
        (1, 3): ("mountain", "mountain"), (7, 3): ("snow", "snow"), (7, 1): ("water", "water"), (8, 3): ("urban", "urban"),
        (2, 0): ("cave", "cave"), (4, 2): ("volcanic", "volcanic"), (4, 3): ("void", "void"), (6, 0): ("base", "base"),
        (2, 1): ("dungeon", "dungeon"), (2, 2): ("boss", "boss"), (3, 0): ("crystal", "crystal"), (4, 1): ("castle", "castle"),
        (5, 3): ("cliffs", "plains mountain"), (9, 3): ("meadow", "plains"), (0, 1): ("sky-bridge", "void boss"),
        (1136, 6400, 1040, 585): ("golden-light", "base boss"), (2, 3): ("colosseum", "base"), (6, 2): ("dark-forest", "swamp forest"),
        (9, 1): ("village", "urban"), (8, 0): ("opera", "urban"),
    },
    "ff6-b": {
        (0, 0): ("grass", "plains"), (0, 1): ("autumn-forest", "forest"), (0, 2): ("desert", "desert"), (0, 3): ("forest", "forest"), (0, 4): ("castle-hall", "castle"),
        (1, 0): ("wasteland", "desert"), (1, 1): ("lone-tree", "plains"), (1, 2): ("snow-town", "snow urban"), (1, 3): ("cave-blue", "cave"), (1, 4): ("cave-green", "cave"),
        (2, 0): ("cliffs", "plains mountain"), (2, 1): ("mine", "cave dungeon"), (2, 2): ("camp", "plains"), (2, 3): ("throne-room", "base castle"), (2, 4): ("cave-deep", "cave"),
        (3, 0): ("snowfield", "snow"), (3, 1): ("town", "urban"), (3, 2): ("factory", "dungeon base"), (3, 3): ("crags", "mountain"), (3, 4): ("tower-lava", "volcanic boss"),
        (4, 0): ("opera", "urban"), (4, 1): ("rafters", "dungeon"), (4, 2): ("fire-floor", "volcanic"), (4, 3): ("station", "dungeon"), (4, 4): ("magitek", "base"),
        (5, 0): ("colosseum", "base"), (5, 1): ("magitek-2", "base dungeon"), (5, 2): ("ruined-town", "urban"), (5, 3): ("castle-red", "castle"), (5, 4): ("castle-red-2", "castle"),
        (6, 0): ("castle-night", "castle"), (6, 1): ("veldt", "swamp"), (6, 2): ("seabed", "water"), (6, 3): ("train", "dungeon"), (6, 4): ("sky-bridge", "void base"),
        (7, 0): ("dark-ruins", "dungeon"), (7, 1): ("rubble", "dungeon"), (7, 2): ("cracked-lava", "volcanic"), (7, 3): ("sky-bridge-dusk", "boss void"), (7, 4): ("burning", "volcanic boss"),
        (8, 0): ("stone-hall", "castle"), (8, 1): ("wood-hall", "dungeon"), (8, 2): ("sunset-dunes", "desert"), (8, 3): ("sky-bridge-day", "void"), (8, 4): ("tendrils", "boss void"),
        (9, 0): ("dusk-town", "urban"), (9, 1): ("pit", "dungeon"), (9, 2): ("pit-2", "base"),
        (2558, 106, 469, 266): ("kefka-tower", "base boss"),
    },
}
KEYS = ["plains", "forest", "mountain", "snow", "water", "desert", "swamp", "urban", "cave", "volcanic", "void", "base",
        "castle", "crystal", "dungeon", "boss"]


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.jpg"):
        old.unlink()
    pools = {k: [] for k in KEYS}
    for sheet, picks in PICKS.items():
        im = Image.open(src / f"{sheet}.png").convert("RGB")
        x0, y0, px, py, w, h, size = GRIDS[sheet]
        for cell, (name, keys) in picks.items():
            box = (cell[0], cell[1], cell[0] + cell[2], cell[1] + cell[3]) if len(cell) == 4 else \
                (x0 + cell[1] * px, y0 + cell[0] * py, x0 + cell[1] * px + w, y0 + cell[0] * py + h)
            pic = im.crop(box)
            if size:
                pic = pic.resize(size, Image.LANCZOS)
            file = f"{sheet}-{name}"
            pic.save(OUT / f"{file}.jpg", quality=84)
            for k in keys.split():
                pools[k].append(file)
    about = "Battle backgrounds by pool (terrain, battle kind or place), by dungeon id and by region key (tools/backdrop_map.py). Built by tools/backdrops.py; see credits.html."
    (OUT / "index.json").write_text(json.dumps({"about": about, "pools": pools, "dungeons": {k: v.split() for k, v in DUNGEONS.items()}, "regions": {k: v.split() for k, v in REGIONS.items()}}, indent=1) + "\n")
    print(sum(len(p) for p in PICKS.values()), "backdrops;", {k: len(v) for k, v in pools.items()})


if __name__ == "__main__":
    main()
