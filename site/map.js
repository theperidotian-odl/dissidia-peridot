// Dissidia Peridot: the war map. A parchment war map in the style of a field commander's chart: biome tiles inked onto
// parchment, a colour wash per side with a glowing front line where they meet, crystals glowing in their holder's colour,
// party markers (leader sprite on a side-coloured base, HP bar, size, dotted trail to where they're heading), battle
// flashes and pop-ups, a scoreboard strip, a dawn-to-dusk tint over each 8-hour session, and character cards.
// Loaded after app.js and uses its state (S), helpers (stateAt, hexCenter, name, esc, ...) and sprites (hasSprite, drawSprite).
"use strict";

// Deeper side colours for ink on parchment (same hues as COL in app.js: blue vs vermilion, colour-blind safe).
const MAPCOL = { cosmos: "#2c78d8", chaos: "#d9581f" };
const RGB = { cosmos: "44,120,216", chaos: "217,88,31" };
const INK = "#3b2b1a";
const PARCH = "#ecdfbd";
const TERRAIN_COLOR = {
  plains: "#cfc58e", forest: "#9fb174", mountain: "#b39d7d", desert: "#e2cb8d", snow: "#ece9df", swamp: "#99a179",
  water: "#8db3bf", urban: "#c2b49a", cave: "#a69483", volcanic: "#bf7c62", void: "#9b8db0", base: "#cdbf9f",
};
const FLASH_WINDOW = 4 * MIN; // how long (sim time) a battle flash or pop-up stays on the map
const FONT_PIXEL = '"Silkscreen", "Pixelify Sans", monospace';
const FONT_MAP = '"Cinzel", "Trajan Pro", Georgia, serif';

const M = { base: null, baseKey: "", terrPaths: null, terrKey: "", hatch: null, paper: null, lastFrame: 0, pending: new Set(), sbHtml: "", card: null, cardCount: -1 };

/** Deterministic 0..1 noise per hex, so biome glyphs don't jump around between frames. */
function hh(i, k) {
  let x = Math.imul(i + 1, 374761393) ^ Math.imul(k + 7, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** Screen transform for this frame (same maths as toScreen in app.js, without a layout read per point). */
function view() {
  const r = canvas.getBoundingClientRect();
  const z = S.cam.z, cx = r.width / 2 - S.cam.x * z, cy = (r.height - 50) / 2 - S.cam.y * z;
  return { w: r.width, h: r.height, z, s: S.size * z, sx: (x) => x * z + cx, sy: (y) => y * z + cy };
}

function hexPathOn(c, cx, cy, s) {
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (60 * k - 30);
    const x = cx + s * Math.cos(a), y = cy + s * Math.sin(a);
    k ? c.lineTo(x, y) : c.moveTo(x, y);
  }
  c.closePath();
}

/** Neighbours of hex i as [j, edge] pairs (odd-r offset rows, pointy-top hexes; edge k runs from vertex k to k+1). */
function neighbours(i) {
  const W = S.world.grid.w, H = S.world.grid.h;
  const col = i % W, row = Math.floor(i / W);
  const nb = row & 1 ? [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]] : [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
  const edgeIdx = [0, 5, 4, 3, 2, 1];
  const out = [];
  nb.forEach(([dc, dr], k) => {
    const c2 = col + dc, r2 = row + dr;
    if (c2 < 0 || r2 < 0 || c2 >= W || r2 >= H) return;
    out.push([r2 * W + c2, edgeIdx[k]]);
  });
  return out;
}
function edgeTo(path, x, y, s, e) {
  const a0 = (Math.PI / 180) * (60 * e - 30), a1 = a0 + Math.PI / 3;
  path.moveTo(x + s * Math.cos(a0), y + s * Math.sin(a0));
  path.lineTo(x + s * Math.cos(a1), y + s * Math.sin(a1));
}

function makePatterns() {
  if (M.hatch) return;
  // Chaos territory is hatched as well as tinted, so the sides differ by more than colour.
  const h = document.createElement("canvas"); h.width = h.height = 8;
  const hc = h.getContext("2d");
  hc.strokeStyle = `rgba(${RGB.chaos},.55)`; hc.lineWidth = 1.4;
  hc.beginPath(); hc.moveTo(-2, 10); hc.lineTo(10, -2); hc.moveTo(-2, 2); hc.lineTo(2, -2); hc.moveTo(6, 10); hc.lineTo(10, 6); hc.stroke();
  M.hatch = ctx.createPattern(h, "repeat");
  // Parchment grain.
  const p = document.createElement("canvas"); p.width = p.height = 160;
  const pc = p.getContext("2d");
  pc.fillStyle = PARCH; pc.fillRect(0, 0, 160, 160);
  for (let k = 0; k < 900; k++) {
    pc.fillStyle = `rgba(${hh(k, 1) < 0.5 ? "120,90,50" : "255,250,230"},${(0.03 + hh(k, 2) * 0.07).toFixed(3)})`;
    pc.fillRect(hh(k, 3) * 160, hh(k, 4) * 160, 1 + hh(k, 5) * 2, 1 + hh(k, 6) * 2);
  }
  M.paper = ctx.createPattern(p, "repeat");
}

// ---------- static layer: parchment, biome tiles, region borders (redrawn only when the camera moves) ----------

function drawGlyph(c, kind, x, y, s, i) {
  const j = (k) => (hh(i, k) - 0.5) * s * 0.7;
  c.lineWidth = Math.max(0.6, s * 0.07);
  c.strokeStyle = "rgba(59,43,26,.55)";
  if (kind === "forest") {
    for (let k = 0; k < 3; k++) {
      const tx = x + j(k * 2), ty = y + j(k * 2 + 1) * 0.8, r = s * (0.17 + hh(i, k + 9) * 0.06);
      c.fillStyle = "#6d8a4b";
      c.beginPath(); c.moveTo(tx, ty - r * 1.7); c.lineTo(tx + r, ty + r * 0.4); c.lineTo(tx - r, ty + r * 0.4); c.closePath(); c.fill(); c.stroke();
      c.beginPath(); c.moveTo(tx, ty + r * 0.4); c.lineTo(tx, ty + r * 0.9); c.stroke();
    }
  } else if (kind === "mountain" || kind === "snow" || kind === "volcanic") {
    const peaks = kind === "snow" ? 1 : 2;
    for (let k = 0; k < peaks; k++) {
      const px = x + (peaks === 2 ? (k ? s * 0.28 : -s * 0.22) : 0) + j(k) * 0.3, py = y + s * 0.25, ph = s * (0.55 + hh(i, k + 4) * 0.25), pw = s * 0.36;
      c.fillStyle = kind === "volcanic" ? "#8f5a45" : kind === "snow" ? "#d9dde2" : "#a08867";
      c.beginPath(); c.moveTo(px - pw, py); c.lineTo(px, py - ph); c.lineTo(px + pw, py); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = kind === "volcanic" ? "#e2643a" : "#f6f4ee";
      c.beginPath(); c.moveTo(px - pw * 0.3, py - ph * 0.7); c.lineTo(px, py - ph); c.lineTo(px + pw * 0.3, py - ph * 0.7); c.closePath(); c.fill();
    }
    if (kind === "volcanic") { c.strokeStyle = "rgba(80,70,70,.35)"; c.beginPath(); c.arc(x + s * 0.1, y - s * 0.6, s * 0.12, 0, 7); c.stroke(); }
  } else if (kind === "desert") {
    for (let k = 0; k < 2; k++) { c.beginPath(); c.arc(x + j(k) * 0.8, y + (k ? s * 0.2 : -s * 0.15), s * 0.28, Math.PI * 1.15, Math.PI * 1.85); c.stroke(); }
  } else if (kind === "swamp") {
    for (let k = 0; k < 3; k++) {
      const tx = x + (k - 1) * s * 0.3 + j(k) * 0.2, ty = y + s * 0.15;
      c.beginPath(); c.moveTo(tx - s * 0.1, ty); c.lineTo(tx + s * 0.1, ty); c.moveTo(tx, ty); c.lineTo(tx, ty - s * 0.22); c.moveTo(tx, ty); c.lineTo(tx - s * 0.08, ty - s * 0.16); c.moveTo(tx, ty); c.lineTo(tx + s * 0.08, ty - s * 0.16); c.stroke();
    }
  } else if (kind === "water") {
    c.strokeStyle = "rgba(40,70,90,.35)";
    for (let k = 0; k < 2; k++) {
      const wx = x + j(k) * 0.6 - s * 0.25, wy = y + (k ? s * 0.22 : -s * 0.12);
      c.beginPath(); c.moveTo(wx, wy);
      c.quadraticCurveTo(wx + s * 0.12, wy - s * 0.12, wx + s * 0.25, wy); c.quadraticCurveTo(wx + s * 0.38, wy + s * 0.12, wx + s * 0.5, wy); c.stroke();
    }
  } else if (kind === "urban") {
    c.fillStyle = "#e6dcc4";
    for (let k = 0; k < 2; k++) { const bx = x + (k ? s * 0.08 : -s * 0.3) + j(k) * 0.2, by = y - s * 0.1 + j(k + 2) * 0.3; c.fillRect(bx, by, s * 0.22, s * 0.2); c.strokeRect(bx, by, s * 0.22, s * 0.2); }
  } else if (kind === "cave") {
    c.fillStyle = "#4a3a2e"; c.beginPath(); c.arc(x, y + s * 0.2, s * 0.26, Math.PI, 0); c.closePath(); c.fill(); c.stroke();
  } else if (kind === "void") {
    c.strokeStyle = "rgba(70,40,110,.5)"; c.beginPath();
    for (let a = 0; a < 9; a += 0.3) { const r = a * s * 0.045; const px = x + Math.cos(a + i) * r, py = y + Math.sin(a + i) * r; a ? c.lineTo(px, py) : c.moveTo(px, py); }
    c.stroke();
  } else if (kind === "plains" && hh(i, 20) < 0.55) {
    for (let k = 0; k < 2; k++) { const gx = x + j(k + 3), gy = y + j(k + 5); c.beginPath(); c.moveTo(gx - s * 0.06, gy); c.lineTo(gx, gy - s * 0.12); c.lineTo(gx + s * 0.06, gy); c.stroke(); }
  }
}

// Terrain textures cut from the FF5 (mobile) map tilesets (tools/tiles.py): one 32px swatch per terrain kind, laid
// under the parchment wash so the war-map look stays but each biome reads as grass, sand, rock or water.
const TILES = { img: null, keys: [], pats: {}, raw: null };
(async () => {
  try {
    const meta = await (await fetch("tiles/terrain.json", { cache: "no-cache" })).json();
    const load = (src) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });
    [TILES.img, TILES.raw, TILES.icons] = await Promise.all([load("tiles/terrain.png"), load("tiles/terrain-raw.png"), load("tiles/icons.png").catch(() => null)]);
    TILES.keys = meta.keys; TILES.size = meta.size; TILES.rects = meta.rects; TILES.iconRects = meta.icons ?? {}; TILES.ground = meta.ground ?? {};
    M.baseKey = ""; // redraw the map with textures
  } catch {}
})();
/** A repeating pattern for a terrain kind, from the softened (map) or full-colour (battle) swatch strip. */
function tilePattern(c, kind, raw = false) {
  const i = TILES.keys.indexOf(kind), img = raw ? TILES.raw : TILES.img;
  if (i < 0 || !img) return null;
  const key = (raw ? "r:" : "") + kind;
  if (!TILES.pats[key]) {
    // Swatches can differ in size (forest and mountain clumps are 48 px); terrain.json gives each one's rectangle.
    const [x, y, w, h] = TILES.rects?.[kind] ?? [i * TILES.size, 0, TILES.size, TILES.size];
    const t = document.createElement("canvas"); t.width = w; t.height = h;
    t.getContext("2d").drawImage(img, x, y, w, h, 0, 0, w, h);
    TILES.pats[key] = t;
  }
  return c.createPattern(TILES.pats[key], "repeat");
}

