// Parsers: one per tab, each turning a grid of cells (as the sheet shows them) into typed game data, then cross-checks.
// The grids come from the CSV snapshots in data/sheets/ or straight from the Sheets API; both look the same.

import { rowsOf, type Row } from "./csv.js";
import { realmOf } from "./realms.js";
import { enemyAction, heroAction, ATTACK } from "./actions.js";
import {
  GOAL_WEIGHT_KEYS, STAT_KEYS,
  type Action, type AiConfig, type Character, type Dungeon, type Enemy, type EnemyMove, type GameData, type Grunt, type Kit,
  type Dialogue, type DialogueLine, type LootItem, type Pairing, type RegionChunk, type Relic, type Rivalry, type Rules, type Settlement, type SoulBreak, type Stats, type Variant,
} from "./types.js";

export type Grids = Record<string, string[][]>; // key: "<sheet>/<tab-slug>"

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export class ImportReport {
  warnings: string[] = [];
  unmatched = new Map<string, Set<string>>();
  warn(msg: string): void { this.warnings.push(msg); }
  miss(where: string, name: string): void {
    if (!this.unmatched.has(where)) this.unmatched.set(where, new Set());
    this.unmatched.get(where)!.add(name);
  }
}

function grid(g: Grids, key: string): string[][] {
  const v = g[key];
  if (!v) throw new Error(`Missing tab snapshot ${key}`);
  return v;
}

function statsFrom(r: Row, start: number, order: readonly (keyof Stats)[] = STAT_KEYS, fallback?: number): Stats {
  const s = {} as Stats;
  order.forEach((k, i) => { s[k] = r.num(start + i, fallback); });
  return s;
}

function checkId(r: Row, col: number): string {
  const id = r.req(col);
  if (/UNMAPPED/i.test(id)) throw new Error(`${r.where(col)} is UNMAPPED: fix the ID in the sheet before importing`);
  return id;
}

