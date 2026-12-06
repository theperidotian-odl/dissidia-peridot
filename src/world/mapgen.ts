// Cycle generator: draft and sides, variants, then a patchwork hex world of 16 source-game regions plus two home bases,
// with towns, castles, landmarks, dungeons, 4 contested crystal shrines and roads. Everything comes from the cycle seed.

import { BALANCE, CYCLE, MAP } from "../config.js";
import { pick, shuffle, stream, weighted, type Rng } from "../rng.js";
import type { GameData, Side, Variant } from "../data/types.js";
import { distance, findPath, idx, neighbours, type Grid } from "./hex.js";

export type Terrain = "plains" | "forest" | "mountain" | "desert" | "snow" | "swamp" | "water" | "urban" | "cave" | "volcanic" | "void" | "base";
export const TERRAIN_COST: Record<Terrain, number> = {
  plains: 1, forest: 1.4, mountain: 2.2, desert: 1.5, snow: 1.6, swamp: 1.8, water: 3, urban: 1, cave: 1.6, volcanic: 2, void: 1.8, base: 1,
};

export type FeatureKind = "town" | "castle" | "landmark" | "dungeon" | "crystal" | "throne" | "gate";

export interface Feature {
  id: string;
  kind: FeatureKind;
  hex: number;
  name: string;
  region: number;
  dungeonId?: string;
  side?: Side; // home side for thrones and gates; starting owner for castles
}

export interface RegionInfo {
  key: string;
  name: string;
  realm: string;
  game: string;
  theme: string;
  center: number;
  base?: Side;
}

export interface DraftEntry { id: string; side: Side; variant?: string }

export interface World {
  cycle: number;
  seed: string;
  grid: Grid;
  terrain: Terrain[];
  region: number[];
  road: boolean[];
  placeName: string[];
  regions: RegionInfo[];
  features: Feature[];
  bases: Record<Side, { throne: number; gate: number; region: number }>;
  draft: DraftEntry[];
}

// ---------- draft ----------

export function draftHeroes(data: GameData, seed: string, locked?: DraftEntry[]): DraftEntry[] {
  // A locked draft (data/drafts/cycle-N.json) is used as is: it was picked and announced ahead of the cycle.
  if (locked?.length) return locked.map((e) => ({ ...e }));
  const rng = stream(seed, "draft");
  const pool = data.characters.filter((c) => c.draftable);
  // DECIDED (Peridot 2026-12-06): exactly CYCLE.perSide heroes a side (10 v 10). This overrides the sheet's draft size.
  const per = CYCLE.perSide;
  const sideRng = stream(seed, "sides");
  const entries: DraftEntry[] = [];
  const count = (s: Side) => entries.filter((e) => e.side === s).length;
  const order = shuffle(rng, pool);
  const left: typeof pool = [];
  // Each hero rolls their side by canon odds (Pool AE); a hero whose side is already full sits this cycle out.
  for (const c of order) {
    if (count("cosmos") >= per && count("chaos") >= per) break;
    const side: Side = sideRng() < c.cosmos ? "cosmos" : "chaos";
    if (count(side) < per) entries.push({ id: c.id, side });
    else left.push(c);
  }
  // Only if the pool runs dry: fill a short side with whoever is left, most committed to that side first.
  for (const s of ["cosmos", "chaos"] as const) {
    const cands = left.filter((c) => !entries.some((e) => e.id === c.id)).sort((a, b) => (s === "cosmos" ? b.cosmos - a.cosmos : a.cosmos - b.cosmos));
    while (count(s) < per && cands.length) entries.push({ id: cands.shift()!.id, side: s });
  }
  // Variants: 5% each, at least one per side (DECIDED)
  const vRng = stream(seed, "variants");
  const remixes = (id: string): Variant[] => data.variants.filter((v) => v.id === id && !v.base);
  for (const e of entries) {
    const vs = remixes(e.id);
    if (vs.length && vRng() < (data.rules.variantChance || CYCLE.variantChance)) e.variant = pick(vRng, vs).name;
  }
  for (const s of ["cosmos", "chaos"] as const) {
    const side = entries.filter((e) => e.side === s);
    if (side.filter((e) => e.variant).length < (data.rules.minVariantsPerSide || CYCLE.minVariantsPerSide)) {
      const cands = side.filter((e) => remixes(e.id).length);
      if (cands.length) { const e = pick(vRng, cands); e.variant = pick(vRng, remixes(e.id)).name; }
    }
  }
  return entries;
}