function drawBase(v) {
  const W = S.world, n = W.grid.w * W.grid.h, terr = W.terrainKeys;
  const key = `${v.w}x${v.h}@${devicePixelRatio}|${S.cam.x.toFixed(2)},${S.cam.y.toFixed(2)},${v.z.toFixed(4)}`;
  if (M.base && M.baseKey === key) return;
  M.baseKey = key;
  M.base ??= document.createElement("canvas");
  M.base.width = Math.round(v.w * devicePixelRatio); M.base.height = Math.round(v.h * devicePixelRatio);
  const c = M.base.getContext("2d");
  c.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  c.fillStyle = M.paper; c.fillRect(0, 0, v.w, v.h);
  const s = v.s, pad = s * 2;
  const visible = (x, y) => x > -pad && y > -pad && x < v.w + pad && y < v.h + pad;
  // Terrain, then glyphs on top once zoomed in far enough to read them.
  for (let i = 0; i < n; i++) {
    const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
    if (!visible(x, y)) continue;
    c.beginPath(); hexPathOn(c, x, y, s * 1.02);
    c.fillStyle = TERRAIN_COLOR[terr[parseInt(W.terrain[i], 36)]] || "#bbb"; c.fill();
  }
  if (TILES.img && s >= 4) {
    // Overworld look: textured ground (grass, sand, water...) where the terrain is a surface, and one pixel-art object
    // per hex (tree clump, peaks, cave mouth, town, castle) where the overworld draws terrain as objects. Patterns are
    // anchored to the map, so they pan with it; object hexes get a flat ground colour so the object reads at any zoom.
    const k = (s * 1.35) / TILES.size, m = new DOMMatrix([k, 0, 0, k, v.sx(0), v.sy(0)]);
    const pats = {};
    c.imageSmoothingEnabled = false;
    for (let i = 0; i < n; i++) {
      const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
      if (!visible(x, y)) continue;
      const kind = terr[parseInt(W.terrain[i], 36)], icon = TILES.icons && TILES.iconRects[kind];
      c.beginPath(); hexPathOn(c, x, y, s * 1.02);
      if (icon) { c.fillStyle = TILES.ground[kind] ?? "#3d9a3a"; c.fill(); continue; }
      const p = pats[kind] ??= (() => { const q = tilePattern(c, kind); q?.setTransform(m); return q; })();
      if (p) { c.fillStyle = p; c.fill(); }
    }
    if (TILES.icons) {
      for (let i = 0; i < n; i++) {
        const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
        if (!visible(x, y)) continue;
        const kind = terr[parseInt(W.terrain[i], 36)], r = TILES.iconRects[kind];
        if (!r) continue;
        // Sized to the hex: big objects (48 px clumps, 32 px castles) fill about the hex; small ones (cave mouth,
        // 16 px tall) keep the same pixel scale, so every object shares one zoom like a real overworld.
        const scale = (s * 1.75) / 48, w = r[2] * scale, h = r[3] * scale;
        c.drawImage(TILES.icons, r[0], r[1], r[2], r[3], Math.round(x - w / 2), Math.round(y - h / 2), Math.round(w), Math.round(h));
      }
    }
    c.imageSmoothingEnabled = true;
  }
  c.fillStyle = M.paper; c.globalAlpha = TILES.img ? 0.1 : 0.35; c.fillRect(0, 0, v.w, v.h); c.globalAlpha = 1;
  // Roads: dotted ink between neighbouring road hexes.
  c.strokeStyle = "rgba(110,80,45,.55)"; c.lineWidth = Math.max(1, s * 0.09); c.setLineDash([s * 0.18, s * 0.16]);
  c.beginPath();
  for (let i = 0; i < n; i++) {
    if (W.road[i] !== "1") continue;
    const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
    if (!visible(x, y)) continue;
    for (const [j] of neighbours(i)) if (j > i && W.road[j] === "1") { const [jx, jy] = hexCenter(j); c.moveTo(x, y); c.lineTo(v.sx(jx), v.sy(jy)); }
  }
  c.stroke(); c.setLineDash([]);
  if (s >= 6) {
    for (let i = 0; i < n; i++) {
      const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
      if (!visible(x, y)) continue;
      const kind = terr[parseInt(W.terrain[i], 36)];
      if (TILES.img && s >= 5 && TILES.keys.includes(kind)) continue; // the overworld tile already shows it
      drawGlyph(c, kind, x, y, s, i);
    }
  }
  // Faint hex grid when zoomed in, dashed ink region borders always.
  if (s >= 14) {
    c.strokeStyle = "rgba(59,43,26,.10)"; c.lineWidth = 1; c.beginPath();
    for (let i = 0; i < n; i++) { const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy); if (visible(x, y)) hexPathOn(c, x, y, s); }
    c.stroke();
  }
  const borders = new Path2D();
  for (let i = 0; i < n; i++) {
    const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
    if (!visible(x, y)) continue;
    for (const [j, e] of neighbours(i)) if (W.region[j] !== W.region[i]) edgeTo(borders, x, y, s, e);
  }
  c.strokeStyle = "rgba(59,43,26,.55)"; c.lineWidth = Math.max(1, v.z * 1.2); c.setLineDash([Math.max(3, s * 0.3), Math.max(2, s * 0.2)]);
  c.stroke(borders); c.setLineDash([]);
  // Vignette, like an old map's darkened edges.
  const g = c.createRadialGradient(v.w / 2, v.h / 2, Math.min(v.w, v.h) * 0.35, v.w / 2, v.h / 2, Math.max(v.w, v.h) * 0.75);
  g.addColorStop(0, "rgba(80,50,20,0)"); g.addColorStop(1, "rgba(80,50,20,.35)");
  c.fillStyle = g; c.fillRect(0, 0, v.w, v.h);
}