/** Name to ID lookups built from the Names & IDs tab (every alias column). */
export class Names {
  private byName = new Map<string, string>();
  byRow = new Map<number, string>();
  constructor(rows: Row[]) {
    for (const r of rows) {
      const id = checkId(r, 0);
      this.byRow.set(r.num(2), id);
      for (const c of [1, 8, 9, 12, 13, 14]) {
        const n = r.str(c);
        if (n) for (const part of n.split(/\s*\/\s*/)) this.byName.set(norm(part), id);
      }
      this.byName.set(norm(id), id);
    }
  }
  id(name: string): string | undefined { return this.byName.get(norm(name)); }
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function parseAll(g: Grids, report = new ImportReport()): GameData {
  const names = new Names(rowsOf("Names & IDs", grid(g, "roster/names-ids")));

  // Pool
  const characters: Character[] = rowsOf("Pool", grid(g, "roster/pool")).map((r) => {
    const id = checkId(r, 32);
    const status = r.str(31);
    const kind: Character["kind"] = /^grunt/i.test(status) ? "grunt" : /^kit only/i.test(status) ? "kit" : "hero";
    return {
      id, name: r.req(0), poolRow: r.n, kind, draftable: /^hero: draftable/i.test(status), origin: r.str(1), realm: realmOf(r.str(1)),
      cosmos: r.prob(3), chaosTier: r.str(30), role: r.str(6) || "Physical", element: r.str(7) || "None", weapon: r.str(8),
      sprite: r.str(10), stats: statsFrom(r, 12), converted: r.n >= 242,
    };
  });
  const charIds = new Set(characters.map((c) => c.id));
  const byRow = new Map(characters.map((c) => [c.poolRow, c.id]));

  // Variants
  const variants: Variant[] = [];
  for (const r of rowsOf("Variants", grid(g, "roster/variants"))) {
    const id = names.id(r.str(0));
    if (!id) { report.miss("Variants", r.str(0)); continue; }
    const pct = {} as Stats;
    STAT_KEYS.forEach((k, i) => { pct[k] = r.num(6 + i, 100) / 100; });
    variants.push({ id, name: r.req(1), base: /^base/i.test(r.str(24)), emphasis: r.str(2), role: r.str(3), element: r.str(4), weapon: r.str(5), pct });
  }

  // AI Assignments
  const ai: Record<string, AiConfig> = {};
  for (const r of rowsOf("AI Assignments", grid(g, "roster/ai-assignments"))) {
    const id = byRow.get(r.num(1));
    if (!id) { report.miss("AI Assignments", r.str(0)); continue; }
    const goals = Object.fromEntries(GOAL_WEIGHT_KEYS.map((k, i) => [k, r.num(22 + i, 0)])) as AiConfig["goals"];
    ai[id] = {
      id, primary: r.str(3), secondary: r.str(4), tags: r.list(6), targetRule: r.str(7), sbPolicy: r.str(8), partyRole: r.str(9),
      banterTone: r.str(10), damageX: r.num(11, 1), healX: r.num(12, 1), setupX: r.num(13, 1), rivalX: r.num(14, 1), holdBackX: r.num(15, 1),
      spendX: r.num(16, 1), fleeRatio: r.num(17, 1.5), fightsOnHp: r.num(18, 20) / 100, coverPct: r.num(19, 0) / 100, noisePct: r.num(20, 5) / 100,
      partySize: r.num(21, 4), goals, restHp: r.num(28, 40) / 100, sideSwitchX: r.num(29, 1),
    };
  }

  // Abilities
  const abilities: Record<string, Action> = {};
  for (const r of rowsOf("Abilities", grid(g, "herokits/abilities"))) {
    const name = r.req(0);
    abilities[name] = heroAction({
      name, kind: /hero/i.test(r.str(1)) ? "hero-ability" : "ability", type: r.str(5), target: r.str(6), formula: r.str(7),
      multiplier: r.num(8, 0), element: r.str(9), cast: r.num(10, 1.65), effects: r.str(11), gauge: r.num(14, 50),
      usesR1: r.num(15, 2), usesMax: r.num(16, 10),
    });
  }

  // Kits
  const kits: Record<string, Kit> = {};
  const stripHa = (s: string) => s.replace(/\s*\((HA|LBO|LBG|LBC|LBSD|LBG\+|LBGS)\)\s*$/i, "").trim();
  for (const r of rowsOf("Kits", grid(g, "herokits/kits"))) {
    const id = checkId(r, 28);
    if (!charIds.has(id)) { report.miss("Kits", id); continue; }
    const abil = [r.str(17), r.str(18)].filter(Boolean).map(stripHa);
    for (const a of abil) if (!abilities[a]) report.miss("Kits ability", a);
    kits[id] = {
      id, schools: r.str(16), abilities: abil.filter((a) => abilities[a]), bench: r.list(19, /;/).map(stripHa),
      defaultSb: r.str(20), superSb: r.str(21), limitBreaks: r.list(23, /;/), legendMateria: [r.str(24), r.str(25)].filter(Boolean),
    };
  }

  // Soul Breaks (engine v1 loads only rows flagged In v1 engine)
  const soulBreaks: SoulBreak[] = [];
  for (const r of rowsOf("Soul Breaks", grid(g, "herokits/soul-breaks"))) {
    if (!r.yes(9)) continue;
    const id = byRow.get(r.num(0));
    if (!id) { report.miss("Soul Breaks", r.str(1)); continue; }
    if (!r.str(3)) { report.warn(`${r.where(3)}: soul break with no name, skipped`); continue; }
    const kind = /limit/i.test(r.str(2)) ? "lb" : "sb";
    const a = heroAction({
      name: r.str(3), kind, tier: r.str(4), type: r.str(11), target: r.str(12), formula: r.str(13), multiplier: r.num(14, 0),
      element: r.str(15), cast: r.num(16, 2.5), effects: r.str(17), gauge: r.num(20, 250),
    });
    soulBreaks.push({ ...a, id, unlockRank: r.num(7, 0), startOfCycle: r.yes(8), relic: r.str(10) });
  }

  // Relic drops
  const relics: Relic[] = [];
  for (const r of rowsOf("Relic Drops", grid(g, "herokits/relic-drops"))) {
    if (!r.yes(18)) continue;
    const heroes = r.list(13, /[;,]/).map((n) => { const id = names.id(n); if (!id) report.miss("Relic Drops", n); return id; }).filter((x): x is string => !!x);
    if (!heroes.length) continue;
    const unlocks = r.str(14).replace(/^[^:]+:\s*/, "").replace(/\s*\([^)]*\)\s*$/, "");
    relics.push({ name: r.req(0), heroes, unlocks, rank: r.num(15, 1), earliestSession: r.num(16, 1), weight: r.num(17, 10), realm: realmOf(r.str(3) || r.str(0).replace(/^.*\(([^)]+)\)$/, "$1")) });
  }

  // Enemies + moves
  const moveRows = new Map<string, EnemyMove[]>();
  for (const r of rowsOf("Moves", grid(g, "enemies/moves"))) {
    const key = `${realmOf(r.str(0))}|${r.str(1)}|${r.str(2)}`;
    const weights = r.str(6).split("/").map((w) => Number(w) || 0);
    const list = moveRows.get(key) ?? [];
    list.push({ name: r.str(4), action: enemyAction(r.str(4), r.str(5)), weights });
    moveRows.set(key, list);
  }
  const archetypes = new Map<string, EnemyMove[]>();
  for (const r of rowsOf("Move archetypes", grid(g, "enemies/move-archetypes"))) {
    archetypes.set(r.str(0), [
      { name: r.str(1), action: enemyAction(r.str(1), r.str(2)), weights: [r.num(3, 50)] },
      { name: r.str(4), action: enemyAction(r.str(4), r.str(5)), weights: [r.num(6, 30)] },
      { name: "", action: enemyAction("", r.str(7)), weights: [r.num(8, 20)] },
    ]);
  }
  const enemies: Enemy[] = [];
  const listOf = (s: string) => s.split(/,\s*/).map((x) => x.trim()).filter((x) => x && x !== "None");
  rowsOf("Enemies", grid(g, "enemies/enemies")).forEach((r) => {
    const realm = realmOf(r.str(0));
    const name = r.str(2);
    if (!name) { report.warn(`${r.where(2)}: enemy with no name, skipped`); return; }
    const level = r.num(4, 1);
    const key = `${realm}|${name}|${r.str(4)}`;
    let moves = moveRows.get(key);
    if (!moves?.length) {
      const arch = archetypes.get(r.str(28));
      if (arch) moves = arch.map((m) => (m.name ? m : { ...m, name: r.str(29) || "Signature", action: { ...m.action, name: r.str(29) || "Signature" } }));
      else { moves = [{ name: "Attack", action: { ...ATTACK, kind: "move" }, weights: [100] }]; report.warn(`Enemies row ${r.n} (${name}) has no moves: Attack only`); }
    }
    const tier = Number(/^(\d)/.exec(r.str(1))?.[1] ?? 1);
    const stats: Stats = { hp: r.num(5, 100), atk: r.num(6, 10), def: r.num(7, 10), mag: r.num(8, 10), res: r.num(9, 10), mnd: r.num(10, 10), spd: r.num(11, 100), acc: r.num(12, 100), eva: r.num(13, 70) };
    enemies.push({
      key: `${slug(realm)}-${slug(name)}-${level}-${r.n}`, realm, tier, name, boss: r.yes(3), level, stats, forms: r.num(14, 1),
      weak: listOf(r.str(16)), resist: listOf(r.str(17)), nullify: listOf(r.str(18)), absorb: listOf(r.str(19)), immune: listOf(r.str(20)),
      exp: r.num(22, level * 30), where: r.str(24), provenance: r.str(27), moves,
    });
  });

  // Grunts (rows 2 to 21 of the Grunts tab are the 20 jobs; the rules text below them is not data)
  const grunts: Grunt[] = [];
  for (const r of rowsOf("Grunts", grid(g, "roster/grunts"))) {
    const poolRow = r.num(1, NaN);
    if (!Number.isFinite(poolRow)) continue;
    const id = byRow.get(poolRow);
    if (!id) { report.miss("Grunts", r.str(0)); continue; }
    grunts.push({
      id, job: r.req(0), role: r.str(2), element: r.str(3), weapon: r.str(4), spawn: { cosmos: r.num(5, 5), chaos: r.num(6, 5) },
      pct: { hp: r.num(7, 100) / 100, atk: r.num(8, 100) / 100, def: r.num(9, 100) / 100, mag: r.num(10, 100) / 100, res: r.num(11, 100) / 100, mnd: r.num(12, 100) / 100, spd: r.num(13, 100) / 100 },
      habit: r.str(15),
    });
  }

  // Dungeons
  const dungeons: Dungeon[] = rowsOf("Dungeons", grid(g, "roster/dungeons")).map((r) => ({
    id: r.req(0), realm: realmOf(r.str(1)), game: r.str(1), name: r.req(2), biome: r.str(3), tier: r.num(4, 1), difficulty: r.num(5, 10),
    rooms: r.num(6, 5), enemies: r.str(7), boss: r.str(8), weakness: r.str(9), links: r.list(13, /,/),
  }));
  const dungeonIds = new Set(dungeons.map((d) => d.id));

  // Regions
  const regions: RegionChunk[] = [];
  for (const tab of ["regions-i-vii", "regions-viii"]) {
    for (const r of rowsOf(tab, grid(g, `roster/${tab}`))) {
      const ds = (r.str(5).match(/D\d{3}/g) ?? []);
      for (const d of ds) if (!dungeonIds.has(d)) report.warn(`${r.where(5)} names unknown dungeon ${d}`);
      regions.push({
        key: slug(`${realmOf(r.str(0))}-${r.str(1)}`), realm: realmOf(r.str(0)), game: r.str(0), name: r.req(1), type: r.str(2),
        terrain: r.str(3), theme: r.str(4), dungeons: ds.filter((d) => dungeonIds.has(d)), places: r.list(6, /,/), notes: r.str(7),
      });
    }
  }

  // Settlements
  const settlements: Settlement[] = rowsOf("Settlements", grid(g, "roster/settlements")).filter((r) => r.str(2)).map((r) => ({
    realm: realmOf(r.str(0)), region: r.str(1), place: r.str(2),
    type: /^town/i.test(r.str(3)) ? "town" : /^castle/i.test(r.str(3)) ? "castle" : "landmark", services: r.str(4),
  }));

  // Relationships
  const pairings: Pairing[] = [];
  for (const r of rowsOf("Pairings", grid(g, "relationships/pairings"))) {
    const from = checkId(r, 10), to = checkId(r, 11);
    if (!charIds.has(from) || !charIds.has(to)) { report.miss("Pairings", `${from} / ${to}`); continue; }
    pairings.push({ from, to, bond: r.str(4), why: r.str(5), confidence: r.str(7), scope: r.str(9) });
  }
  const rivalries: Rivalry[] = [];
  for (const r of rowsOf("Rivalries", grid(g, "relationships/rivalries"))) {
    const hunter = checkId(r, 14), target = checkId(r, 15);
    if (!charIds.has(hunter) || !charIds.has(target)) { report.miss("Rivalries", `${hunter} / ${target}`); continue; }
    rivalries.push({
      hunter, target, type: r.str(4), intensity: r.num(5, 1), mutual: r.yes(6), weight: r.num(7, 1.3), holdBack: r.prob(8, 0),
      frontPull: r.prob(9, 0.3), sameSide: r.str(10),
    });
  }

  // Dialogue (optional tab; fills over time). Pair = "a+b" with IDs sorted; the last row for a Pair+Event+Variant wins.
  const dialogue: Dialogue = {};
  const EVENTS = new Set(["meet", "clash", "down_a", "down_b", "dungeon", "crystal", "throne"]);
  const dlgVariants = new Map<string, Map<number, DialogueLine[]>>();
  for (const r of rowsOf("Dialogue", g["relationships/dialogue"] ?? [])) {
    const pair = r.str(0), event = r.str(1).toLowerCase();
    const ids = pair.split("+").map((x) => x.trim());
    if (ids.length !== 2 || !ids[0] || !ids[1]) { report.warn(`${r.where(0)}: pair "${pair}" is not "a+b"`); continue; }
    const [a, b] = ids.sort() as [string, string];
    if (!charIds.has(a) || !charIds.has(b)) { report.miss("Dialogue", pair); continue; }
    if (!EVENTS.has(event)) { report.warn(`${r.where(1)}: unknown event "${r.str(1)}"`); continue; }
    const lines: DialogueLine[] = [];
    let bad = false;
    for (let k = 0; k < 4; k++) {
      const speaker = r.str(3 + 2 * k), text = r.str(4 + 2 * k);
      if (!speaker && !text) continue;
      if (speaker !== a && speaker !== b) { report.warn(`${r.where(3 + 2 * k)}: speaker "${speaker}" is not ${a} or ${b}, row skipped`); bad = true; break; }
      if (!text) { report.warn(`${r.where(4 + 2 * k)}: empty line, row skipped`); bad = true; break; }
      lines.push({ speaker, text });
    }
    if (bad || lines.length < 2) { if (!bad) report.warn(`Dialogue row ${r.n}: fewer than 2 lines, skipped`); continue; }
    const key = `${a}+${b}|${event}`;
    if (!dlgVariants.has(key)) dlgVariants.set(key, new Map());
    dlgVariants.get(key)!.set(r.num(2, 1), lines);
  }
  for (const [key, vs] of dlgVariants) dialogue[key] = [...vs.entries()].sort((x, y) => x[0] - y[0]).map(([, l]) => l);

  // Loot
  const loot: LootItem[] = [];
  for (const tab of ["loot-i-vii", "loot-viii"]) {
    for (const r of rowsOf(tab, grid(g, `roster/${tab}`))) {
      loot.push({ realm: realmOf(r.str(0)), item: r.req(1), slot: r.str(2), ffrk: r.str(5), stats: r.str(6) });
    }
  }

  // Rules & Settings: label in column A, value in column B
  const rulesGrid = rowsOf("Rules & Settings", grid(g, "roster/rules-settings"));
  const ruleNum = (label: RegExp, fallback: number) => {
    const r = rulesGrid.find((x) => label.test(x.str(0)));
    return r ? r.num(1, fallback) : fallback;
  };
  const rules: Rules = {
    draftSize: ruleNum(/^draft size/i, 40),
    variantChance: ruleNum(/^chance per character/i, 0.05),
    minVariantsPerSide: ruleNum(/^minimum variants/i, 1),
    effectiveness: { win: ruleNum(/cycle win/i, 10), fullDefeat: ruleNum(/full defeat/i, 3), dungeon: ruleNum(/dungeon cleared/i, 2), defeated: ruleNum(/times defeated/i, -2) },
  };

  const data: GameData = { characters, variants, ai, kits, soulBreaks, abilities, relics, enemies, grunts, dungeons, regions, settlements, pairings, rivalries, loot, dialogue, rules };
  crossCheck(data, report);
  return data;
}

export function crossCheck(d: GameData, report: ImportReport): void {
  const ids = new Set<string>();
  for (const c of d.characters) {
    if (ids.has(c.id)) throw new Error(`Duplicate character id ${c.id}`);
    ids.add(c.id);
    if (/\bXI\b/.test(c.origin) && !/XII|XIV/.test(c.origin)) throw new Error(`FFXI character ${c.name} is in the Pool (FFXI was cut)`);
    if (c.kind === "hero" && (!c.role || !c.element)) throw new Error(`${c.name} has no role or element`);
    if (c.kind === "hero" && STAT_KEYS.some((k) => !(c.stats[k] > 0))) report.warn(`${c.name} has a missing Lv99 stat`);
  }
  const draftable = d.characters.filter((c) => c.draftable);
  if (draftable.length < d.rules.draftSize) throw new Error(`Only ${draftable.length} draftable heroes for a draft of ${d.rules.draftSize}`);
  for (const c of draftable) {
    if (!d.kits[c.id]) report.warn(`${c.name} has no kit`);
    if (!d.ai[c.id]) report.warn(`${c.name} has no AI assignment`);
  }
  if (d.grunts.length !== 20) report.warn(`Expected 20 grunt jobs, found ${d.grunts.length}`);
}
