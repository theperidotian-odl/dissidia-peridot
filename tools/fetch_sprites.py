#!/usr/bin/env python3
"""Fetch FFRK battle sprite sheets from The Spriters Resource for the drafted heroes (run by the Fetch sprites
workflow on GitHub Actions; Peridot chose this on 2026-12-06).

    npm run -s draft-ids > /tmp/draft.json
    python3 tools/fetch_sprites.py /tmp/draft.json

For each hero without a sheet in site/sprites/index.json it finds the hero's sheet on the game's page, downloads the
PNG and registers it with tools/sprites.py (Refia's layout if it matches, else an automatic one). It is polite: one
request at a time, a pause between requests, and a hero that already has a sheet is never fetched again. A hero it
cannot match keeps the placeholder token. data/sprites/sources.json pins a hero to a sheet page by hand
({"id": "https://www.spriters-resource.com/.../sheet/NNNNN/"}) when the automatic match is wrong or missing.

Written without being able to see the site from Claude's sandbox, so the page parsing is deliberately forgiving and
everything it decides is printed to the workflow log.
"""
import html, json, re, subprocess, sys, time, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPR = ROOT / "site" / "sprites"
SOURCES = ROOT / "data" / "sprites" / "sources.json"
BASE = "https://www.spriters-resource.com"
GAME = f"{BASE}/mobile/finalfantasyrecordkeeper/"
UA = "dissidia-peridot sprite fetcher (GitHub Actions; one request every few seconds)"
PAUSE = 3.0


def get(url, binary=False):
    time.sleep(PAUSE)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read()
    return data if binary else data.decode("utf-8", "replace")


def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def sheet_links(page):
    """(name, absolute url) for every sheet link on a listing page."""
    out = []
    for m in re.finditer(r'<a[^>]+href="([^"]*/sheet/\d+/?)"[^>]*>(.*?)</a>', page, re.S | re.I):
        href, inner = m.group(1), m.group(2)
        title = re.search(r'title="([^"]+)"', m.group(0))
        text = title.group(1) if title else re.sub(r"<[^>]+>", " ", inner)
        name = html.unescape(re.sub(r"\s+", " ", text)).strip()
        if name:
            out.append((name, urllib.parse.urljoin(BASE, href)))
    return out


def image_url(page, page_url):
    """The full-size PNG of a sheet page: a /media/assets/... image, else a download link."""
    for pat in (r'(?:href|src)="([^"]*/media/assets/[^"]+\.png[^"]*)"', r'href="([^"]*/download/\d+/?[^"]*)"', r'(?:href|src)="([^"]*/resources/sheets/[^"]+\.png[^"]*)"'):
        m = re.search(pat, page, re.I)
        if m:
            return urllib.parse.urljoin(page_url, html.unescape(m.group(1)))
    return None


def best_match(name, links):
    n = norm(name)
    exact = [l for l in links if norm(l[0]) == n]
    if exact:
        return exact[0]
    # "Refia (Battle)", "Refia - Sprites": the sheet name starts with the hero's name.
    starts = sorted([l for l in links if norm(l[0]).startswith(n)], key=lambda l: len(l[0]))
    return starts[0] if starts else None


def main():
    heroes = json.loads(Path(sys.argv[1]).read_text())
    index = json.loads((SPR / "index.json").read_text())
    pinned = json.loads(SOURCES.read_text()) if SOURCES.exists() else {}
    todo = [h for h in heroes if h["id"] not in index]
    print(f"{len(heroes)} drafted, {len(todo)} without a sheet")
    if not todo:
        return
    links = []
    try:
        listing = get(GAME)
        links = sheet_links(listing)
        print(f"Game page: {len(links)} sheet links")
    except Exception as e:  # keep going with pinned sources
        print(f"Could not read the game page: {e}")
    added, missing = [], []
    for h in todo:
        hid, name = h["id"], h["name"]
        page_url = pinned.get(hid)
        if not page_url:
            m = best_match(name, links)
            page_url = m[1] if m else None
            if m:
                print(f"{hid}: matched '{m[0]}' -> {page_url}")
        if not page_url:
            print(f"{hid}: no sheet found for '{name}' (pin one in data/sprites/sources.json)")
            missing.append(hid)
            continue
        try:
            img = image_url(get(page_url), page_url)
            if not img:
                raise RuntimeError("no image link on the sheet page")
            data = get(img, binary=True)
            if not data.startswith(b"\x89PNG"):
                raise RuntimeError(f"not a PNG ({img})")
            tmp = Path(f"/tmp/{hid}.png")
            tmp.write_bytes(data)
            subprocess.run([sys.executable, str(ROOT / "tools" / "sprites.py"), "add", hid, str(tmp)], check=True)
            added.append(hid)
        except Exception as e:
            print(f"{hid}: failed: {e}")
            missing.append(hid)
    print(f"Added {len(added)}: {', '.join(added) or '-'}")
    print(f"Still placeholders {len(missing)}: {', '.join(missing) or '-'}")


if __name__ == "__main__":
    main()
