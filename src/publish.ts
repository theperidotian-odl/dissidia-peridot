// Writes the public data files the site reads, and only events whose time has come (revealUntil). Nothing unrevealed
// is ever written: the whole cycle is simulated in memory from the secret seed and filtered here.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CYCLE } from "./config.js";
import type { GameData } from "./data/types.js";
import type { CycleResult } from "./sim/cycle.js";
import { realmLabel } from "./data/realms.js";

const HOUR = 3_600_000;

export function worldFile(data: GameData, r: CycleResult) {
  const w = r.world;
  const TER = ["plains", "forest", "mountain", "desert", "snow", "swamp", "water", "urban", "cave", "volcanic", "void", "base"];
  return {
    cycle: w.cycle,
    grid: w.grid,
    terrainKeys: TER,
    terrain: w.terrain.map((t) => TER.indexOf(t).toString(36)).join(""),
    region: w.region,
    road: w.road.map((x) => (x ? "1" : "0")).join(""),
    placeName: w.placeName,
    regions: w.regions.map((g) => ({ ...g, label: realmLabel(g.realm) })),
    features: w.features,
    bases: w.bases,
    heroes: w.draft.map((d) => {
      const c = data.characters.find((x) => x.id === d.id)!;
      const ai = data.ai[d.id];
      return { id: d.id, name: d.variant ?? c.name, base: c.name, side: d.side, variant: d.variant ?? null, role: c.role, element: c.element, weapon: c.weapon, game: c.origin, realm: realmLabel(c.realm), archetype: ai?.primary ?? "", tone: ai?.banterTone ?? "", sprite: c.sprite };
    }),
    grunts: data.grunts.map((g) => ({ id: g.id, job: g.job })),
  };
}

export interface PublishOptions {
  outDir: string;
  revealUntil: number; // ms into the cycle; events at or before it are public
  final: boolean; // the cycle is over: publish the result too
}

export function publishCycle(data: GameData, r: CycleResult, o: PublishOptions): { events: number } {
  const dir = join(o.outDir, `cycle-${r.world.cycle}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "world.json"), JSON.stringify(worldFile(data, r)));
  const sessionMs = CYCLE.sessionHours * HOUR;
  let count = 0;
  const files = ["world.json"];
  for (let s = 1; s <= CYCLE.sessions; s++) {
    const lo = (s - 1) * sessionMs, hi = s === CYCLE.sessions ? Infinity : s * sessionMs;
    const evs = r.events.filter((e) => e.t >= lo && e.t < hi && e.t <= o.revealUntil);
    if (!evs.length) continue;
    count += evs.length;
    writeFileSync(join(dir, `events-s${s}.json`), JSON.stringify(evs.map((e) => [e.t, e.type, e.units, e.party ?? "", e.spot ?? "", e.text, e.weight, e.data ?? null])));
    const battles = Object.fromEntries(r.battles.filter((b) => b.t >= lo && b.t < hi && b.t <= o.revealUntil).map((b) => [b.id, b]));
    writeFileSync(join(dir, `battles-s${s}.json`), JSON.stringify(battles));
    files.push(`events-s${s}.json`, `battles-s${s}.json`);
  }
  if (o.final) {
    writeFileSync(join(dir, "result.json"), JSON.stringify({
      winner: r.winner, ending: r.ending, endedAt: r.endedAt, scores: r.scores ?? null,
      heroes: r.heroes.map((h) => ({ id: h.id, side: h.side, level: h.level, lives: h.lives, fullyDefeated: h.fullyDefeated, relicNames: h.relics, ...h.record })),
    }));
    // The manifest of a finished cycle: next week's job copies these files from the live site instead of
    // re-simulating, so a finished cycle never changes (even after the sheet data is refreshed).
    files.push("result.json");
    writeFileSync(join(dir, "files.json"), JSON.stringify(files));
  }
  return { events: count };
}