// ---------- territory: colour wash per side and the glowing front line ----------

function territoryPaths(v, st) {
  const key = `${M.baseKey}|${countUpTo(S.T)}`;
  if (M.terrPaths && M.terrKey === key) return M.terrPaths;
  const W = S.world, n = W.grid.w * W.grid.h, s = v.s;
  const fill = { cosmos: new Path2D(), chaos: new Path2D() }, edge = { cosmos: new Path2D(), chaos: new Path2D() }, front = new Path2D();
  for (let i = 0; i < n; i++) {
    const o = st.owner[i];
    if (!o) continue;
    const [hx, hy] = hexCenter(i), x = v.sx(hx), y = v.sy(hy);
    if (x < -s * 2 || y < -s * 2 || x > v.w + s * 2 || y > v.h + s * 2) continue;
    hexPathOn(fill[o], x, y, s * 1.02);
    for (const [j, e] of neighbours(i)) {
      const o2 = st.owner[j];
      if (o2 === o) continue;
      if (o2 && o === "cosmos") edgeTo(front, x, y, s, e);
      else if (!o2) edgeTo(edge[o], x, y, s * 0.94, e);
    }
  }
  M.terrKey = key;
  M.terrPaths = { fill, edge, front };
  return M.terrPaths;
}

function drawTerritory(v, st, now) {
  const P = territoryPaths(v, st);
  ctx.fillStyle = `rgba(${RGB.cosmos},.24)`; ctx.fill(P.fill.cosmos);
  ctx.fillStyle = `rgba(${RGB.chaos},.20)`; ctx.fill(P.fill.chaos);
  ctx.fillStyle = M.hatch; ctx.fill(P.fill.chaos);
  ctx.lineWidth = Math.max(1.2, v.z * 1.6);
  for (const side of ["cosmos", "chaos"]) { ctx.strokeStyle = `rgba(${RGB[side]},.85)`; ctx.stroke(P.edge[side]); }
  // Front line: a pulsing glow under a crisp ink line.
  const pulse = 0.65 + 0.35 * Math.sin(now / 520);
  ctx.save();
  ctx.lineCap = "round";
  ctx.shadowColor = `rgba(255,214,120,${0.9 * pulse})`; ctx.shadowBlur = 10 + 6 * pulse;
  ctx.strokeStyle = `rgba(255,236,170,${0.85 * pulse})`; ctx.lineWidth = Math.max(3, v.z * 4);
  ctx.stroke(P.front);
  ctx.restore();
  ctx.strokeStyle = "#2a1a0d"; ctx.lineWidth = Math.max(1.2, v.z * 1.5); ctx.lineCap = "round";
  ctx.stroke(P.front);
  ctx.lineCap = "butt";
}

// ---------- labels: placed by priority, skipped when they would overlap (declutter by zoom) ----------

function labelSet() {
  const items = [];
  return {
    add(text, x, y, opt) { items.push({ text, x, y, ...opt }); },
    draw(v) {
      const placed = [];
      items.sort((a, b) => b.pri - a.pri);
      for (const L of items) {
        ctx.font = L.font;
        if ("letterSpacing" in ctx) ctx.letterSpacing = L.spacing ?? "0px";
        const w = ctx.measureText(L.text).width, h = L.size;
        const x0 = L.x - w / 2 - 2, y0 = L.y - h, box = [x0, y0, x0 + w + 4, y0 + h + 4];
        if (box[2] < 0 || box[0] > v.w || box[3] < 0 || box[1] > v.h) continue;
        if (!L.force && placed.some((b) => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3])) continue;
        placed.push(box);
        ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
        if (L.halo) { ctx.lineJoin = "round"; ctx.lineWidth = L.haloW ?? 3; ctx.strokeStyle = L.halo; ctx.strokeText(L.text, L.x, L.y); }
        ctx.fillStyle = L.fill; ctx.fillText(L.text, L.x, L.y);
      }
      if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    },
  };
}

// ---------- features: crystals, thrones, towns, dungeons ----------