// ---------- map ----------

const TERRAIN_WORDS: [RegExp, Terrain][] = [
  [/void|rift|interdimensional|dark lands|nothing/i, "void"], [/volcan|lava|magma|fire/i, "volcanic"], [/snow|ice|tundra|frozen|glacier/i, "snow"],
  [/desert|sand|dune|waste/i, "desert"], [/swamp|marsh|bog|rotting/i, "swamp"], [/mountain|peak|hill|cliff|crag/i, "mountain"],
  [/forest|wood|jungle|grove|tree/i, "forest"], [/cave|mine|underground|tunnel|cavern/i, "cave"], [/city|urban|metropolis|castle city|capital|streets|town/i, "urban"],
  [/sea|ocean|coast|lake|river|shore|island|water|bay|port/i, "water"], [/plain|grass|field|meadow|steppe|farm/i, "plains"],
];

function terrainsOf(text: string): Terrain[] {
  const out: Terrain[] = [];
  for (const part of text.split(/[,/;]| and /)) {
    const t = TERRAIN_WORDS.find(([re]) => re.test(part))?.[1];
    if (t && !out.includes(t)) out.push(t);
  }
  return out.length ? out : ["plains"];
}

function chooseRegions(data: GameData, draft: DraftEntry[], rng: Rng) {
  const chunks = data.regions.filter((r) => !/^void$/i.test(r.type) || rng() < 0.3);
  const realmWeight = new Map<string, number>();
  const realmOf = (id: string) => data.characters.find((c) => c.id === id)!.realm;
  for (const d of draft) realmWeight.set(realmOf(d.id), (realmWeight.get(realmOf(d.id)) ?? 0) + 1);
  const chosen: typeof chunks = [];
  const perGame = new Map<string, number>();
  const take = (c: (typeof chunks)[number]) => { chosen.push(c); perGame.set(c.realm, (perGame.get(c.realm) ?? 0) + 1); };
  const free = (c: (typeof chunks)[number]) => !chosen.includes(c) && (perGame.get(c.realm) ?? 0) < MAP.maxRegionsPerGame;
  // Half the drafted heroes are guaranteed a home region.
  const covered = new Set<string>();
  for (const d of shuffle(rng, draft)) {
    if (chosen.length >= MAP.regions || covered.size >= draft.length / 2) break;
    const realm = realmOf(d.id);
    if (perGame.has(realm)) { covered.add(d.id); continue; }
    const opts = chunks.filter((c) => c.realm === realm && free(c));
    if (opts.length) { take(pick(rng, opts)); covered.add(d.id); }
  }
  while (chosen.length < MAP.regions) {
    const opts = chunks.filter(free);
    if (!opts.length) break;
    take(weighted(rng, opts, (c) => 1 + 3 * (realmWeight.get(c.realm) ?? 0)));
  }
  return chosen;
}

