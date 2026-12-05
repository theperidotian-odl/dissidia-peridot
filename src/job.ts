// npm run job: one scheduled run (hourly, from GitHub Actions). Works out where the cycle clock is, re-simulates the
// current cycle in memory from the secret seed (about 3 seconds, so nothing unrevealed is ever stored), and writes the
// events whose hour has passed to the site's data folder. Blaseball stored the unrevealed timeline in a hidden sheet tab;
// re-simulating from a secret seed gives the same guarantee with nothing to store.
//
// Usage: tsx src/job.ts [outDir=_site/data] [--now=ISO time]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CYCLE } from "./config.js";
import { clockAt, LOOP_MS, CYCLE_MS } from "./clock.js";
import { loadGame } from "./data/load.js";
import { publishCycle } from "./publish.js";
import { runCycle, secretFromEnv, seedFor } from "./run.js";

export function job(outDir: string, now: number, secret: string): void {
  const data = loadGame();
  mkdirSync(outDir, { recursive: true });
  const c = clockAt(now);
  const cycles: { cycle: number; winner: string | null; ending: string | null; final: boolean }[] = [];
  // The previous cycle, in full, so its story stays readable through the next one.
  if (c.cycle >= 2) {
    const prev = runCycle(data, c.cycle - 1, seedFor(c.cycle - 1, secret));
    publishCycle(data, prev, { outDir, revealUntil: Infinity, final: true });
    cycles.push({ cycle: c.cycle - 1, winner: prev.winner, ending: prev.ending, final: true });
  }
  if (c.cycle >= 1) {
    const r = runCycle(data, c.cycle, seedFor(c.cycle, secret));
    // A cycle that ends early (a throne taken, a side wiped out) is over once its last event is revealed.
    const final = c.phase === "lull" || r.endedAt <= c.revealUntil;
    const { events } = publishCycle(data, r, { outDir, revealUntil: final ? Infinity : c.revealUntil, final });
    cycles.push({ cycle: c.cycle, winner: final ? r.winner : null, ending: final ? r.ending : null, final });
    console.log(`Cycle ${c.cycle}, ${c.phase}${c.session ? ` ${c.session}` : ""}: published ${events} events up to ${(Math.min(c.revealUntil, CYCLE_MS) / 3_600_000).toFixed(0)}h`);
  } else console.log(`Before cycle 1 (starts ${CYCLE.epoch})`);
  writeFileSync(join(outDir, "status.json"), JSON.stringify({
    now, cycle: c.cycle, phase: c.phase, session: c.session, startedAt: c.startedAt, revealUntil: c.revealUntil,
    nextCycleAt: c.cycle === 0 ? c.startedAt : c.startedAt + LOOP_MS, sessionHours: CYCLE.sessionHours, sessions: CYCLE.sessions, lullHours: CYCLE.lullHours,
    cycles, devSeed: secret === "public-dev",
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const outDir = args.find((a) => !a.startsWith("--")) ?? "_site/data";
  const nowArg = args.find((a) => a.startsWith("--now="))?.slice(6);
  job(outDir, nowArg ? Date.parse(nowArg) : Date.now(), secretFromEnv());
}