function drawFeatures(v, st, now, labels) {
  const s = v.s;
  for (const f of S.world.features) {
    const [hx, hy] = hexCenter(f.hex), x = v.sx(hx), y = v.sy(hy);
    if (x < -40 || y < -40 || x > v.w + 40 || y > v.h + 40) continue;
    const r = Math.max(3.5, s * 0.5);
    ctx.lineWidth = 1; ctx.strokeStyle = INK;
    if (f.kind === "crystal") {
      const holder = st.holders[f.id];
      const rgb = holder ? RGB[holder] : "156,207,60";
      const pulse = 0.55 + 0.45 * Math.sin(now / 700 + f.hex);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * (3 + pulse));
      g.addColorStop(0, `rgba(${rgb},${0.55 * pulse + 0.2})`); g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * (3 + pulse), 0, 7); ctx.fill();
      const cg = ctx.createLinearGradient(x - r, y - r * 1.4, x + r, y + r * 1.4);
      cg.addColorStop(0, "#fff"); cg.addColorStop(0.45, `rgb(${rgb})`); cg.addColorStop(1, `rgba(${rgb},.8)`);
      ctx.fillStyle = cg;
      ctx.beginPath(); ctx.moveTo(x, y - r * 1.4); ctx.lineTo(x + r * 0.75, y); ctx.lineTo(x, y + r * 1.4); ctx.lineTo(x - r * 0.75, y); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.beginPath(); ctx.moveTo(x, y - r * 1.4); ctx.lineTo(x, y + r * 1.4); ctx.stroke();
      labels.add(f.name, x, y + r * 1.4 + 12, { pri: 70, font: `700 ${Math.max(9, Math.min(13, 9 * v.z))}px ${FONT_MAP}`, size: 11, fill: holder ? MAPCOL[holder] : "#4d6e17", halo: "rgba(236,223,189,.9)" });
    } else if (f.kind === "throne") {
      const col = MAPCOL[f.side];
      ctx.fillStyle = "#6b5236"; ctx.fillRect(x - r * 1.1, y + r * 0.55, r * 2.2, r * 0.45); ctx.strokeRect(x - r * 1.1, y + r * 0.55, r * 2.2, r * 0.45);
      ctx.fillStyle = col; ctx.beginPath(); star(x, y - r * 0.1, r * 1.2); ctx.fill(); ctx.stroke();
      const sit = st.sits.get(f.hex);
      if (sit) {
        // Throne-sit timer: the ring empties as the defenders' 10 minutes run out.
        const left = Math.max(0, 1 - (S.T - sit.t) / (10 * MIN));
        const sitter = S.heroIndex[sit.hero]?.side ?? (f.side === "cosmos" ? "chaos" : "cosmos");
        const R = r * 2.2 + 2 * Math.sin(now / 160);
        ctx.lineWidth = Math.max(3, s * 0.22);
        ctx.strokeStyle = "rgba(30,20,10,.5)"; ctx.beginPath(); ctx.arc(x, y, R, 0, 7); ctx.stroke();
        ctx.strokeStyle = MAPCOL[sitter]; ctx.shadowColor = MAPCOL[sitter]; ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(x, y, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left); ctx.stroke(); ctx.shadowBlur = 0;
        const mins = Math.ceil(left * 10);
        labels.add(sit.done ? "THRONE TAKEN" : `${name(sit.hero)} on the throne · ${mins} min`, x, y - R - 6, { pri: 100, force: true, font: `700 ${Math.max(11, 10 * v.z)}px ${FONT_PIXEL}`, size: 12, fill: "#fff", halo: MAPCOL[sitter], haloW: 4 });
      }
      labels.add(f.name, x, y + r * 1.6 + 12, { pri: 75, font: `700 ${Math.max(9, Math.min(14, 9 * v.z))}px ${FONT_MAP}`, size: 11, fill: col, halo: "rgba(236,223,189,.9)" });
    } else if (f.kind === "gate") {
      ctx.fillStyle = MAPCOL[f.side];
      ctx.beginPath(); ctx.moveTo(x - r * 0.7, y + r * 0.8); ctx.lineTo(x - r * 0.7, y - r * 0.2); ctx.arc(x, y - r * 0.2, r * 0.7, Math.PI, 0); ctx.lineTo(x + r * 0.7, y + r * 0.8); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#2a1d12"; ctx.beginPath(); ctx.moveTo(x - r * 0.3, y + r * 0.8); ctx.lineTo(x - r * 0.3, y); ctx.arc(x, y, r * 0.3, Math.PI, 0); ctx.lineTo(x + r * 0.3, y + r * 0.8); ctx.closePath(); ctx.fill();
    } else if (f.kind === "castle") {
      const holder = st.holders[f.id];
      ctx.fillStyle = holder ? MAPCOL[holder] : "#e8dfc8";
      ctx.beginPath(); ctx.moveTo(x - r * 0.8, y + r * 0.8); ctx.lineTo(x - r * 0.8, y - r * 0.6);
      for (let k = 0; k < 4; k++) { const bx = x - r * 0.8 + k * r * 0.4; ctx.lineTo(bx, y - r * 0.9); ctx.lineTo(bx + r * 0.2, y - r * 0.9); ctx.lineTo(bx + r * 0.2, y - r * 0.6); ctx.lineTo(bx + r * 0.4, y - r * 0.6); }
      ctx.lineTo(x + r * 0.8, y + r * 0.8); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (s >= 16) labels.add(f.name, x, y + r + 11, { pri: 30, font: `600 ${Math.max(9, 8 * v.z)}px ${FONT_MAP}`, size: 10, fill: INK, halo: "rgba(236,223,189,.85)" });
    } else if (f.kind === "town") {
      ctx.fillStyle = "#f3ead3";
      ctx.beginPath(); ctx.rect(x - r * 0.55, y - r * 0.1, r * 1.1, r * 0.7); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#9a4f32"; ctx.beginPath(); ctx.moveTo(x - r * 0.75, y - r * 0.1); ctx.lineTo(x, y - r * 0.75); ctx.lineTo(x + r * 0.75, y - r * 0.1); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (s >= 22) labels.add(f.name, x, y + r + 10, { pri: 20, font: `600 ${Math.max(9, 7 * v.z)}px ${FONT_MAP}`, size: 10, fill: INK, halo: "rgba(236,223,189,.85)" });
    } else if (f.kind === "dungeon") {
      ctx.fillStyle = "#8b7356"; ctx.beginPath(); ctx.moveTo(x - r, y + r * 0.6); ctx.lineTo(x, y - r * 0.8); ctx.lineTo(x + r, y + r * 0.6); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#20150d"; ctx.beginPath(); ctx.arc(x, y + r * 0.6, r * 0.38, Math.PI, 0); ctx.closePath(); ctx.fill();
      if (s >= 22) labels.add(f.name, x, y + r + 10, { pri: 18, font: `600 ${Math.max(9, 7 * v.z)}px ${FONT_MAP}`, size: 10, fill: "#5a3d22", halo: "rgba(236,223,189,.85)" });
    } else {
      ctx.fillStyle = "#7d6a52"; ctx.beginPath(); ctx.moveTo(x - r * 0.18, y + r * 0.5); ctx.lineTo(x - r * 0.1, y - r * 0.5); ctx.lineTo(x + r * 0.1, y - r * 0.5); ctx.lineTo(x + r * 0.18, y + r * 0.5); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (s >= 26) labels.add(f.name, x, y + r + 10, { pri: 10, font: `italic 600 ${Math.max(9, 6.5 * v.z)}px ${FONT_MAP}`, size: 10, fill: "#5b4a36", halo: "rgba(236,223,189,.8)" });
    }
  }
}