export function generateWorld(data: GameData, cycle: number, seed: string, lockedDraft?: DraftEntry[]): World {
  const rng = stream(seed, "map");
  const g: Grid = { w: MAP.width, h: MAP.height };
  const n = g.w * g.h;
  const draft = draftHeroes(data, seed, lockedDraft);
  const chunks = chooseRegions(data, draft, rng);

  // Base centres sit at opposite ends; region seeds on a jittered 4 x 4 lattice between them.
  const midRow = Math.floor(g.h / 2);
  const baseCenter: Record<Side, number> = { cosmos: idx(g, 2, midRow), chaos: idx(g, g.w - 3, midRow) };
  const seeds: number[] = [];
  const cols = 4, rows = Math.ceil(chunks.length / cols);
  const order = shuffle(rng, chunks.map((_, i) => i));
  for (let k = 0; k < chunks.length; k++) {
    const cx = k % cols, cy = Math.floor(k / cols);
    const x0 = 6 + (cx * (g.w - 12)) / cols, y0 = 1 + (cy * (g.h - 2)) / rows;
    const col = Math.floor(x0 + rng() * ((g.w - 12) / cols - 1));
    const row = Math.floor(y0 + rng() * ((g.h - 2) / rows - 1));
    seeds[order[k]!] = idx(g, Math.min(g.w - 1, col), Math.min(g.h - 1, row));
  }
  const regions: RegionInfo[] = chunks.map((c, i) => ({ key: c.key, name: c.name, realm: c.realm, game: c.game, theme: c.theme, center: seeds[i]! }));
  const cosmosIdx = regions.push({ key: "hall-of-harmony", name: "Hall of Harmony", realm: "Dissidia", game: "Dissidia", theme: "Cosmos's home base", center: baseCenter.cosmos, base: "cosmos" }) - 1;
  const chaosIdx = regions.push({ key: "discord-keep", name: "Discord Keep", realm: "Dissidia", game: "Dissidia", theme: "Chaos's home base", center: baseCenter.chaos, base: "chaos" }) - 1;

  // Assign hexes: bases take radius 1 around their centre; every other hex goes to the nearest seed, with a jitter
  // so borders look like a patchwork rather than straight lines.
  const region = new Array<number>(n).fill(-1);
  const jitter = Array.from({ length: n }, () => rng() * 1.6);
  for (let i = 0; i < n; i++) {
    if (distance(g, i, baseCenter.cosmos) <= 1) { region[i] = cosmosIdx; continue; }
    if (distance(g, i, baseCenter.chaos) <= 1) { region[i] = chaosIdx; continue; }
    let best = 0, bd = Infinity;
    seeds.forEach((s, k) => { const d = distance(g, i, s) + jitter[i]!; if (d < bd) { bd = d; best = k; } });
    // Hexes just behind a base belong to the base's neighbouring region already; nothing else to do.
    region[i] = best;
  }

  // Terrain: each region's primary terrain on most hexes, its other terrains in patches.
  const terrain = new Array<Terrain>(n).fill("plains");
  const regionTerrains = chunks.map((c) => terrainsOf(`${c.terrain}, ${c.type}`));
  for (let i = 0; i < n; i++) {
    const r = region[i]!;
    if (r === cosmosIdx || r === chaosIdx) { terrain[i] = "base"; continue; }
    const ts = regionTerrains[r]!;
    const roll = rng();
    terrain[i] = ts.length === 1 || roll < 0.6 ? ts[0]! : ts[1 + Math.floor(rng() * (ts.length - 1))]!;
  }

  // Features
  const features: Feature[] = [];
  const used = new Set<number>();
  const hexesOf = (r: number) => { const out: number[] = []; for (let i = 0; i < n; i++) if (region[i] === r) out.push(i); return out; };
  const interior = (r: number) => hexesOf(r).filter((i) => neighbours(g, i).every((nb) => region[nb] === r));
  const spot = (r: number) => {
    const opts = interior(r).filter((i) => !used.has(i) && neighbours(g, i).every((nb) => !used.has(nb)));
    const all = opts.length ? opts : hexesOf(r).filter((i) => !used.has(i));
    if (!all.length) return undefined;
    const h = pick(rng, all);
    used.add(h);
    return h;
  };
  const bases = {} as World["bases"];
  for (const [side, r] of [["cosmos", cosmosIdx], ["chaos", chaosIdx]] as const) {
    const throne = baseCenter[side];
    const gate = idx(g, side === "cosmos" ? 3 : g.w - 4, midRow);
    used.add(throne); used.add(gate);
    features.push({ id: `throne-${side}`, kind: "throne", hex: throne, name: side === "cosmos" ? "Throne of Harmony" : "Throne of Discord", region: r, side });
    features.push({ id: `gate-${side}`, kind: "gate", hex: gate, name: side === "cosmos" ? "Gate of Harmony" : "Gate of Discord", region: r, side });
    bases[side] = { throne, gate, region: r };
  }
  chunks.forEach((c, r) => {
    const places = data.settlements.filter((s) => s.realm === c.realm && s.region === c.name);
    const named = places.length ? places : c.places.map((p) => ({ place: p, type: /castle|palace|keep|fortress/i.test(p) ? "castle" : "landmark" as const }));
    // Up to 2 towns or castles and 1 landmark per region.
    const settled = named.filter((p) => p.type !== "landmark").slice(0, 2);
    const marks = named.filter((p) => p.type === "landmark").slice(0, 1);
    for (const p of [...settled, ...marks]) {
      const h = spot(r);
      if (h !== undefined) features.push({ id: `f${features.length}`, kind: p.type as FeatureKind, hex: h, name: p.place, region: r });
    }
    for (const d of c.dungeons.slice(0, 2)) {
      const dun = data.dungeons.find((x) => x.id === d);
      const h = spot(r);
      if (dun && h !== undefined) features.push({ id: d, kind: "dungeon", hex: h, name: dun.name, region: r, dungeonId: d });
    }
  });
  // Contested crystals in 4 middle regions
  const middle = shuffle(rng, chunks.map((_, r) => r)).sort((a, b) => Math.abs(colOf(g, seeds[a]!) - g.w / 2) - Math.abs(colOf(g, seeds[b]!) - g.w / 2));
  const crystalNames = ["Crystal of Light", "Crystal of Earth", "Crystal of Water", "Crystal of Wind", "Crystal of Fire"];
  for (let k = 0; k < MAP.crystals && k < middle.length; k++) {
    const r = middle[k]!;
    const h = spot(r);
    if (h !== undefined) features.push({ id: `crystal-${k + 1}`, kind: "crystal", hex: h, name: `${crystalNames[k]} (${regions[r]!.name})`, region: r });
  }
  // Starting castles: the castle nearest each base belongs to that side.
  for (const side of ["cosmos", "chaos"] as const) {
    const castles = features.filter((f) => f.kind === "castle" && !f.side);
    if (!castles.length) break;
    const near = castles.reduce((a, b) => (distance(g, a.hex, bases[side].throne) < distance(g, b.hex, bases[side].throne) ? a : b));
    near.side = side;
  }

  // Roads: a spanning tree over gates, towns, castles, crystals and dungeons, each link an A* path.
  const road = new Array<boolean>(n).fill(false);
  const nodes = features.filter((f) => f.kind !== "throne");
  const linked = [nodes.find((f) => f.id === "gate-cosmos")!];
  const rest = nodes.filter((f) => f !== linked[0]);
  const cost = (i: number) => TERRAIN_COST[terrain[i]!] * (road[i] ? 0.5 : 1);
  while (rest.length) {
    let bi = 0, bj = 0, bd = Infinity;
    rest.forEach((f, i) => linked.forEach((l, j) => { const d = distance(g, f.hex, l.hex); if (d < bd) { bd = d; bi = i; bj = j; } }));
    const f = rest.splice(bi, 1)[0]!;
    for (const h of [f.hex, ...findPath(g, linked[bj]!.hex, f.hex, cost)]) road[h] = true;
    road[linked[bj]!.hex] = true;
    linked.push(f);
  }
  for (const s of ["cosmos", "chaos"] as const) for (const h of [bases[s].throne, ...findPath(g, bases[s].gate, bases[s].throne, cost)]) road[h] = true;

  // Place names: the nearest named feature within 2 hexes ("near Cornelia"), else the region's name.
  const placeName = new Array<string>(n).fill("");
  for (let i = 0; i < n; i++) {
    const f = features.find((x) => x.hex === i);
    if (f) { placeName[i] = f.name; continue; }
    let best: Feature | undefined, bd = 3;
    for (const x of features) if (x.region === region[i]) { const d = distance(g, i, x.hex); if (d < bd) { bd = d; best = x; } }
    placeName[i] = best ? `near ${best.name}` : regions[region[i]!]!.name;
  }

  return { cycle, seed, grid: g, terrain, region, road, placeName, regions, features, bases, draft };
}

function colOf(g: Grid, i: number): number { return i % g.w; }
