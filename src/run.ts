// One whole cycle from its number and seed: world generation, the sim, then banter. Deterministic.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameData } from "./data/types.js";
import { generateWorld, type DraftEntry } from "./world/mapgen.js";
import { simulateCycle, type CycleResult } from "./sim/cycle.js";
import { addBanter } from "./dialog/banter.js";

/**
 * The seed must stay secret while a cycle runs, or anyone could replay the future from the public code. It is derived
 * from a secret the Actions run already has (the service account key) unless SIM_SECRET is set. Without either it
 * falls back to a public development seed.
 */
export function secretFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.SIM_SECRET || env.GOOGLE_SERVICE_ACCOUNT_JSON || "";
  if (!raw) return "public-dev";
  return createHash("sha256").update(`dissidia-peridot|${raw}`).digest("hex").slice(0, 24);
}

export function seedFor(cycle: number, secret: string): string {
  return `cycle-${cycle}-${secret}`;
}

/**
 * A draft picked ahead of time and committed to the repo (data/drafts/cycle-N.json: [{id, side, variant?}]). Used for
 * cycle 1, which was picked on Sunday 2026-12-06 so its pair dialogue could be written before it starts.
 */
export function lockedDraft(cycle: number, dir = "data/drafts"): DraftEntry[] | undefined {
  const f = join(dir, `cycle-${cycle}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as DraftEntry[]) : undefined;
}

export function runCycle(data: GameData, cycle: number, seed: string): CycleResult {
  const world = generateWorld(data, cycle, seed, lockedDraft(cycle));
  const result = simulateCycle(data, world);
  const sides = Object.fromEntries(world.draft.map((d) => [d.id, d.side]));
  return { ...result, events: addBanter(data, seed, result.events, sides) };
}