function star(x, y, r) {
  for (let k = 0; k < 10; k++) {
    const a = (Math.PI / 5) * k - Math.PI / 2, rr = k % 2 ? r * 0.45 : r;
    k ? ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a)) : ctx.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
  }
  ctx.closePath();
}

// ---------- squads (grunt pennants) and parties ----------

function drawSquads(v, st) {
  const s = v.s;
  for (const q of st.squads) {
    const x = v.sx(q.xy[0]), y = v.sy(q.xy[1]);
    if (x < -20 || y < -20 || x > v.w + 20 || y > v.h + 20) continue;
    const hgt = Math.max(7, s * 0.75), fw = hgt * 0.6;
    ctx.strokeStyle = INK; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y + hgt * 0.45); ctx.lineTo(x, y - hgt * 0.55); ctx.stroke();
    ctx.fillStyle = MAPCOL[q.side]; ctx.beginPath(); ctx.moveTo(x, y - hgt * 0.55);
    // Cosmos flies a plain pennant, Chaos a swallowtail: the sides differ by shape as well as colour.
    if (q.side === "cosmos") { ctx.lineTo(x + fw, y - hgt * 0.35); ctx.lineTo(x, y - hgt * 0.15); }
    else { ctx.lineTo(x + fw, y - hgt * 0.55); ctx.lineTo(x + fw * 0.6, y - hgt * 0.35); ctx.lineTo(x + fw, y - hgt * 0.15); ctx.lineTo(x, y - hgt * 0.15); }
    ctx.closePath(); ctx.fill(); ctx.lineWidth = 0.8; ctx.stroke();
    // Zoomed in, the squad's lead grunt marches beside its pennant when we have that job's sprite.
    if (s >= 14 && q.lead && hasSprite(q.lead)) drawSprite(ctx, q.lead, "walk", x - fw * 0.9, y + hgt * 0.45, Math.max(0.6, s / 28), performance.now(), q.side === "cosmos");
    if (s >= 18) { ctx.font = `700 ${Math.round(Math.max(8, s * 0.3))}px ${FONT_PIXEL}`; ctx.fillStyle = INK; ctx.textAlign = "left"; ctx.fillText(String(q.size), x + fw + 2, y - hgt * 0.2); }
  }
}

function initials(n) { const p = String(n).split(/[\s-]+/).filter(Boolean); return (p.length > 1 ? p[0][0] + p[1][0] : String(n).slice(0, 2)).toUpperCase(); }

function drawParties(v, st, now, labels) {
  const s = v.s;
  const followParty = S.follow ? st.heroes.get(S.follow)?.party : S.followParty;
  const parties = [...st.parties.values()];
  // Parties sharing a spot fan out side by side.
  const spots = new Map();
  for (const p of parties) { const k = `${Math.round(p.xy[0])},${Math.round(p.xy[1])}`; (spots.get(k) ?? spots.set(k, []).get(k)).push(p); }
  const rb = Math.max(6, s * 0.5);
  const pos = new Map();
  for (const group of spots.values()) group.forEach((p, k) => pos.set(p.id, [v.sx(p.xy[0]) + (k - (group.length - 1) / 2) * rb * 1.9, v.sy(p.xy[1])]));
  // Dotted trails to where each party is heading (all of them once zoomed in, else only the followed one).
  ctx.save(); ctx.setLineDash([2, 4]); ctx.lineCap = "round";
  for (const p of parties) {
    const goal = st.goals.get(p.id);
    if (goal === undefined || p.dungeon || goal === p.hex) continue;
    const mine = p.id === followParty;
    if (!mine && v.z < 0.7) continue;
    const [x, y] = pos.get(p.id), [gx, gy] = hexCenter(goal), tx = v.sx(gx), ty = v.sy(gy);
    ctx.strokeStyle = `rgba(${RGB[p.side]},${mine ? 0.95 : 0.55})`; ctx.lineWidth = mine ? 2.2 : 1.4;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke();
    const m = Math.max(3, s * 0.2);
    ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(tx - m, ty - m); ctx.lineTo(tx + m, ty + m); ctx.moveTo(tx + m, ty - m); ctx.lineTo(tx - m, ty + m); ctx.stroke(); ctx.setLineDash([2, 4]);
  }
  ctx.restore();
  S.markers = [];
  parties.forEach((p, order) => {
    const [x, y] = pos.get(p.id);
    if (x < -40 || y < -60 || x > v.w + 40 || y > v.h + 40) return;
    const mine = p.id === followParty, leader = p.members[0];
    ctx.globalAlpha = p.dungeon ? 0.8 : 1;
    // Shadow and side-coloured base: Cosmos a round dais, Chaos an angular one.
    ctx.fillStyle = "rgba(40,25,10,.35)"; ctx.beginPath(); ctx.ellipse(x, y + rb * 0.45, rb * 1.15, rb * 0.45, 0, 0, 7); ctx.fill();
    ctx.fillStyle = MAPCOL[p.side]; ctx.strokeStyle = mine ? "#ffd84a" : INK; ctx.lineWidth = mine ? 2.5 : 1.2;
    ctx.beginPath();
    if (p.side === "cosmos") ctx.ellipse(x, y + rb * 0.3, rb, rb * 0.42, 0, 0, 7);
    else { ctx.moveTo(x - rb, y + rb * 0.3); ctx.lineTo(x - rb * 0.5, y - rb * 0.1); ctx.lineTo(x + rb * 0.5, y - rb * 0.1); ctx.lineTo(x + rb, y + rb * 0.3); ctx.lineTo(x + rb * 0.5, y + rb * 0.7); ctx.lineTo(x - rb * 0.5, y + rb * 0.7); ctx.closePath(); }
    ctx.fill(); ctx.stroke();
    if (mine) { ctx.strokeStyle = `rgba(255,216,74,${0.5 + 0.5 * Math.sin(now / 250)})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(x, y + rb * 0.3, rb * 1.45, rb * 0.65, 0, 0, 7); ctx.stroke(); }
    // Leader: their sprite if we have one (walking while the party glides), else a token with their initials.
    const k = Math.max(0.8, s / 15);
    // FFRK sprites face left: flip to face right when walking right, and Cosmos faces right when standing.
    const flip = p.moving ? p.dir > 0 : p.side === "cosmos";
    let top = y - rb * 1.6;
    // The figure is the leader, or the first member who has a sprite sheet yet.
    const fig = hasSprite(leader) ? leader : p.members.find(hasSprite);
    if (fig && drawSprite(ctx, fig, p.moving ? "walk" : "idle", x, y + rb * 0.35, k, now, flip)) top = y + rb * 0.35 - 25 * k;
    else {
      const tr = rb * 0.85, ty = y - rb * 0.35;
      ctx.fillStyle = "#f6eedb"; ctx.strokeStyle = MAPCOL[p.side]; ctx.lineWidth = Math.max(1.5, rb * 0.2);
      ctx.beginPath(); ctx.arc(x, ty, tr, 0, 7); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; ctx.font = `700 ${Math.round(Math.max(7, tr * 0.95))}px ${FONT_PIXEL}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(initials(name(leader)), x, ty + 0.5); ctx.textBaseline = "alphabetic";
      top = ty - tr;
    }
    // Party size badge.
    const bx = x + rb * 0.95, by = top + rb * 0.25, br = Math.max(5, rb * 0.42);
    ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(bx, by, br, 0, 7); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = `700 ${Math.round(br * 1.35)}px ${FONT_PIXEL}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(p.members.length), bx, by + 0.5); ctx.textBaseline = "alphabetic";
    // Mini HP bar: the party's average HP.
    const hps = p.members.map((m) => st.heroes.get(m)?.hp ?? 100), hp = hps.reduce((a, b) => a + b, 0) / Math.max(1, hps.length);
    const bw = rb * 2, bh = Math.max(2.5, s * 0.12), hx = x - bw / 2, hy = y + rb * 0.85;
    ctx.fillStyle = "rgba(30,20,10,.75)"; ctx.fillRect(hx - 1, hy - 1, bw + 2, bh + 2);
    ctx.fillStyle = hp > 60 ? "#4cc46a" : hp > 30 ? "#e7c43a" : "#e24a3b"; ctx.fillRect(hx, hy, (bw * hp) / 100, bh);
    ctx.globalAlpha = 1;
    S.markers.push({ id: p.id, x, y: y - rb * 0.3, r: rb * 1.3, order });
    if (v.z >= 1.1 || mine) labels.add(name(leader) + (p.dungeon ? " ▾" : ""), x, hy + bh + Math.max(10, 9 * v.z), { pri: mine ? 95 : 50, font: `600 ${Math.round(Math.max(10, Math.min(15, 8 * v.z)))}px ${FONT_PIXEL}`, size: 11, fill: "#fff", halo: MAPCOL[p.side], haloW: 3, force: mine });
  });
}

// ---------- battle flashes and pop-ups ----------

function flashSpot(e, st) {
  if (e.spot && /^\d+$/.test(e.spot)) return +e.spot;
  for (const u of e.units) { const h = st.heroes.get(u); if (h) return st.parties.get(h.party)?.hex ?? h.hex; }
  return -1;
}

function needBattles(t) {
  const sess = Math.min(4, Math.floor(t / (8 * HOUR)) + 1);
  if (S.loadedBattles.has(sess) || M.pending.has(sess)) return;
  M.pending.add(sess);
  getJson(`data/cycle-${S.cycle}/battles-s${sess}.json`).then((b) => { Object.assign(S.battles, b); S.loadedBattles.add(sess); }).catch(() => S.loadedBattles.add(sess)).finally(() => M.pending.delete(sess));
}

function popText(text, x, y, size, fill, edge, alpha) {
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.font = `700 ${Math.round(size)}px ${FONT_PIXEL}`; ctx.textAlign = "center";
  ctx.lineJoin = "round"; ctx.lineWidth = Math.max(3, size * 0.28); ctx.strokeStyle = edge; ctx.strokeText(text, x, y);
  ctx.fillStyle = fill; ctx.fillText(text, x, y);
  ctx.globalAlpha = 1;
}

function swords(x, y, r, col) {
  ctx.save(); ctx.translate(x, y); ctx.lineCap = "round";
  for (const sgn of [1, -1]) {
    ctx.save(); ctx.rotate(sgn * Math.PI / 4);
    ctx.strokeStyle = "#2a1a0d"; ctx.lineWidth = Math.max(3, r * 0.32); ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(0, r * 0.7); ctx.stroke();
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.5, r * 0.17); ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(0, r * 0.5); ctx.stroke();
    ctx.strokeStyle = "#2a1a0d"; ctx.lineWidth = Math.max(2, r * 0.2); ctx.beginPath(); ctx.moveTo(-r * 0.35, r * 0.5); ctx.lineTo(r * 0.35, r * 0.5); ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawFlashes(v, st, now) {
  const s = v.s, T = S.T;
  let idx = countUpTo(T) - 1;
  const seen = new Set(), stack = new Map();
  for (; idx >= 0; idx--) {
    const e = S.events[idx];
    if (T - e.t > FLASH_WINDOW) break;
    const age = (T - e.t) / FLASH_WINDOW, fade = 1 - age;
    const type = e.type, kind = e.data?.kind;
    if (!["battle.end", "unit.ko", "unit.fully_defeated", "battle.highlight", "crystal.taken", "castle.taken", "throne.sit_start", "side.fallen", "battle.fronts"].includes(type)) continue;
    const hex = flashSpot(e, st);
    if (hex < 0) continue;
    const [hx, hy] = hexCenter(hex), x = v.sx(hx);
    // Pop-ups on the same spot stack upwards instead of printing over each other.
    const lift = type === "battle.end" ? 0 : stack.get(hex) ?? 0;
    if (lift >= 3) continue; // at most three pop-ups per spot; the newest win
    if (type !== "battle.end") stack.set(hex, lift + 1);
    const y = v.sy(hy) - s * 0.4 - lift * Math.max(14, s * 0.8);
    if (x < -60 || y < -60 || x > v.w + 60 || y > v.h + 60) continue;
    if (type === "battle.end") {
      const big = kind === "skirmish" || kind === "crystal" || kind === "boss";
      if (!big && s < 9 && kind !== "grunts") continue;
      const key = `b${hex}`; if (seen.has(key)) continue; seen.add(key);
      const col = big ? "#ffcf3a" : "#f1e6c8";
      // Clash pulse: rings ripple out of the battle spot.
      for (let k = 0; k < 2; k++) {
        const ph = ((now / 1100) + k / 2) % 1;
        ctx.strokeStyle = `rgba(255,${big ? 190 : 235},${big ? 60 : 200},${(1 - ph) * fade * 0.9})`; ctx.lineWidth = big ? 3 : 2;
        ctx.beginPath(); ctx.arc(x, y + s * 0.4, s * (0.4 + ph * (big ? 1.8 : 1.1)), 0, 7); ctx.stroke();
      }
      const pop = age < 0.05 ? 1 + (0.05 - age) * 8 : 1;
      ctx.globalAlpha = Math.min(1, fade * 1.6);
      swords(x, y - s * 0.4, Math.max(5, s * (big ? 0.55 : 0.38)) * pop, col);
      ctx.globalAlpha = 1;
      // Damage pop-ups: the biggest hits of the battle float up from the clash.
      const b = S.battles[e.data?.battle];
      if (!b && e.data?.battle) needBattles(e.t);
      if (b && (big || s >= 14)) {
        const hits = [];
        for (const [, a, , , amts] of b.log) for (const n of amts) if (n > 0) hits.push([n, a]);
        hits.sort((p, q) => q[0] - p[0]);
        hits.slice(0, big ? 3 : 2).forEach(([n, a], k) => {
          const t0 = k * 0.12, f = (age - t0) / 0.5;
          if (f < 0 || f > 1) return;
          const side = b.fighters[a][1] === 0 ? "cosmos" : "chaos";
          popText(n.toLocaleString(), x + (k - 1) * s * 0.7, y - s * 0.9 - f * s * 1.6, Math.max(10, s * (k ? 0.5 : 0.62)), k ? "#fff" : "#ffe14d", side === "cosmos" ? "#123a6b" : "#6b1f0a", 1.2 - f);
        });
      }
    } else if (type === "unit.ko") {
      popText(`KO! ${name(e.units[0])}`, x, y - s * 0.6 - age * s * 1.2, Math.max(11, s * 0.6), "#ff5a4a", "#2a0a05", fade * 1.5);
    } else if (type === "unit.fully_defeated") {
      ctx.strokeStyle = `rgba(150,20,20,${fade})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y + s * 0.4, s * (0.6 + age * 2.5), 0, 7); ctx.stroke();
      popText(`☠ ${name(e.units[0])} DEFEATED`, x, y - s * 1.0 - age * s, Math.max(12, s * 0.7), "#ffdddd", "#7a0d0d", fade * 1.6);
    } else if (type === "battle.highlight" && kind === "lb") {
      const ph = (now / 120) % (Math.PI * 2);
      ctx.save(); ctx.translate(x, y - s * 0.5); ctx.rotate(ph * 0.1);
      ctx.strokeStyle = `rgba(255,220,80,${fade * 0.8})`; ctx.lineWidth = 2;
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(Math.cos(a) * s * 0.6, Math.sin(a) * s * 0.6); ctx.lineTo(Math.cos(a) * s * 1.4, Math.sin(a) * s * 1.4); ctx.stroke(); }
      ctx.restore();
      popText("LIMIT BREAK!", x, y - s * 1.3 - age * s * 0.8, Math.max(12, s * 0.7), "#ffe14d", "#6a3c00", fade * 1.6);
      if (s >= 10) popText(name(e.units[0]), x, y - s * 0.6 - age * s * 0.8, Math.max(10, s * 0.45), "#fff", "#3b2b1a", fade * 1.4);
    } else if (type === "battle.highlight" && kind === "sb" && s >= 12) {
      const sb = (e.text.split("soul break ")[1] ?? "Soul Break").replace(/\.$/, "");
      popText(sb, x + s * 0.6, y - s * 0.3 - age * s * 1.4, Math.max(10, s * 0.42), "#9ff3ff", "#0c3a4a", fade * 1.3);
    } else if (type === "battle.highlight" && kind === "holdback") {
      popText("HOLDS BACK", x, y - s * 0.8 - age * s, Math.max(10, s * 0.45), "#f0e6ff", "#3a2060", fade * 1.3);
    } else if (type === "crystal.taken" || type === "castle.taken" || type === "side.fallen") {
      const side = e.data?.side ?? "cosmos", rgb = RGB[side] ?? "255,255,255";
      for (let k = 0; k < 3; k++) { ctx.strokeStyle = `rgba(${rgb},${fade * (1 - k * 0.25)})`; ctx.lineWidth = 4 - k; ctx.beginPath(); ctx.arc(x, y + s * 0.4, s * (0.8 + age * (4 + k * 2)), 0, 7); ctx.stroke(); }
      const label = type === "side.fallen" ? `${side === "cosmos" ? "COSMOS" : "CHAOS"} FALLS` : `${side === "cosmos" ? "COSMOS" : "CHAOS"} TAKES IT`;
      popText(label, x, y - s * 1.2 - age * s * 0.6, Math.max(13, s * 0.75), "#fff", MAPCOL[side] ?? INK, fade * 1.6);
    } else if (type === "battle.fronts") {
      popText(`${e.data?.fronts ?? 2} FRONTS`, x, y - s * 1.5, Math.max(11, s * 0.55), "#ffe9b0", "#5a2a00", fade * 1.4);
    }
  }
}

// ---------- day/night ----------

/** Where the shown moment sits in its session: 0 at 6 AM Eastern (dawn) to 1 at 2 PM (session end). */
function sessionPhase(T) {
  const S8 = 8 * HOUR;
  if (T > 0 && T % S8 === 0) return 1;
  const sess = Math.min(4, Math.floor(T / S8) + 1);
  return Math.min(1, (T - (sess - 1) * S8) / S8);
}
function phaseName(p) { return p < 0.12 ? "Dawn" : p < 0.45 ? "Morning" : p < 0.62 ? "Midday" : p < 0.9 ? "Afternoon" : "Dusk"; }
/** Live view between sessions (or after the cycle): the war is paused and the map dims. */
function pausedNow() {
  const st = S.status;
  if (!st || S.T < S.tMax) return null;
  const info = st.cycles.find((c) => c.cycle === S.cycle);
  if (info?.final || S.cycle !== st.cycle || st.phase === "lull") return "over";
  return st.phase === "session" ? null : "paused";
}

function drawSky(v) {
  const p = sessionPhase(S.T);
  // Dawn glows rose, midday is clear, the afternoon warms and the last hour turns to dusk.
  let tint = null;
  if (p < 0.15) tint = `rgba(255,150,130,${(0.22 * (1 - p / 0.15)).toFixed(3)})`;
  else if (p > 0.7) tint = `rgba(255,135,50,${(0.2 * ((p - 0.7) / 0.3)).toFixed(3)})`;
  if (tint) { ctx.fillStyle = tint; ctx.fillRect(0, 0, v.w, v.h); }
  if (p > 0.88) { ctx.fillStyle = `rgba(60,40,110,${(0.18 * ((p - 0.88) / 0.12)).toFixed(3)})`; ctx.fillRect(0, 0, v.w, v.h); }
  const paused = pausedNow();
  if (paused) { ctx.fillStyle = paused === "over" ? "rgba(12,14,30,.22)" : "rgba(12,16,40,.48)"; ctx.fillRect(0, 0, v.w, v.h); }
  const banner = $("#pauseBanner");
  if (banner) {
    const st = S.status;
    const html = paused === "paused" ? `War paused · session ${st.session + 1} begins ${fmtWhen(st.nextSessionAt)}` : paused === "over" ? `Cycle ${S.cycle} is over${st.nextSessionAt ? ` · next cycle ${fmtWhen(st.nextSessionAt)}` : ""}` : "";
    if (banner.dataset.html !== html) { banner.dataset.html = html; banner.textContent = html; banner.hidden = !html; }
  }
}

// ---------- scoreboard strip ----------

function scoreBar(st) {
  const crystals = S.world.features.filter((f) => f.kind === "crystal");
  const side = (sd) => {
    const heroes = S.world.heroes.filter((h) => h.side === sd);
    const left = heroes.filter((h) => !st.heroes.get(h.id)?.out).length;
    const cry = crystals.filter((f) => st.holders[f.id] === sd).length;
    let hexes = 0; for (const o of st.owner) if (o === sd) hexes++;
    return { left, total: heroes.length, cry, hexes };
  };
  const c = side("cosmos"), x = side("chaos");
  // Tug of war: territory plus crystals (each crystal weighs like 40 hexes).
  const cw = c.hexes + 40 * c.cry, xw = x.hexes + 40 * x.cry, share = cw + xw ? (100 * cw) / (cw + xw) : 50;
  const p = sessionPhase(S.T);
  const blk = (sd, o) => `<div class="sb-side ${sd}"><span class="sb-name">${sd === "cosmos" ? "Cosmos" : "Chaos"}</span>
    <span class="sb-stat" title="Heroes still in the war"><i>♟</i>${o.left}/${o.total}</span>
    <span class="sb-stat" title="Crystals held"><i>◆</i>${o.cry}/${crystals.length}</span>
    <span class="sb-stat" title="Hexes held"><i>⬢</i>${o.hexes}</span></div>`;
  const html = blk("cosmos", c) +
    `<div class="sb-mid"><div class="sb-clock">${[fmtT(S.T, true), wallTime(S.T), phaseName(p)].filter(Boolean).map(esc).join(" · ")}</div>
      <div class="tug" title="Tug of war: territory and crystals (Cosmos ${Math.round(share)}%)"><div class="tug-c" style="width:${share.toFixed(1)}%"></div><i class="tug-mark" style="left:${share.toFixed(1)}%"></i></div></div>` +
    blk("chaos", x);
  if (html !== M.sbHtml) { M.sbHtml = html; $("#scoreboard").innerHTML = html; }
}

// ---------- character cards ----------

function openCard(id) {
  if (!S.heroIndex[id]) return;
  M.card = id; M.cardCount = -1;
  $("#card").hidden = false;
  refreshCard();
}
function closeCard() { M.card = null; const c = $("#card"); if (c) c.hidden = true; }

function refreshCard() {
  const id = M.card, el = $("#card");
  if (!id || !el) return;
  const count = countUpTo(S.T);
  if (count === M.cardCount && el.dataset.T === String(S.T)) return;
  M.cardCount = count; el.dataset.T = String(S.T);
  const h = S.heroIndex[id], s = S.lastState?.heroes.get(id);
  const evs = S.events.slice(0, count).filter((e) => e.units.includes(id));
  const relics = evs.filter((e) => e.type === "loot.drop" && e.units[0] === id).map((e) => e.data?.relic).filter(Boolean);
  const sbs = evs.filter((e) => e.type === "sb.unlock" && e.units[0] === id).map((e) => `${e.data?.sb}${e.data?.tier ? ` (${e.data.tier})` : ""}`);
  const party = s?.party ? S.lastState.parties.get(s.party) : null;
  const log = evs.filter((e) => e.weight > 0 && !["party.move", "territory.flip", "world.snapshot"].includes(e.type)).slice(-6).reverse();
  const battles = evs.filter((e) => e.type === "battle.end").length;
  const hp = s?.hp ?? 100;
  const status = s?.out ? "Fully defeated" : s?.down ? "Knocked out" : party?.dungeon ? `In ${party.dungeon}` : S.world.placeName[s?.hex] ?? "";
  el.className = `hcard ${h.side}`;
  el.innerHTML = `<button class="x" data-close title="Close">×</button>
    <div class="hc-top">
      <div class="portrait">${hasSprite(id) ? `<canvas width="72" height="80" data-portrait="${id}"></canvas>` : `<span>${esc(initials(h.name))}</span>`}</div>
      <div class="hc-id"><div class="hc-name">${esc(h.name)}</div>
        <div class="hc-meta">${h.side === "cosmos" ? "Cosmos" : "Chaos"} · ${esc(h.game)}</div>
        <div class="hc-meta">${esc(h.role)} · ${esc(h.element)} · ${esc(h.archetype)}${h.variant ? ` · variant of ${esc(h.base)}` : ""}</div>
        <div class="hc-meta">${esc(status)}</div></div>
    </div>
    <div class="hc-stats"><div><b>${s?.level ?? 50}</b><span>Level</span></div><div><b class="hearts">${"♥".repeat(Math.max(0, s?.lives ?? 3))}<s>${"♥".repeat(Math.max(0, 3 - (s?.lives ?? 3)))}</s></b><span>Lives</span></div><div><b>${battles}</b><span>Battles</span></div></div>
    <div class="hc-hp"><div style="width:${hp}%;background:${hp > 60 ? "#4cc46a" : hp > 30 ? "#e7c43a" : "#e24a3b"}"></div><span>HP ${hp}%</span></div>
    ${party ? `<div class="hc-sec">Party</div><div class="hc-chips">${party.members.map((m) => `<a class="chip${m === id ? " on" : ""}" data-card="${m}">${esc(name(m))}${m === party.members[0] ? " ★" : ""}</a>`).join("")}</div>${party.goal ? `<div class="hc-meta">Goal: ${esc(party.goal)}</div>` : ""}` : ""}
    <div class="hc-sec">Relics</div><div class="hc-list">${relics.length ? relics.map((r) => `<span>${esc(r)}</span>`).join("") : `<span class="dim">None found yet</span>`}</div>
    ${sbs.length ? `<div class="hc-sec">Soul breaks unlocked</div><div class="hc-list">${sbs.map((r) => `<span>${esc(r)}</span>`).join("")}</div>` : ""}
    <div class="hc-sec">Recent</div><div class="hc-log">${log.length ? log.map((e) => `<div><small>${esc(wallTime(e.t))}</small> ${esc(e.text)}</div>`).join("") : `<div class="dim">Nothing yet.</div>`}</div>
    <div class="hc-foot"><button data-follow="${id}">${S.follow === id ? "Following" : "Follow"}</button></div>`;
}

function drawPortraits(now) {
  if (!M.card) return;
  const cv = document.querySelector("#card canvas[data-portrait]");
  if (!cv) return;
  const c = cv.getContext("2d");
  c.clearRect(0, 0, cv.width, cv.height);
  const s = S.lastState?.heroes.get(M.card);
  drawSprite(c, M.card, s?.out || s?.down ? "ko" : "idle", cv.width / 2, cv.height - 6, 3, now, S.heroIndex[M.card]?.side === "cosmos");
}

document.addEventListener("click", (ev) => {
  const card = ev.target.closest?.("#card");
  if (!card) return;
  const t = ev.target;
  if (t.dataset.close !== undefined) closeCard();
  else if (t.dataset.card) openCard(t.dataset.card);
  else if (t.dataset.follow) followHero(t.dataset.follow);
});

// ---------- frame ----------

function render() {
  if (!S.world) return;
  makePatterns();
  const now = performance.now();
  const st = stateAt(S.T);
  S.lastState = st;
  const v = view();
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  drawBase(v);
  ctx.drawImage(M.base, 0, 0, v.w, v.h);
  drawTerritory(v, st, now);
  const labels = labelSet();
  // Region names, war-map style: spaced capitals, larger for bigger regions, fewer as you zoom out.
  const W = S.world;
  if (!M.regionSize) { M.regionSize = new Array(W.regions.length).fill(0); for (const r of W.region) M.regionSize[r]++; }
  W.regions.forEach((r, k) => {
    const [hx, hy] = hexCenter(r.center), size = Math.max(9, Math.min(26, (7 + Math.sqrt(M.regionSize[k]) * 0.7) * v.z));
    labels.add(r.name.toUpperCase(), v.sx(hx), v.sy(hy) - v.s * 0.9, { pri: 60 + Math.min(9, M.regionSize[k] / 20), font: `700 ${size.toFixed(1)}px ${FONT_MAP}`, size, spacing: `${(size * 0.12).toFixed(1)}px`, fill: "rgba(59,43,26,.78)", halo: "rgba(236,223,189,.75)", haloW: 3 });
  });
  drawFeatures(v, st, now, labels);
  drawSquads(v, st);
  drawParties(v, st, now, labels);
  drawSky(v);
  labels.draw(v);
  drawFlashes(v, st, now);
  $("#clock").textContent = fmtT(S.T, true);
  scoreBar(st);
  // The side panel only changes when another event comes into view.
  const shown = countUpTo(S.T);
  if (shown !== S.panelCount && !(S.replaying > 0)) { S.panelCount = shown; renderPanel(); }
  refreshCard();
  drawPortraits(now);
}

// Animation loop: about 15 frames a second for the pulses, flashes, sprites and gliding; nothing while the tab is hidden.
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (!S.world || document.hidden || now - M.lastFrame < 66) return;
  M.lastFrame = now;
  render();
}
requestAnimationFrame(frameLoop);
if (document.fonts) document.fonts.ready.then(() => { M.baseKey = ""; render(); });
